/**
 * Turn-gated MCP lease security for warm Note sessions:
 * - zero ambient authority between turns (every MCP tool call is refused while idle, allowed again
 *   once the next turn binds);
 * - concurrent Notes on the same pairing never share an active warm lease (the second Note falls
 *   back to a distinct one-shot conversationGrant);
 * - untick, consent revocation, Local mode, conversation deletion, and core.close() immediately
 *   close warm leases and call runner.closeWarm;
 * - sealed background Checks (checkWithOwnAi) never use warm leases or warm pools.
 */
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { type AgentLaunch, ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { createOwnAi } from "../../src/main/ownAi";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

interface RecordedRun {
  client: OwnAiClient;
  tools: Parameters<OwnAiRunner["run"]>[0]["tools"];
  leaseKey?: string;
  token: string;
  server: AgentLaunch;
}

function makeRunner() {
  const runs: RecordedRun[] = [];
  const closedWarms: Array<{ client?: OwnAiClient; conversationKey?: string }> = [];
  let onRun:
    | ((
        request: Parameters<OwnAiRunner["run"]>[0],
      ) => Promise<Awaited<ReturnType<OwnAiRunner["run"]>>>)
    | null = null;
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async () => true,
    preflightFresh: async () => true,
    status: async () => ({ kind: "ready" }),
    run: async (request) => {
      runs.push({
        client: request.client,
        tools: request.tools,
        ...(request.leaseKey !== undefined && { leaseKey: request.leaseKey }),
        token: request.server.env.INCARNAMIND_AGENT_TOKEN ?? "",
        server: request.server,
      });
      if (onRun) return onRun(request);
      request.started?.();
      return { kind: "finished", reply: `Answered by ${request.client}.` };
    },
    closeWarm: async (client, conversationKey) => {
      closedWarms.push({
        ...(client !== undefined && { client }),
        ...(conversationKey !== undefined && { conversationKey }),
      });
    },
    purge: async () => true,
  };
  return {
    adapter,
    runs,
    closedWarms,
    setOnRun: (fn: typeof onRun) => {
      onRun = fn;
    },
  };
}

async function setupEnv() {
  const dataDir = await createTempDataFolder();
  const home = await createTempDataFolder();
  const applications = await createTempDataFolder();
  const commands = await createTempDataFolder();
  const tempDir = await createTempDataFolder();
  const shim = await buildAgentShim();
  const run = makeRunner();
  const core = startCore(dataDir, {
    paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
    ownAi: run.adapter,
    agents: {
      ...(await agentsAdapter(dataDir)),
      shimScript: shim,
      applications: [applications],
      commandFolders: async () => [commands],
      openLink: async () => undefined,
    },
  });
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Harbour.md",
      "# Harbour\n\nThe ferry carried 212,000 riders across the bay.\n",
    ),
  ]);
  if (!doc) throw new Error("Document was not added.");
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "Bay notes." });
  await core.assignDocumentGroup(doc.id, harbour.id);
  const noteA = await core.createMind({ title: "Harbour Note A", folderId: harbour.id });
  const mindClient = await connectToMind(core, noteA.id);
  writeMind(mindClient, [note("The ferry carried 212,000 riders across the bay.")]);
  await mindClient.settled();
  const noteB = await core.createMind({ title: "Harbour Note B", folderId: harbour.id });
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => {
    if (event.state !== "working") turns.push(event);
  });
  const waitForTurns = async (count: number) => {
    const deadline = Date.now() + 5_000;
    while (turns.length < count && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    expect(turns.length).toBeGreaterThanOrEqual(count);
  };
  return { core, noteA, noteB, run, turns, waitForTurns };
}

describe("warm Note session turn-gated MCP lease security", () => {
  // protects=an idle warm MCP connection holds zero ambient authority between turns and re-binds cleanly on the next turn; fails_when=any MCP tool succeeds while no turn is active or fails to work once Turn 2 binds
  it("refuses every MCP tool call between turns and re-enables them when the next turn binds", async () => {
    const { core, noteA, run, waitForTurns } = await setupEnv();
    try {
      await core.setOwnAiProgram("codex", true);
      let persistedClient: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
      let turn1Passages = 0;
      let turn2Passages = 0;
      let callCount = 0;
      run.setOnRun(async (request) => {
        callCount += 1;
        if (!persistedClient) {
          persistedClient = await connectLegacyAgent(request.server);
        }
        const found = await persistedClient.callTool({
          name: "search",
          arguments: { query: "212,000 riders" },
        });
        const passages =
          (found.structuredContent as { passages?: { passageId: string }[] })?.passages ?? [];
        if (callCount === 1) turn1Passages = passages.length;
        else turn2Passages = passages.length;
        return { kind: "finished", reply: `Turn ${callCount} ok.` };
      });

      const first = await core.askInNote({ mindId: noteA.id, words: "Turn 1" });
      expect(first.kind).toBe("started");
      await waitForTurns(1);
      expect(turn1Passages).toBeGreaterThan(0);
      expect(run.runs[0]?.leaseKey).toBeTruthy();
      expect(persistedClient).not.toBeNull();

      // Between turns, the warm connection stays open but every tool call is refused.
      const getClient = () => persistedClient;
      const idleClient = getClient();
      if (!idleClient) throw new Error("Expected warm MCP client to be connected.");
      const idleSearch = await idleClient.callTool({
        name: "search",
        arguments: { query: "212,000 riders" },
      });
      expect(idleSearch.isError).toBe(true);
      const idleCreate = await idleClient.callTool({
        name: "create_mind",
        arguments: { title: "Unauthorized while idle", content: "Should be refused." },
      });
      expect(idleCreate.isError).toBe(true);

      // Turn 2 reuses the same warm lease and re-binds active access for the turn.
      const second = await core.askInNote({ mindId: noteA.id, words: "Turn 2" });
      expect(second.kind).toBe("started");
      await waitForTurns(2);
      expect(run.runs[1]?.leaseKey).toBe(run.runs[0]?.leaseKey);
      expect(run.runs[1]?.token).toBe(run.runs[0]?.token);
      expect(turn2Passages).toBeGreaterThan(0);

      // Immediately after Turn 2 ends, authority drops back to zero.
      const idleAfter2 = await idleClient.callTool({
        name: "search",
        arguments: { query: "212,000 riders" },
      });
      expect(idleAfter2.isError).toBe(true);
      await idleClient.close();
    } finally {
      core.close();
    }
  });

  // protects=two concurrent Notes on the same pairing never share an active warm lease so the second falls back to an isolated one-shot grant; fails_when=concurrent turns share one leaseKey or token
  it("never shares an active warm lease across two concurrent Notes on the same pairing", async () => {
    const { core, noteA, noteB, run, waitForTurns } = await setupEnv();
    try {
      await core.setOwnAiProgram("codex", true);
      const firstStarted = Promise.withResolvers<void>();
      const releaseFirst = Promise.withResolvers<void>();
      let count = 0;
      run.setOnRun(async () => {
        count += 1;
        if (count === 1) {
          firstStarted.resolve();
          await releaseFirst.promise;
          return { kind: "finished", reply: "Note A done." };
        }
        return { kind: "finished", reply: "Note B done." };
      });

      const askA = await core.askInNote({
        mindId: noteA.id,
        conversationId: null,
        words: "Note A question",
      });
      expect(askA.kind).toBe("started");
      await firstStarted.promise;

      const askB = await core.askInNote({
        mindId: noteB.id,
        conversationId: null,
        words: "Note B concurrent question",
      });
      expect(askB.kind).toBe("started");
      await waitForTurns(1);
      releaseFirst.resolve();
      await waitForTurns(2);

      expect(run.runs).toHaveLength(2);
      expect(run.runs[0]?.leaseKey).toBeTruthy();
      expect(run.runs[1]?.leaseKey).toBeTruthy();
      expect(run.runs[1]?.leaseKey).not.toBe(run.runs[0]?.leaseKey);
      expect(run.runs[1]?.token).not.toBe(run.runs[0]?.token);
    } finally {
      core.close();
    }
  });

  // protects=untick, consent revocation, Local mode, conversation deletion, and core close all immediately tear down warm leases and notify runner.closeWarm; fails_when=warm leases survive teardown or leave stale pools open
  it("tears down warm leases immediately on untick, consent revoke, Local mode, delete, and close", async () => {
    const { core, noteA, run, waitForTurns } = await setupEnv();
    await core.setOwnAiProgram("claude-code", true);
    await core.setOwnAiProgram("codex", true);
    const claudeId = (await core.getAgents()).pairings.find((p) => p.client === "claude-code")?.id;
    const codexId = (await core.getAgents()).pairings.find((p) => p.client === "codex")?.id;
    expect(claudeId).toBeTruthy();
    expect(codexId).toBeTruthy();

    // 1. Conversation deletion closes Claude Code's per-conversation warm lease.
    const c1 = await core.askInNote({
      mindId: noteA.id,
      pairingId: claudeId,
      words: "Claude warm 1",
    });
    expect(c1.kind).toBe("started");
    if (c1.kind !== "started") throw new Error("Expected started");
    await waitForTurns(1);
    expect(run.runs[0]?.leaseKey).toBeTruthy();
    run.closedWarms.length = 0;
    await core.deleteNoteConversation(c1.conversationId);
    expect(run.closedWarms.some((each) => each.conversationKey === c1.conversationId)).toBe(true);

    // 2. Unticking Codex closes Codex's warm lease and invalidates its token.
    const x1 = await core.askInNote({
      mindId: noteA.id,
      pairingId: codexId,
      words: "Codex warm 1",
    });
    expect(x1.kind).toBe("started");
    await waitForTurns(2);
    expect(run.runs[1]?.leaseKey).toBeTruthy();
    run.closedWarms.length = 0;
    await core.setOwnAiProgram("codex", false);
    expect(run.closedWarms.some((each) => each.client === "codex")).toBe(true);

    // 3. Re-tick Codex, warm it, then enable Local mode -> closes warm lease.
    await core.setOwnAiProgram("codex", true);
    const x2 = await core.askInNote({
      mindId: noteA.id,
      pairingId: codexId,
      words: "Codex warm 2",
    });
    expect(x2.kind).toBe("started");
    await waitForTurns(3);
    expect(run.runs[2]?.leaseKey).toBeTruthy();
    run.closedWarms.length = 0;
    await core.setLocalOnly(true);
    expect(run.closedWarms.length).toBeGreaterThanOrEqual(1);
    await core.setLocalOnly(false);

    // 4. Warm Claude again, revoke hosted-agents consent -> closes warm lease.
    const c2 = await core.askInNote({
      mindId: noteA.id,
      pairingId: claudeId,
      words: "Claude warm 2",
    });
    expect(c2.kind).toBe("started");
    await waitForTurns(4);
    expect(run.runs[3]?.leaseKey).toBeTruthy();
    run.closedWarms.length = 0;
    await core.revokeConsent("hosted-agents", `agent:${claudeId}`);
    expect(run.closedWarms.some((each) => each.client === "claude-code")).toBe(true);

    // 5. Warm Codex again, then core.close() -> closes remaining warm lease.
    const x3 = await core.askInNote({
      mindId: noteA.id,
      pairingId: codexId,
      words: "Codex warm 3",
    });
    expect(x3.kind).toBe("started");
    await waitForTurns(5);
    expect(run.runs[4]?.leaseKey).toBeTruthy();
    run.closedWarms.length = 0;
    core.close();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(run.closedWarms.length).toBeGreaterThanOrEqual(1);
  });

  // protects=sealed background Checks (checkWithOwnAi) never acquire or reuse a warm lease or warm pool; fails_when=a check run carries a leaseKey or reuses a conversation lease token
  it("never uses a warm lease for sealed background Checks", async () => {
    const { core, noteA, run, waitForTurns } = await setupEnv();
    try {
      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Codex",
        client: "codex",
        folderIds: [ALL_SHARED_ID],
        propose: false,
      });
      await core.setOwnAiProgram("codex", true);

      const conv = await core.askInNote({
        mindId: noteA.id,
        pairingId: pairing.id,
        words: "Warm Note conversation first",
      });
      expect(conv.kind).toBe("started");
      await waitForTurns(1);
      expect(run.runs[0]?.leaseKey).toBeTruthy();

      const checkDone = Promise.withResolvers<void>();
      core.on("agents.ownCheck", () => checkDone.resolve());
      const checkStart = await core.checkWithOwnAi(noteA.id, pairing.id);
      expect(checkStart).toMatchObject({ kind: "started" });
      await checkDone.promise;

      const checkRun = run.runs.find((each) => each.tools !== "all");
      expect(checkRun).toBeDefined();
      expect(checkRun?.leaseKey).toBeUndefined();
      expect(checkRun?.token).not.toBe(run.runs[0]?.token);
    } finally {
      core.close();
    }
  });

  // protects=a retained MCP connection from Note A never receives the turn authority of a later turn in Note B (including cross-Note continuation of the same conversation) on Codex or OpenCode; fails_when=Note A's retained connection can call tools while Note B's turn is active
  it.each(["codex", "opencode"] as const)(
    "never grants a retained %s connection from Note A the authority of a later turn in Note B",
    async (client) => {
      const { core, noteA, noteB, run, waitForTurns } = await setupEnv();
      const openClients: Awaited<ReturnType<typeof connectLegacyAgent>>[] = [];
      let connA: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
      let connB: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
      try {
        await core.setOwnAiProgram(client, true);
        let turnNum = 0;
        const noteBActive = Promise.withResolvers<void>();
        const releaseNoteB = Promise.withResolvers<void>();
        const crossNoteActive = Promise.withResolvers<void>();
        const releaseCrossNote = Promise.withResolvers<void>();
        run.setOnRun(async (request) => {
          turnNum += 1;
          request.started?.();
          if (turnNum === 1) {
            connA = await connectLegacyAgent(request.server);
            openClients.push(connA);
            const ok = await connA.callTool({
              name: "search",
              arguments: { query: "212,000 riders" },
            });
            expect(ok.isError).not.toBe(true);
            return { kind: "finished", reply: "Note A done." };
          }
          if (turnNum === 2) {
            connB = await connectLegacyAgent(request.server);
            openClients.push(connB);
            noteBActive.resolve();
            await releaseNoteB.promise;
            return { kind: "finished", reply: "Note B done." };
          }
          crossNoteActive.resolve();
          await releaseCrossNote.promise;
          return { kind: "finished", reply: "Cross-Note done." };
        });

        const askA = await core.askInNote({
          mindId: noteA.id,
          conversationId: null,
          words: "Turn 1 in Note A",
        });
        expect(askA.kind).toBe("started");
        if (askA.kind !== "started") throw new Error("Expected started");
        await waitForTurns(1);

        const askB = await core.askInNote({
          mindId: noteB.id,
          conversationId: null,
          words: "Turn 1 in Note B",
        });
        expect(askB.kind).toBe("started");
        await noteBActive.promise;

        // While Note B's turn is active, Note A's retained connection MUST be refused while Note B's succeeds.
        const getConnA = () => connA;
        const getConnB = () => connB;
        const retainedA = getConnA();
        const activeB = getConnB();
        if (!retainedA || !activeB) throw new Error("Expected both MCP clients connected.");
        const rogueOnA = await retainedA.callTool({
          name: "search",
          arguments: { query: "212,000 riders" },
        });
        expect(rogueOnA.isError).toBe(true);
        const validOnB = await activeB.callTool({
          name: "search",
          arguments: { query: "212,000 riders" },
        });
        expect(validOnB.isError).not.toBe(true);

        releaseNoteB.resolve();
        await waitForTurns(2);

        // Cross-Note continuation of Note A's conversation from Note B also refuses Note A's retained connection.
        const crossAsk = await core.askInNote({
          mindId: noteB.id,
          conversationId: askA.conversationId,
          words: "Continue conv A from Note B",
        });
        expect(crossAsk.kind).toBe("started");
        await crossNoteActive.promise;
        const rogueCross = await retainedA
          .callTool({ name: "search", arguments: { query: "212,000 riders" } })
          .catch(() => ({ isError: true }));
        expect(rogueCross.isError).toBe(true);
        releaseCrossNote.resolve();
        await waitForTurns(3);

        expect(run.runs[1]?.leaseKey).not.toBe(run.runs[0]?.leaseKey);
        expect(run.runs[2]?.leaseKey).not.toBe(run.runs[0]?.leaseKey);
      } finally {
        for (const each of openClients) await each.close().catch(() => undefined);
        core.close();
      }
    },
  );

  // protects=deleting Note A's conversation never kills or fails an active Codex turn in Note B; fails_when=purging Note A terminates Note B's running server
  it("deleting Note A's conversation never fails an active turn in Note B on Codex", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();

    const holdFile = join(tempDir, "hold-note-b");
    const activeFile = join(tempDir, "note-b-active");
    await writeFile(holdFile, "hold");

    const fakeCodex = join(commands, "fake-codex.mjs");
    await writeFile(
      fakeCodex,
      `#!${process.execPath}
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("codex-cli 0.170.0"); process.exit(0); }
if (args[0] === "login" && args[1] === "status") { console.log("Logged in"); process.exit(0); }
if (!args.includes("app-server")) process.exit(0);
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let threadCounter = 0;
let turnCounter = 0;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (!msg.method) return;
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { userAgent: "codex-cli/0.170.0" } });
  } else if (msg.method === "model/list") {
    send({ id: msg.id, result: { data: [{ id: "m1", displayName: "M1", description: "", isDefault: true }] } });
  } else if (msg.method === "thread/start") {
    const id = "thr-" + (++threadCounter);
    send({ id: msg.id, result: { thread: { id, cwd: msg.params?.cwd ?? "" }, model: "m1" } });
  } else if (msg.method === "turn/start") {
    const tid = msg.params?.threadId ?? "";
    const turnId = "turn-" + (++turnCounter);
    const text = (msg.params?.input ?? []).map((x) => x.text ?? "").join("");
    send({ id: msg.id, result: { turn: { id: turnId } } });
    send({ method: "turn/started", params: { threadId: tid, turn: { id: turnId } } });
    const finish = () => {
      send({ method: "item/completed", params: { threadId: tid, item: { id: "msg-" + turnCounter, type: "agentMessage", text: "Done: " + text.slice(-12) } } });
      send({ method: "turn/completed", params: { threadId: tid, turn: { id: turnId, status: "completed" } } });
    };
    if (text.includes("HOLD_NOTE_B")) {
      writeFileSync(${JSON.stringify(activeFile)}, String(process.pid));
      const iv = setInterval(() => {
        if (!existsSync(${JSON.stringify(holdFile)})) { clearInterval(iv); finish(); }
      }, 20);
    } else {
      finish();
    }
  } else if (msg.id !== undefined) {
    send({ id: msg.id, result: {} });
  }
});
`,
    );
    await chmod(fakeCodex, 0o755);

    const ownAi = createOwnAi({
      codexCommand: fakeCodex,
      conversations: join(dataDir, "conversations"),
      warmIdleMs: 10_000,
    });
    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi,
      agents: {
        ...(await agentsAdapter(dataDir)),
        shimScript: shim,
        applications: [applications],
        commandFolders: async () => [commands],
        openLink: async () => undefined,
      },
    });
    try {
      const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
      const noteA = await core.createMind({ title: "Note A", folderId: harbour.id });
      const noteB = await core.createMind({ title: "Note B", folderId: harbour.id });
      await core.setOwnAiProgram("codex", true);
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") events.push(event);
      });

      const a = await core.askInNote({
        mindId: noteA.id,
        conversationId: null,
        words: "Note A turn",
      });
      expect(a.kind).toBe("started");
      if (a.kind !== "started") throw new Error("Expected started");
      await expect
        .poll(() =>
          events.some((e) => e.conversationId === a.conversationId && e.state === "landed"),
        )
        .toBe(true);

      const b = await core.askInNote({
        mindId: noteB.id,
        conversationId: null,
        words: "HOLD_NOTE_B",
      });
      expect(b.kind).toBe("started");
      if (b.kind !== "started") throw new Error("Expected started");
      await expect
        .poll(async () => (await readFile(activeFile, "utf8").catch(() => "")) !== "")
        .toBe(true);

      // Delete Note A's conversation while Note B is actively running.
      await core.deleteNoteConversation(a.conversationId);
      await rm(holdFile, { force: true });

      await expect
        .poll(() => events.find((e) => e.conversationId === b.conversationId)?.state)
        .toBe("landed");
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });

  // protects=external Codex sign-out invalidates and kills a warm codex app-server and its lease rather than reusing cached auth; fails_when=Turn 2 succeeds on the warm server after codex login status turns non-zero
  it("ends Codex's warm server and refuses reuse after external sign-out", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();

    const signedInFile = join(tempDir, "codex-signed-in");
    const logFile = join(tempDir, "codex-events.ndjson");
    await writeFile(signedInFile, "1");

    const fakeCodex = join(commands, "fake-codex-auth.mjs");
    await writeFile(
      fakeCodex,
      `#!${process.execPath}
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("codex-cli 0.170.0"); process.exit(0); }
if (args[0] === "login" && args[1] === "status") {
  process.exit(existsSync(${JSON.stringify(signedInFile)}) ? 0 : 1);
}
if (!args.includes("app-server")) process.exit(0);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, ...o }) + "\\n");
log({ event: "spawn" });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let turnCounter = 0;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (!msg.method) return;
  log({ method: msg.method });
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { userAgent: "codex-cli/0.170.0" } });
  } else if (msg.method === "model/list") {
    send({ id: msg.id, result: { data: [{ id: "m1", displayName: "M1", description: "", isDefault: true }] } });
  } else if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: "thr-auth-1", cwd: msg.params?.cwd ?? "" }, model: "m1" } });
  } else if (msg.method === "turn/start") {
    const turnId = "turn-" + (++turnCounter);
    send({ id: msg.id, result: { turn: { id: turnId } } });
    send({ method: "turn/started", params: { threadId: "thr-auth-1", turn: { id: turnId } } });
    send({ method: "item/completed", params: { threadId: "thr-auth-1", item: { id: "m-" + turnCounter, type: "agentMessage", text: "Warm reply." } } });
    send({ method: "turn/completed", params: { threadId: "thr-auth-1", turn: { id: turnId, status: "completed" } } });
  } else if (msg.id !== undefined) {
    send({ id: msg.id, result: {} });
  }
});
`,
    );
    await chmod(fakeCodex, 0o755);

    const ownAi = createOwnAi({
      codexCommand: fakeCodex,
      conversations: join(dataDir, "conversations"),
      warmIdleMs: 10_000,
    });
    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi,
      agents: {
        ...(await agentsAdapter(dataDir)),
        shimScript: shim,
        applications: [applications],
        commandFolders: async () => [commands],
        openLink: async () => undefined,
      },
    });
    try {
      const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
      const noteA = await core.createMind({ title: "Note A", folderId: harbour.id });
      await core.setOwnAiProgram("codex", true);
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") events.push(event);
      });

      const first = await core.askInNote({ mindId: noteA.id, words: "Turn 1 signed in" });
      expect(first.kind).toBe("started");
      if (first.kind !== "started") throw new Error("Expected started");
      await expect.poll(() => events.length).toBe(1);
      expect(events[0]?.state).toBe("landed");

      const readEvents = async () =>
        (await readFile(logFile, "utf8").catch(() => ""))
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { pid: number; event?: string; method?: string });
      const warmPid = (await readEvents()).find((e) => e.event === "spawn")?.pid ?? 0;
      expect(warmPid).toBeGreaterThan(0);

      // External sign-out: env and binary stat are untouched; only `codex login status` flips to 1.
      await rm(signedInFile, { force: true });

      const second = await core.askInNote({
        mindId: noteA.id,
        conversationId: first.conversationId,
        words: "Turn 2 after sign-out",
      });
      expect(second.kind).toBe("link");

      // Warm codex app-server must be dead and must never have received a second turn/start.
      await expect
        .poll(() => {
          try {
            process.kill(warmPid, 0);
            return true;
          } catch {
            return false;
          }
        })
        .toBe(false);
      expect((await readEvents()).filter((e) => e.method === "turn/start")).toHaveLength(1);
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });

  // protects=a model-picker preflightFresh check never lets a later held turn skip fresh Codex sign-in verification after external sign-out; fails_when=the held turn reuses the warm codex app-server instead of reporting signed-out
  it("rechecks Codex sign-in before warm reuse when a held turn starts after a model-picker check and external sign-out", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();

    const signedInFile = join(tempDir, "codex-held-signed-in");
    const holdFile = join(tempDir, "codex-held-turn2");
    const activeFile = join(tempDir, "codex-held-turn2-active");
    const logFile = join(tempDir, "codex-held-events.ndjson");
    await writeFile(signedInFile, "1");
    await writeFile(holdFile, "hold");

    const fakeCodex = join(commands, "fake-codex-held-auth.mjs");
    await writeFile(
      fakeCodex,
      `#!${process.execPath}
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("codex-cli 0.170.0"); process.exit(0); }
if (args[0] === "login" && args[1] === "status") {
  process.exit(existsSync(${JSON.stringify(signedInFile)}) ? 0 : 1);
}
if (!args.includes("app-server")) process.exit(0);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, ...o }) + "\\n");
log({ event: "spawn" });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let turnCounter = 0;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (!msg.method) return;
  log({ method: msg.method });
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { userAgent: "codex-cli/0.170.0" } });
  } else if (msg.method === "model/list") {
    send({ id: msg.id, result: { data: [{ id: "m1", displayName: "M1", description: "", isDefault: true }] } });
  } else if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: "thr-held-1", cwd: msg.params?.cwd ?? "" }, model: "m1" } });
  } else if (msg.method === "turn/start") {
    const turnId = "turn-" + (++turnCounter);
    const text = (msg.params?.input ?? []).map((x) => x.text ?? "").join("");
    send({ id: msg.id, result: { turn: { id: turnId } } });
    send({ method: "turn/started", params: { threadId: "thr-held-1", turn: { id: turnId } } });
    const finish = () => {
      send({ method: "item/completed", params: { threadId: "thr-held-1", item: { id: "m-" + turnCounter, type: "agentMessage", text: "Warm reply " + turnCounter } } });
      send({ method: "turn/completed", params: { threadId: "thr-held-1", turn: { id: turnId, status: "completed" } } });
    };
    if (text.includes("HOLD_TURN_2")) {
      writeFileSync(${JSON.stringify(activeFile)}, String(process.pid));
      const iv = setInterval(() => {
        if (!existsSync(${JSON.stringify(holdFile)})) { clearInterval(iv); finish(); }
      }, 20);
    } else {
      finish();
    }
  } else if (msg.id !== undefined) {
    send({ id: msg.id, result: {} });
  }
});
`,
    );
    await chmod(fakeCodex, 0o755);

    const ownAi = createOwnAi({
      codexCommand: fakeCodex,
      conversations: join(dataDir, "conversations"),
      warmIdleMs: 10_000,
    });
    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi,
      agents: {
        ...(await agentsAdapter(dataDir)),
        shimScript: shim,
        applications: [applications],
        commandFolders: async () => [commands],
        openLink: async () => undefined,
      },
    });
    try {
      const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
      const noteA = await core.createMind({ title: "Note A", folderId: harbour.id });
      await core.setOwnAiProgram("codex", true);
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") events.push(event);
      });

      // Turn 1 warms the Codex app-server.
      const first = await core.askInNote({ mindId: noteA.id, words: "Turn 1 warm up" });
      expect(first.kind).toBe("started");
      if (first.kind !== "started") throw new Error("Expected started");
      await expect.poll(() => events.length).toBe(1);
      expect(events[0]?.state).toBe("landed");

      // Turn 2 reuses the warm server and pauses mid-turn.
      const second = await core.askInNote({
        mindId: noteA.id,
        conversationId: first.conversationId,
        words: "HOLD_TURN_2",
      });
      expect(second.kind).toBe("started");
      await expect
        .poll(async () => (await readFile(activeFile, "utf8").catch(() => "")) !== "")
        .toBe(true);

      // Queue Turn 3 as a held turn while Turn 2 is active.
      const third = await core.askInNote({
        mindId: noteA.id,
        conversationId: first.conversationId,
        words: "Held turn after sign-out",
      });
      expect(third.kind).toBe("sent");
      if (third.kind !== "sent") throw new Error("Expected sent");

      // Model-picker check runs preflightFresh while Codex is still signed in.
      await core.noteModels(noteA.id, first.conversationId);

      // External sign-out happens after the picker check and before Turn 3 starts.
      await rm(signedInFile, { force: true });

      // Release Turn 2 so held Turn 3 starts directly without preflight.
      await rm(holdFile, { force: true });
      await expect.poll(() => events.length).toBe(3);

      const thirdEvent = events.find((e) => e.turnId === third.turnId);
      expect(thirdEvent).toMatchObject({ state: "failed", problem: "signed-out" });

      const readEvents = async () =>
        (await readFile(logFile, "utf8").catch(() => ""))
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { pid: number; event?: string; method?: string });
      const warmPid = (await readEvents()).find((e) => e.event === "spawn")?.pid ?? 0;
      expect(warmPid).toBeGreaterThan(0);
      await expect
        .poll(() => {
          try {
            process.kill(warmPid, 0);
            return true;
          } catch {
            return false;
          }
        })
        .toBe(false);
      // Warm server must never have received a 3rd turn/start.
      expect((await readEvents()).filter((e) => e.method === "turn/start")).toHaveLength(2);
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });

  // protects=withdrawing hosted consent while an ACP prewarm is pending cancels the prewarm, kills any spawned server, and never falls back to another probe; fails_when=the prewarmed ACP process survives revocation until idle expiry
  it("cancels and kills a pending ACP prewarm when consent is withdrawn before it finishes", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const acpScratchRoot = join(tempDir, "acp-scratch");
    await mkdir(acpScratchRoot, { recursive: true });
    const shim = await buildAgentShim();

    const gateFile = join(tempDir, "prewarm-gate");
    const logFile = join(tempDir, "opencode-prewarm.ndjson");
    await writeFile(gateFile, "hold");

    const fakeOpenCode = join(commands, "fake-opencode-prewarm.mjs");
    await writeFile(
      fakeOpenCode,
      `#!${process.execPath}
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, args, ...o }) + "\\n");
if (args.includes("--version")) { console.log("2.4.2"); process.exit(0); }
if (args[0] === "acp") {
  log({ event: "acp-spawn" });
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      log({ event: "acp-init-received" });
      const iv = setInterval(() => {
        if (!existsSync(${JSON.stringify(gateFile)})) {
          clearInterval(iv);
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "opencode", version: "2.4.2" }, agentCapabilities: { loadSession: true } } });
        }
      }, 20);
    }
  });
}
`,
    );
    await chmod(fakeOpenCode, 0o755);

    const ownAi = createOwnAi({
      opencodeCommand: fakeOpenCode,
      conversations: join(dataDir, "conversations"),
      acpScratchRoot,
      warmIdleMs: 30_000,
    });
    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi,
      agents: {
        ...(await agentsAdapter(dataDir)),
        shimScript: shim,
        applications: [applications],
        commandFolders: async () => [commands],
        openLink: async () => undefined,
      },
    });
    try {
      const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
      const noteA = await core.createMind({ title: "Note A", folderId: harbour.id });
      await core.setOwnAiProgram("opencode", true);
      const opencodePairing = (await core.getAgents()).pairings.find(
        (p) => p.client === "opencode",
      );
      if (!opencodePairing) throw new Error("Expected opencode pairing.");

      const pendingAsk = core.askInNote({
        mindId: noteA.id,
        pairingId: opencodePairing.id,
        words: "Start while prewarm is held",
      });

      const readEvents = async () =>
        (await readFile(logFile, "utf8").catch(() => ""))
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { pid: number; event?: string });
      await expect
        .poll(async () => (await readEvents()).some((e) => e.event === "acp-init-received"))
        .toBe(true);
      const spawnedPid = (await readEvents()).find((e) => e.event === "acp-spawn")?.pid ?? 0;
      expect(spawnedPid).toBeGreaterThan(0);

      // Withdraw consent while prewarm is still pending.
      await core.revokeConsent("hosted-agents", `agent:${opencodePairing.id}`);
      await rm(gateFile, { force: true });
      await pendingAsk;

      // The prewarmed process must be dead immediately, no fallback acp spawned, and scratch cleaned up.
      await expect
        .poll(() => {
          try {
            process.kill(spawnedPid, 0);
            return true;
          } catch {
            return false;
          }
        })
        .toBe(false);
      expect((await readEvents()).filter((e) => e.event === "acp-spawn")).toHaveLength(1);
      await expect.poll(async () => (await readdir(acpScratchRoot).catch(() => [])).length).toBe(0);
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });
});

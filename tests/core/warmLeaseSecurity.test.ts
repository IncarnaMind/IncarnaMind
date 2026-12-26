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
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { type AgentLaunch, ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { createOwnAi } from "../../src/main/ownAi";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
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
  let warmRetained = true;
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async () => true,
    preflightFresh: async () => true,
    status: async () => ({ kind: "ready" }),
    hasWarm: () => warmRetained,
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
    setWarmRetained: (retained: boolean) => {
      warmRetained = retained;
    },
    setOnRun: (fn: typeof onRun) => {
      onRun = fn;
    },
  };
}

async function setupEnv(files?: boolean) {
  const dataDir = await createTempDataFolder();
  const home = await createTempDataFolder();
  const applications = await createTempDataFolder();
  const commands = await createTempDataFolder();
  const tempDir = await createTempDataFolder();
  const shim = await buildAgentShim();
  const run = makeRunner();
  const core = startCore(dataDir, {
    paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
    ...(files === undefined ? { ownAi: run.adapter } : await ownAiWithFiles(run.adapter, files)),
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
  it.each([true])(
    "refuses every MCP tool call between turns and re-enables them when the next turn binds (conversation files %s)",
    async (files) => {
      const { core, noteA, run, waitForTurns } = await setupEnv(files);
      try {
        await core.setOwnAiProgram("codex", true);
        let persistedClient: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
        let turn1Title = "";
        let turn2Title = "";
        let turn1Passages = 0;
        let turn2Passages = 0;
        const read = files
          ? { name: "read_mind", arguments: { mindId: noteA.id } }
          : { name: "search", arguments: { query: "212,000 riders" } };
        let callCount = 0;
        run.setOnRun(async (request) => {
          callCount += 1;
          if (!persistedClient) {
            persistedClient = await connectLegacyAgent(request.server);
          }
          const found = await persistedClient.callTool(read);
          expect(found.isError).not.toBe(true);
          const title = (found.structuredContent as { title?: string })?.title ?? "";
          const passages =
            (found.structuredContent as { passages?: { passageId: string }[] })?.passages ?? [];
          if (callCount === 1) {
            turn1Title = title;
            turn1Passages = passages.length;
          } else {
            turn2Title = title;
            turn2Passages = passages.length;
          }
          return { kind: "finished", reply: `Turn ${callCount} ok.` };
        });

        const first = await core.askInNote({ mindId: noteA.id, words: "Turn 1" });
        expect(first.kind).toBe("started");
        await waitForTurns(1);
        if (files) expect(turn1Title).toBe("Harbour Note A");
        else expect(turn1Passages).toBeGreaterThan(0);
        expect(run.runs[0]?.leaseKey).toBeTruthy();
        expect(persistedClient).not.toBeNull();

        // Between turns, the warm connection stays open but every tool call is refused.
        const getClient = () => persistedClient;
        const idleClient = getClient();
        if (!idleClient) throw new Error("Expected warm MCP client to be connected.");
        const idleRead = await idleClient.callTool(read);
        expect(idleRead.isError).toBe(true);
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
        if (files) expect(turn2Title).toBe("Harbour Note A");
        else expect(turn2Passages).toBeGreaterThan(0);

        // Immediately after Turn 2 ends, authority drops back to zero.
        const idleAfter2 = await idleClient.callTool(read);
        expect(idleAfter2.isError).toBe(true);
        await idleClient.close();
      } finally {
        core.close();
      }
    },
  );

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
  it.each([
    ["codex", true],
    ["opencode", true],
  ] as const)(
    "never grants a retained %s connection from Note A the authority of a later turn in Note B (conversation files %s)",
    async (client, files) => {
      const { core, noteA, noteB, run, waitForTurns } = await setupEnv(files);
      const read = (mindId: string) =>
        files
          ? { name: "read_mind", arguments: { mindId } }
          : { name: "search", arguments: { query: "212,000 riders" } };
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
            const ok = await connA.callTool(read(noteA.id));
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
        const rogueOnA = await retainedA.callTool(read(noteB.id));
        expect(rogueOnA.isError).toBe(true);
        const validOnB = await activeB.callTool(read(noteB.id));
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
          .callTool(read(noteB.id))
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
      expect(second).toMatchObject({ kind: "problem", problem: "signed-out" });
      expect(await core.noteConversation(first.conversationId)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            request: "Turn 2 after sign-out",
            outcome: "unsent",
            problem: "signed-out",
          }),
        ]),
      );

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

  // protects=a model-picker preflightFresh check never lets a later held turn skip fresh Codex sign-in verification after external sign-out; fails_when=the held turn reuses the warm codex app-server instead of being kept as never sent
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

      // Release Turn 2: held Turn 3 passes the check every request passes before it begins
      // (#4213), which finds Codex signed out, so it is kept as never sent, as a new one would be.
      await rm(holdFile, { force: true });
      await expect.poll(() => events.length).toBe(3);

      const thirdEvent = events.find((e) => e.turnId === third.turnId);
      expect(thirdEvent).toMatchObject({ state: "failed", problem: "signed-out" });
      const thirdRow = (await core.noteConversation(first.conversationId)).find(
        (row) => row.id === third.turnId,
      );
      expect(thirdRow).toMatchObject({ outcome: "unsent", problem: "signed-out" });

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

  // protects=clearing an explicit Claude permission mode restores the User's default mode via a fresh launch without --permission-mode, refused modes are never cached, and accepted modes are preserved on warm reuse; fails_when=warm reuse stays in acceptEdits after clearing mode, skips retrying a refused mode, or replays stale startup mode
  it("restores Claude default permission mode when cleared and tracks accepted vs refused modes on warm reuse", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();
    const logFile = join(tempDir, "claude-modes.ndjson");

    const fakeClaude = join(commands, "fake-claude-modes.mjs");
    await writeFile(
      fakeClaude,
      `#!${process.execPath}
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, ...o }) + "\\n");
if (args.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") { console.log("ok"); process.exit(0); }
const modeIdx = args.indexOf("--permission-mode");
const startMode = modeIdx >= 0 ? args[modeIdx + 1] : null;
log({ event: "spawn", startMode });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let currentMode = startMode ?? "acceptEdits";
let initialized = false;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    const sub = msg.request?.subtype;
    if (sub === "initialize") {
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { hooks_applied: true, hook_on_failure_supported: true, current_permission_mode: currentMode } } });
    } else if (sub === "get_settings") {
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { effective: {} } } });
    } else if (sub === "set_permission_mode") {
      const wanted = msg.request?.mode;
      log({ event: "set_permission_mode", mode: wanted });
      if (wanted === "auto") {
        send({ type: "control_response", response: { subtype: "error", request_id: msg.request_id, error: "disabled_by_policy" } });
      } else {
        currentMode = wanted;
        send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } });
      }
    }
  } else if (msg.type === "user") {
    if (!initialized) {
      initialized = true;
      send({ type: "system", subtype: "init", session_id: "sess-mode-1", model: "claude-sonnet-5-5", permissionMode: currentMode, tools: [], mcp_servers: [{ name: "incarnamind", status: "connected" }] });
    }
    send({ type: "user", isReplay: true, message: msg.message });
    send({ type: "assistant", message: { content: [{ type: "text", text: "Mode=" + currentMode }] } });
    send({ type: "result", subtype: "success", is_error: false, result: "Mode=" + currentMode });
  }
});
`,
    );
    await chmod(fakeClaude, 0o755);

    const ownAi = createOwnAi({
      command: fakeClaude,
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
      await core.setOwnAiProgram("claude-code", true);
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") events.push(event);
      });
      const readEvents = async () =>
        (await readFile(logFile, "utf8").catch(() => ""))
          .split("\n")
          .filter(Boolean)
          .map(
            (l) =>
              JSON.parse(l) as {
                pid: number;
                event: string;
                startMode?: string | null;
                mode?: string;
              },
          );

      // Turn 1 starts with explicit "default" mode (distinct from User's own "acceptEdits" default).
      const t1 = await core.askInNote({
        mindId: noteA.id,
        mode: "default",
        words: "Turn 1 explicit default",
      });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") throw new Error("Expected started");
      await expect.poll(() => events.length).toBe(1);
      expect(events[0]?.reply).toContain("Mode=default");

      // Turn 2 requests auto (refused by fake Claude) -> refusal is reported and auto is NOT cached.
      await core.chooseNoteMode(noteA.id, t1.conversationId, "auto");
      const t2 = await core.askInNote({
        mindId: noteA.id,
        conversationId: t1.conversationId,
        words: "Turn 2 auto refused",
      });
      expect(t2.kind).toBe("started");
      await expect.poll(() => events.length).toBe(2);
      expect(events[1]?.reply).toContain("Mode=default");

      // Retry auto on Turn 3 -> set_permission_mode("auto") MUST be sent a second time (not cached).
      await core.chooseNoteMode(noteA.id, t1.conversationId, "auto");
      const t3 = await core.askInNote({
        mindId: noteA.id,
        conversationId: t1.conversationId,
        words: "Turn 3 retry auto",
      });
      expect(t3.kind).toBe("started");
      await expect.poll(() => events.length).toBe(3);
      expect(
        (await readEvents()).filter((e) => e.event === "set_permission_mode" && e.mode === "auto"),
      ).toHaveLength(2);
      expect((await readEvents()).filter((e) => e.event === "spawn")).toHaveLength(1);

      // Clear mode back to User's own default (null) -> Turn 4 MUST NOT reuse explicit-mode warm process; spawns fresh without --permission-mode.
      await core.chooseNoteMode(noteA.id, t1.conversationId, null);
      const t4 = await core.askInNote({
        mindId: noteA.id,
        conversationId: t1.conversationId,
        words: "Turn 4 back to user default",
      });
      expect(t4.kind).toBe("started");
      await expect.poll(() => events.length).toBe(4);
      expect(events[3]?.reply).toContain("Mode=acceptEdits");
      const spawns = (await readEvents()).filter((e) => e.event === "spawn");
      expect(spawns).toHaveLength(2);
      expect(spawns[0]?.startMode).toBe("default");
      expect(spawns[1]?.startMode).toBeNull();
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });

  // protects=Kimi Code workspace settings check runs before starting the Note process and refuses unsafe-settings without spawning kimi acp; fails_when=kimi acp spawns before .kimi-code/mcp.json symlink validation
  it("refuses unsafe Kimi workspace settings without spawning kimi acp", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();
    const logFile = join(tempDir, "kimi-unsafe.ndjson");

    const fakeKimi = join(commands, "fake-kimi-unsafe.mjs");
    await writeFile(
      fakeKimi,
      `#!${process.execPath}
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, args, ...o }) + "\\n");
if (args.includes("--version")) { console.log("2.3.1"); process.exit(0); }
if (args[0] === "acp") {
  log({ event: "acp-spawn" });
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "kimi", version: "2.3.1" }, agentCapabilities: { loadSession: true } } });
    } else if (msg.method === "session/new") {
      const srv = msg.params?.mcpServers?.[0];
      if (srv && srv.command) {
        const env = { ...process.env };
        for (const e of srv.env ?? []) env[e.name] = e.value;
        const mcp = spawn(srv.command, srv.args ?? [], { env, stdio: ["pipe", "pipe", "ignore"] });
        mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "kimi", version: "2.3.1" } } }) + "\\n");
        mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
        mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
        mcp.stdout.on("data", (d) => { if (String(d).includes('"id":2')) mcp.kill(); });
      }
      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "k-1" } });
    } else if (msg.method === "session/prompt") {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "k-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Kimi reply." } } } });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
  });
}
`,
    );
    await chmod(fakeKimi, 0o755);

    const ownAi = createOwnAi({
      kimiCommand: fakeKimi,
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
      await core.setOwnAiProgram("kimi-code", true);
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") events.push(event);
      });

      // Turn 1 succeeds and creates the conversation folder.
      const t1 = await core.askInNote({ mindId: noteA.id, words: "Kimi turn 1" });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") throw new Error("Expected started");
      await expect.poll(() => events.length).toBe(1);
      expect(events[0]?.state).toBe("landed");

      // Plant a symlink at .kimi-code/mcp.json inside the conversation folder.
      const convFolder = join(dataDir, "conversations", t1.conversationId);
      const kimiDir = join(convFolder, ".kimi-code");
      const decoy = join(tempDir, "decoy.json");
      await writeFile(decoy, "{}");
      await rm(join(kimiDir, "mcp.json"), { force: true });
      await symlink(decoy, join(kimiDir, "mcp.json"));

      // Clear log and run Turn 2 -> must fail with unsafe-settings and spawn ZERO kimi acp processes.
      await writeFile(logFile, "");
      const t2 = await core.askInNote({
        mindId: noteA.id,
        conversationId: t1.conversationId,
        words: "Kimi turn 2 unsafe",
      });
      expect(t2.kind).toBe("started");
      await expect.poll(() => events.length).toBe(2);
      expect(events[1]?.state).toBe("failed");
      const spawnsAfter = (await readFile(logFile, "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean);
      expect(spawnsAfter).toHaveLength(0);
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });

  // protects=disconnecting or editing pairing A never interrupts pairing B's active turn on the same Codex client; fails_when=closeWarmLeases or invalidateClient drops pairing B's active server
  it("never interrupts pairing B's active Codex turn when pairing A is edited or disconnected", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();
    const holdFile = join(tempDir, "hold-pairing-b");
    const activeFile = join(tempDir, "pairing-b-active");
    await writeFile(holdFile, "hold");

    const fakeCodex = join(commands, "fake-codex-pairings.mjs");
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
let t = 0;
let turn = 0;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (!msg.method) return;
  if (msg.method === "initialize") send({ id: msg.id, result: { userAgent: "codex-cli/0.170.0" } });
  else if (msg.method === "model/list") send({ id: msg.id, result: { data: [{ id: "m1", displayName: "M1", description: "", isDefault: true }] } });
  else if (msg.method === "thread/start") send({ id: msg.id, result: { thread: { id: "thr-" + (++t), cwd: msg.params?.cwd ?? "" }, model: "m1" } });
  else if (msg.method === "turn/start") {
    const tid = msg.params?.threadId ?? "";
    const turnId = "turn-" + (++turn);
    const text = (msg.params?.input ?? []).map((x) => x.text ?? "").join("");
    send({ id: msg.id, result: { turn: { id: turnId } } });
    send({ method: "turn/started", params: { threadId: tid, turn: { id: turnId } } });
    const finish = () => {
      send({ method: "item/completed", params: { threadId: tid, item: { id: "m-" + turn, type: "agentMessage", text: "Pairing B survived." } } });
      send({ method: "turn/completed", params: { threadId: tid, turn: { id: turnId, status: "completed" } } });
    };
    if (text.includes("HOLD_PAIRING_B")) {
      writeFileSync(${JSON.stringify(activeFile)}, String(process.pid));
      const iv = setInterval(() => {
        if (!existsSync(${JSON.stringify(holdFile)})) { clearInterval(iv); finish(); }
      }, 20);
    } else finish();
  } else if (msg.id !== undefined) send({ id: msg.id, result: {} });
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
      await core.setAgentsEnabled(true);
      const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
      const noteA = await core.createMind({ title: "Note A", folderId: harbour.id });
      const noteB = await core.createMind({ title: "Note B", folderId: harbour.id });
      const pA = await core.connectAgent({
        name: "Codex A",
        client: "codex",
        folderIds: [harbour.id],
        propose: false,
      });
      const pB = await core.connectAgent({
        name: "Codex B",
        client: "codex",
        folderIds: [harbour.id],
        propose: false,
      });
      core.on("consent.requested", (req) => {
        void core.respondToConsent(req.requestId, true);
      });
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") events.push(event);
      });

      // Pairing A completes a warm turn.
      const a = await core.askInNote({
        mindId: noteA.id,
        pairingId: pA.pairing.id,
        words: "A warm",
      });
      expect(a.kind).toBe("started");
      await expect.poll(() => events.length).toBe(1);

      // Pairing B starts an active turn and holds mid-turn.
      const b = await core.askInNote({
        mindId: noteB.id,
        pairingId: pB.pairing.id,
        words: "HOLD_PAIRING_B",
      });
      expect(b.kind).toBe("started");
      if (b.kind !== "started") throw new Error("Expected started");
      await expect
        .poll(async () => (await readFile(activeFile, "utf8").catch(() => "")) !== "")
        .toBe(true);

      // Edit pairing A (triggers invalidatePreflight) and disconnect pairing A (triggers forgetPairing + closeWarmLeases).
      await core.updateAgent(pA.pairing.id, { propose: true });
      await core.disconnectAgent(pA.pairing.id);

      // Release pairing B -> MUST land cleanly!
      await rm(holdFile, { force: true });
      await expect
        .poll(() => events.find((e) => e.conversationId === b.conversationId)?.state)
        .toBe("landed");
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });

  // protects=stopping a warm ACP turn while session/new is in flight still captures a late sessionId on stdout and deletes it so no orphaned session remains in the CLI's history; fails_when=the warm path skips observing stdout after abort and leaves late-stopped-session undeleted
  it("deletes a late OpenCode session/new ID captured during Stop on the warm path", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const acpScratchRoot = join(tempDir, "acp-scratch");
    await mkdir(acpScratchRoot, { recursive: true });
    const shim = await buildAgentShim();
    const startedNewFile = join(tempDir, "started-new");
    const deletedLogFile = join(tempDir, "deleted-sessions.ndjson");

    const fakeOpencode = join(commands, "fake-opencode-late-new.mjs");
    await writeFile(
      fakeOpencode,
      `#!${process.execPath}
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.4.2"); process.exit(0); }
if (args[0] === "debug" && args[1] === "agent") { console.log(JSON.stringify({ permission: [] })); process.exit(0); }
if (args[0] === "acp") {
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "opencode", version: "2.4.2" }, agentCapabilities: { loadSession: true } } });
    } else if (msg.method === "session/new") {
      writeFileSync(${JSON.stringify(startedNewFile)}, "1");
      const flushLate = () => {
        send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "late-stopped-session", modes: { currentModeId: "build", availableModes: [{ id: "build", name: "Build" }] } } });
        process.exit(0);
      };
      process.once("SIGTERM", flushLate);
      setTimeout(flushLate, 5_000).unref();
    } else if (msg.method === "session/delete") {
      appendFileSync(${JSON.stringify(deletedLogFile)}, JSON.stringify(msg.params?.sessionId ?? "") + "\\n");
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
    } else if (msg.id !== undefined) {
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
    }
  });
}
`,
    );
    await chmod(fakeOpencode, 0o755);

    const ownAi = createOwnAi({
      opencodeCommand: fakeOpencode,
      conversations: join(dataDir, "conversations"),
      acpScratchRoot,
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
      await core.setOwnAiProgram("opencode", true);

      // Turn 1 prewarms OpenCode and sends session/new on the warm server, pausing before replying.
      const t1 = await core.askInNote({ mindId: noteA.id, words: "Open warm session" });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") throw new Error("Expected started");
      await expect
        .poll(async () => (await readFile(startedNewFile, "utf8").catch(() => "")) === "1", {
          timeout: 10_000,
        })
        .toBe(true);

      // Stop Turn 1 -> SIGTERM causes fake OpenCode to flush its late session/new response on stdout during teardown.
      await core.stopInNote(t1.conversationId);

      await expect
        .poll(
          async () =>
            (await readFile(deletedLogFile, "utf8").catch(() => ""))
              .split("\n")
              .filter(Boolean)
              .map((line) => JSON.parse(line) as string),
          { timeout: 10_000 },
        )
        .toContain("late-stopped-session");
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });

  // protects=a warm Codex server started under an account login closes when that account signs out even if a custom provider is ready, and runs the follow-up turn on a fresh process instead of reusing the signed-out account server; fails_when=codexStillSignedIn returns true via the custom provider and reuses the account-launched warm PID
  it("closes an account-launched warm Codex server on sign-out even when a custom provider is ready", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();
    const authFile = join(tempDir, "codex-account-signed-in");
    const logFile = join(tempDir, "codex-custom-fallback.ndjson");
    await writeFile(authFile, "1");

    const fakeCodex = join(commands, "fake-codex-custom-fallback.mjs");
    await writeFile(
      fakeCodex,
      `#!${process.execPath}
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, ...o }) + "\\n");
if (args.includes("--version")) { console.log("codex-cli 0.170.0"); process.exit(0); }
if (args[0] === "login" && args[1] === "status") {
  process.exit(existsSync(${JSON.stringify(authFile)}) ? 0 : 1);
}
if (args.includes("app-server")) {
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      send({ id: msg.id, result: { userAgent: "codex-cli/0.170.0" } });
    } else if (msg.method === "config/read") {
      send({
        id: msg.id,
        result: {
          config: {
            model_provider: "local",
            model_providers: {
              local: {
                name: "Local",
                base_url: "http://127.0.0.1:1/v1",
                wire_api: "responses",
                requires_openai_auth: false,
              },
            },
          },
        },
      });
    } else if (msg.method === "model/list") {
      send({ id: msg.id, result: { data: [] } });
    } else if (msg.method === "thread/start" || msg.method === "thread/resume") {
      send({ id: msg.id, result: { thread: { id: "thr-custom-1", cwd: msg.params?.cwd ?? "" }, model: "m1" } });
    } else if (msg.method === "turn/start") {
      const tid = msg.params?.threadId ?? "thr-custom-1";
      log({ event: "turn" });
      send({ id: msg.id, result: { turn: { id: "t-1" } } });
      send({ method: "turn/started", params: { threadId: tid, turn: { id: "t-1" } } });
      send({ method: "item/completed", params: { threadId: tid, item: { id: "msg-1", type: "agentMessage", text: "PID=" + process.pid } } });
      send({ method: "turn/completed", params: { threadId: tid, turn: { id: "t-1", status: "completed" } } });
    } else if (msg.id !== undefined) {
      send({ id: msg.id, result: {} });
    }
  });
}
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

      // Turn 1 starts a warm server under account login.
      const t1 = await core.askInNote({ mindId: noteA.id, words: "Account warm" });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") throw new Error("Expected started");
      await expect.poll(() => events.length).toBe(1);
      expect(events[0]?.state).toBe("landed");

      // Account signs out while the custom provider stays configured and ready.
      await rm(authFile, { force: true });

      // Turn 2 must close the account-launched warm server and run on a fresh PID.
      const t2 = await core.askInNote({
        mindId: noteA.id,
        conversationId: t1.conversationId,
        words: "After account sign-out",
      });
      expect(t2.kind).toBe("started");
      await expect.poll(() => events.length).toBe(2);
      expect(events[1]?.state).toBe("landed");

      const turns = (await readFile(logFile, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { pid: number; event: string });
      expect(turns).toHaveLength(2);
      expect(turns[1]?.pid).not.toBe(turns[0]?.pid);
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });

  // protects=stopping a live Note turn immediately drops MCP authority to zero even during the graceful stop grace window, keeps the warm lease alive only when the runner retains its warm process, and re-binds on the next turn; fails_when=an MCP call succeeds during grace or while idle after user Stop
  it.each([true])(
    "keeps the warm lease with zero idle authority during grace and after user Stop, and re-binds on the next turn (conversation files %s)",
    async (files) => {
      const { core, noteA, run, waitForTurns } = await setupEnv(files);
      try {
        await core.setOwnAiProgram("codex", true);
        let persistedClient: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
        const enteredTurn1 = Promise.withResolvers<void>();
        const graceEntered = Promise.withResolvers<void>();
        const finishGrace = Promise.withResolvers<void>();
        let turn2Title = "";
        let turn2Passages = 0;
        const read = files
          ? { name: "read_mind", arguments: { mindId: noteA.id } }
          : { name: "search", arguments: { query: "212,000 riders" } };
        let calls = 0;
        run.setOnRun(async (request) => {
          calls += 1;
          if (!persistedClient) {
            persistedClient = await connectLegacyAgent(request.server);
          }
          if (calls === 1) {
            request.started?.();
            enteredTurn1.resolve();
            await new Promise<void>((resolve) => {
              request.signal.addEventListener("abort", () => resolve(), { once: true });
            });
            graceEntered.resolve();
            await finishGrace.promise;
            throw new DOMException("Stopped", "AbortError");
          }
          const found = await persistedClient.callTool(read);
          expect(found.isError).not.toBe(true);
          turn2Title = (found.structuredContent as { title?: string })?.title ?? "";
          turn2Passages =
            (found.structuredContent as { passages?: { passageId: string }[] })?.passages?.length ??
            0;
          return { kind: "finished", reply: "Recovered after Stop." };
        });

        const first = await core.askInNote({ mindId: noteA.id, words: "Stop me" });
        expect(first.kind).toBe("started");
        if (first.kind !== "started") return;
        await enteredTurn1.promise;
        run.closedWarms.length = 0;
        const stopPromise = core.stopInNote(first.conversationId);
        await graceEntered.promise;

        // Even DURING the grace window before the runner finishes settling, MCP calls MUST be refused!
        const getClient = () => persistedClient;
        const idleClient = getClient();
        if (!idleClient) throw new Error("Expected warm MCP client to be connected.");
        const duringGraceRead = await idleClient.callTool(read);
        expect(duringGraceRead.isError).toBe(true);

        finishGrace.resolve();
        await stopPromise;
        await waitForTurns(1);

        // User Stop did not tear down the warm lease/pool, yet idle authority remains zero.
        expect(run.closedWarms).toHaveLength(0);
        const idleRead = await idleClient.callTool(read);
        expect(idleRead.isError).toBe(true);

        // Next prompt reuses the SAME warm lease and re-binds active access cleanly.
        const second = await core.askInNote({
          mindId: noteA.id,
          conversationId: first.conversationId,
          words: "Continue after Stop",
        });
        expect(second.kind).toBe("started");
        await waitForTurns(2);
        expect(run.runs[1]?.leaseKey).toBe(run.runs[0]?.leaseKey);
        expect(run.runs[1]?.token).toBe(run.runs[0]?.token);
        if (files) expect(turn2Title).toBe("Harbour Note A");
        else expect(turn2Passages).toBeGreaterThan(0);

        await idleClient.close().catch(() => undefined);
      } finally {
        core.close();
      }
    },
  );

  // protects=Finding 4: when a hard Stop evicts the warm server, the core closes the old MCP lease so a surviving connection cannot regain authority when the next turn starts; fails_when=a hard Stop retains the old leaseKey/token and grants the surviving connection Turn 2 authority
  it("closes the warm MCP lease on hard Stop when the runner evicts the server so a surviving connection cannot regain authority", async () => {
    const { core, noteA, run, waitForTurns } = await setupEnv();
    try {
      await core.setOwnAiProgram("codex", true);
      let survivingClient: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
      const enteredTurn1 = Promise.withResolvers<void>();
      const turn2Active = Promise.withResolvers<void>();
      const releaseTurn2 = Promise.withResolvers<void>();
      let calls = 0;
      run.setOnRun(async (request) => {
        calls += 1;
        if (calls === 1) {
          survivingClient = await connectLegacyAgent(request.server);
          request.started?.();
          enteredTurn1.resolve();
          await new Promise<void>((_resolve, reject) => {
            request.signal.addEventListener(
              "abort",
              () => {
                // Simulate hard Stop fallback: runner kills and evicts the warm server.
                run.setWarmRetained(false);
                reject(new DOMException("Stopped", "AbortError"));
              },
              { once: true },
            );
          });
        }
        request.started?.();
        turn2Active.resolve();
        await releaseTurn2.promise;
        return { kind: "finished", reply: "Turn 2 fresh." };
      });

      const first = await core.askInNote({ mindId: noteA.id, words: "Hard stop me" });
      expect(first.kind).toBe("started");
      if (first.kind !== "started") return;
      await enteredTurn1.promise;
      await core.stopInNote(first.conversationId);
      await waitForTurns(1);

      // Start Turn 2: must allocate a brand-new leaseKey and token, never reusing the evicted lease.
      run.setWarmRetained(true);
      const second = await core.askInNote({
        mindId: noteA.id,
        conversationId: first.conversationId,
        words: "Fresh lease after hard Stop",
      });
      expect(second.kind).toBe("started");
      await turn2Active.promise;

      expect(run.runs[1]?.leaseKey).toBeTruthy();
      expect(run.runs[1]?.leaseKey).not.toBe(run.runs[0]?.leaseKey);
      expect(run.runs[1]?.token).not.toBe(run.runs[0]?.token);

      // The surviving MCP connection from the hard-stopped Turn 1 MUST NOT regain authority during Turn 2.
      const getOldClient = () => survivingClient;
      const oldClient = getOldClient();
      if (!oldClient) throw new Error("Expected surviving client.");
      const probe = await oldClient
        .callTool({ name: "search", arguments: { query: "212,000 riders" } })
        .catch(() => ({ isError: true }));
      expect(probe.isError).toBe(true);

      releaseTurn2.resolve();
      await waitForTurns(2);
      await oldClient.close().catch(() => undefined);
    } finally {
      core.close();
    }
  });

  // protects=Finding 1: Claude Code Stop sends cancel_queued (never cancelQueued), stops forwarding prompts during grace, and retires the warm process when queued prompts cannot be confirmed drained (still_queued non-empty); fails_when=cancelQueued is sent or a process with unconfirmed queued work is reused
  it("sends cancel_queued on Claude Stop and retires the warm process when queued work is not confirmed drained", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();
    const logFile = join(tempDir, "claude-cancel-queued.ndjson");
    const queuedSeenFile = join(tempDir, "claude-queued-seen");

    const fakeClaude = join(commands, "fake-claude-cancel-queued.mjs");
    await writeFile(
      fakeClaude,
      `#!${process.execPath}
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, ...o }) + "\\n");
if (args.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") { console.log("ok"); process.exit(0); }
log({ event: "spawn" });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let initialized = false;
let userCount = 0;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    const sub = msg.request?.subtype;
    if (sub === "initialize") {
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { hooks_applied: true, hook_on_failure_supported: true, current_permission_mode: "default", capabilities: ["interrupt_cancel_queued_v1"] } } });
    } else if (sub === "get_settings") {
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { effective: {} } } });
    } else if (sub === "interrupt") {
      log({ event: "interrupt", keys: Object.keys(msg.request ?? {}), cancel_queued: msg.request?.cancel_queued, cancelQueued: msg.request?.cancelQueued });
      // Report still_queued non-empty so adapter must retire this process instead of reusing it.
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { still_queued: ["q-1"] } } });
      send({ type: "result", subtype: "error_during_execution", is_error: true, result: "" });
    }
  } else if (msg.type === "user") {
    userCount += 1;
    const text = msg.message?.content ?? "";
    log({ event: "user", userCount, text: text.slice(-40) });
    if (!initialized) {
      initialized = true;
      send({ type: "system", subtype: "init", session_id: "sess-cq-1", model: "claude-sonnet-5-5", permissionMode: "default", tools: [], mcp_servers: [{ name: "incarnamind", status: "connected" }] });
    }
    if (text.includes("HOLD_TURN_1")) {
      send({ type: "user", isReplay: true, message: msg.message });
      send({ type: "assistant", message: { content: [{ type: "text", text: "Holding..." }] } });
    } else if (text.includes("QUEUED_FOLLOWUP") && userCount === 2) {
      // Do NOT replay yet (remains untaken on stdin), signal test that it arrived on stdin.
      writeFileSync(${JSON.stringify(queuedSeenFile)}, "1");
    } else {
      send({ type: "user", isReplay: true, message: msg.message });
      send({ type: "assistant", message: { content: [{ type: "text", text: "FreshPID=" + process.pid }] } });
      send({ type: "result", subtype: "success", is_error: false, result: "FreshPID=" + process.pid });
    }
  }
});
`,
    );
    await chmod(fakeClaude, 0o755);

    const ownAi = createOwnAi({
      command: fakeClaude,
      conversations: join(dataDir, "conversations"),
      warmIdleMs: 10_000,
      stopGraceMs: 500,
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
      await core.setOwnAiProgram("claude-code", true);
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") events.push(event);
      });
      const readLog = async () =>
        (await readFile(logFile, "utf8").catch(() => ""))
          .split("\n")
          .filter(Boolean)
          .map(
            (line) =>
              JSON.parse(line) as {
                pid: number;
                event: string;
                cancel_queued?: boolean;
                cancelQueued?: boolean;
              },
          );

      const t1 = await core.askInNote({ mindId: noteA.id, words: "HOLD_TURN_1" });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") throw new Error("Expected started");
      await expect.poll(async () => (await readLog()).some((e) => e.event === "user")).toBe(true);

      // Queue a follow-up while Turn 1 is live and send it now so it sits untaken on Claude's stdin.
      const q = await core.askInNote({
        mindId: noteA.id,
        conversationId: t1.conversationId,
        words: "QUEUED_FOLLOWUP",
      });
      expect(q.kind).toBe("sent");
      if (q.kind !== "sent") throw new Error("Expected sent");
      await core.sendNowInNote(t1.conversationId, q.turnId);
      await expect
        .poll(async () => (await readFile(queuedSeenFile, "utf8").catch(() => "")) === "1")
        .toBe(true);

      await core.stopInNote(t1.conversationId);
      // Core carries the untaken follow-up into a new turn -> must spawn a FRESH PID (never reuse PID 1).
      await expect
        .poll(() => events.filter((e) => e.state === "landed").length, { timeout: 10_000 })
        .toBe(1);

      const log = await readLog();
      const interrupts = log.filter((e) => e.event === "interrupt");
      expect(interrupts).toHaveLength(1);
      expect(interrupts[0]?.cancel_queued).toBe(true);
      expect(interrupts[0]?.cancelQueued).toBeUndefined();
      const spawns = log.filter((e) => e.event === "spawn");
      expect(spawns).toHaveLength(2);
      expect(spawns[1]?.pid).not.toBe(spawns[0]?.pid);
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });

  // protects=Finding 2: Codex rejects turn/interrupt with -32600 -> warm server is evicted/closed instead of reused on the next turn; fails_when=-32600 marks lastTurnGracefulStop true and reuses the same Codex PID
  it("closes the warm Codex server when turn/interrupt returns -32600 instead of reusing it", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();
    const logFile = join(tempDir, "codex-32600.ndjson");
    const activeFile = join(tempDir, "codex-32600-active");

    const fakeCodex = join(commands, "fake-codex-32600.mjs");
    await writeFile(
      fakeCodex,
      `#!${process.execPath}
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, ...o }) + "\\n");
if (args.includes("--version")) { console.log("codex-cli 0.170.0"); process.exit(0); }
if (args[0] === "login" && args[1] === "status") { console.log("ok"); process.exit(0); }
if (args.includes("app-server")) {
  log({ event: "spawn" });
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
  let turns = 0;
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      send({ id: msg.id, result: { userAgent: "codex-cli/0.170.0" } });
    } else if (msg.method === "model/list") {
      send({ id: msg.id, result: { data: [] } });
    } else if (msg.method === "thread/start" || msg.method === "thread/resume") {
      send({ id: msg.id, result: { thread: { id: "thr-32600", cwd: msg.params?.cwd ?? "" }, model: "m1" } });
    } else if (msg.method === "turn/start") {
      turns += 1;
      const tid = msg.params?.threadId ?? "thr-32600";
      const text = (msg.params?.input ?? []).map((x) => x.text ?? "").join("");
      const turnId = "t-" + turns;
      log({ event: "turn" });
      send({ id: msg.id, result: { turn: { id: turnId } } });
      send({ method: "turn/started", params: { threadId: tid, turn: { id: turnId } } });
      if (text.includes("the User's request: HOLD_32600")) {
        writeFileSync(${JSON.stringify(activeFile)}, String(process.pid));
      } else {
        send({ method: "item/completed", params: { threadId: tid, item: { id: "m-" + turns, type: "agentMessage", text: "PID=" + process.pid } } });
        send({ method: "turn/completed", params: { threadId: tid, turn: { id: turnId, status: "completed" } } });
      }
    } else if (msg.method === "turn/interrupt") {
      log({ event: "interrupt" });
      send({ id: msg.id, error: { code: -32600, message: "different turn is active" } });
    } else if (msg.id !== undefined) {
      send({ id: msg.id, result: {} });
    }
  });
}
`,
    );
    await chmod(fakeCodex, 0o755);

    const ownAi = createOwnAi({
      codexCommand: fakeCodex,
      conversations: join(dataDir, "conversations"),
      warmIdleMs: 10_000,
      stopGraceMs: 500,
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

      const t1 = await core.askInNote({ mindId: noteA.id, words: "HOLD_32600" });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") throw new Error("Expected started");
      await expect
        .poll(async () => (await readFile(activeFile, "utf8").catch(() => "")) !== "")
        .toBe(true);

      await core.stopInNote(t1.conversationId);
      await expect.poll(() => events.length).toBe(1);
      expect(events[0]?.state).toBe("stopped");

      // Turn 2 must NOT reuse the PID whose turn/interrupt returned -32600.
      const t2 = await core.askInNote({
        mindId: noteA.id,
        conversationId: t1.conversationId,
        words: "After 32600",
      });
      expect(t2.kind).toBe("started");
      await expect.poll(() => events.length).toBe(2);
      expect(events[1]?.state).toBe("landed");

      const log = (await readFile(logFile, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { pid: number; event: string });
      const startedTurns = log.filter((e) => e.event === "turn");
      expect(startedTurns).toHaveLength(2);
      expect(startedTurns[1]?.pid).not.toBe(startedTurns[0]?.pid);
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });

  // protects=Finding 3: OpenCode Stop sends the required cancelled reply to a pending permission request before session/cancel (keeping the warm server alive when cancelled cleanly) and retires the warm server if session/prompt settles with an error during grace; fails_when=pending questions are dropped without replying cancelled or a prompt error is treated as a clean graceful stop
  it("answers pending OpenCode permission prompt cancelled on Stop and retires the warm session on prompt error", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const acpScratchRoot = join(tempDir, "acp-scratch");
    await mkdir(acpScratchRoot, { recursive: true });
    const shim = await buildAgentShim();
    const logFile = join(tempDir, "opencode-stop-f3.ndjson");
    const permPendingFile = join(tempDir, "opencode-perm-pending");
    const errPendingFile = join(tempDir, "opencode-err-pending");

    const fakeOpencode = join(commands, "fake-opencode-stop-f3.mjs");
    await writeFile(
      fakeOpencode,
      `#!${process.execPath}
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, ...o }) + "\\n");
if (args.includes("--version")) { console.log("2.4.2"); process.exit(0); }
if (args[0] === "debug" && args[1] === "agent") { console.log(JSON.stringify({ permission: [] })); process.exit(0); }
if (args[0] === "acp") {
  log({ event: "spawn" });
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
  let activePromptId = null;
  let activeMode = "";
  let gotPermCancelled = false;
  let gotCancelNotify = false;
  const finishPermCancelIfReady = () => {
    if (activeMode === "perm" && activePromptId !== null && gotPermCancelled && gotCancelNotify) {
      const id = activePromptId;
      activePromptId = null;
      send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
    }
  };
  const connectMcpFromConfig = () => {
    try {
      const cfg = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || "{}");
      const entry = cfg.mcp?.servers?.incarnamind_note ?? cfg.mcp?.incarnamind_note;
      if (!entry || !Array.isArray(entry.command)) return;
      const [cmd, ...cmdArgs] = entry.command;
      const env = { ...process.env, ...(entry.environment || {}) };
      for (const [k, v] of Object.entries(env)) {
        if (typeof v === "string" && v.startsWith("{file:") && v.endsWith("}")) {
          env[k] = readFileSync(v.slice(6, -1), "utf8").trim();
        }
      }
      const mcp = spawn(cmd, cmdArgs, { env, stdio: ["pipe", "pipe", "ignore"] });
      mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "opencode", version: "2.4.2" } } }) + "\\n");
      mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
      mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
      mcp.stdout.on("data", (d) => { if (String(d).includes('"id":2')) mcp.kill(); });
    } catch {}
  };
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "opencode", version: "2.4.2" }, agentCapabilities: { loadSession: true } } });
    } else if (msg.method === "session/new" || msg.method === "session/load") {
      connectMcpFromConfig();
      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "oc-f3-1", modes: { currentModeId: "build", availableModes: [{ id: "build", name: "Build" }] } } });
    } else if (msg.method === "session/prompt") {
      const text = (msg.params?.prompt ?? []).map((p) => p.text ?? "").join("");
      if (text.includes("HOLD_PERM")) {
        activePromptId = msg.id;
        activeMode = "perm";
        gotPermCancelled = false;
        gotCancelNotify = false;
        send({
          jsonrpc: "2.0",
          id: 901,
          method: "session/request_permission",
          params: {
            sessionId: "oc-f3-1",
            toolCall: { toolCallId: "tc-1", kind: "execute", title: "Run shell", rawInput: { command: "echo hi" } },
            options: [{ optionId: "once", kind: "allow_once", name: "Allow once" }, { optionId: "deny", kind: "reject_once", name: "Deny" }],
          },
        });
        writeFileSync(${JSON.stringify(permPendingFile)}, "1");
      } else if (text.includes("HOLD_ERR")) {
        activePromptId = msg.id;
        activeMode = "err";
        writeFileSync(${JSON.stringify(errPendingFile)}, "1");
      } else {
        send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "oc-f3-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "PID=" + process.pid } } } });
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      }
    } else if (msg.method === "session/cancel") {
      log({ event: "session/cancel" });
      if (activeMode === "perm") {
        gotCancelNotify = true;
        finishPermCancelIfReady();
      } else if (activeMode === "err" && activePromptId !== null) {
        const id = activePromptId;
        activePromptId = null;
        send({ jsonrpc: "2.0", id, error: { code: -32603, message: "prompt failed during cancel" } });
      }
    } else if (msg.id === 901 && msg.result !== undefined) {
      log({ event: "perm_reply", outcome: msg.result?.outcome?.outcome });
      if (msg.result?.outcome?.outcome === "cancelled") {
        gotPermCancelled = true;
        finishPermCancelIfReady();
      }
    } else if (msg.id !== undefined) {
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
    }
  });
}
`,
    );
    await chmod(fakeOpencode, 0o755);

    const ownAi = createOwnAi({
      opencodeCommand: fakeOpencode,
      conversations: join(dataDir, "conversations"),
      acpScratchRoot,
      warmIdleMs: 10_000,
      stopGraceMs: 600,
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
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") events.push(event);
      });
      const readLog = async () =>
        (await readFile(logFile, "utf8").catch(() => ""))
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as { pid: number; event: string; outcome?: string });

      // Part A: Stop while a permission prompt is pending -> receives { outcome: "cancelled" } + session/cancel, keeps PID 1 warm!
      const t1 = await core.askInNote({ mindId: noteA.id, words: "HOLD_PERM" });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") throw new Error("Expected started");
      await expect
        .poll(async () => (await readFile(permPendingFile, "utf8").catch(() => "")) === "1", {
          timeout: 10_000,
        })
        .toBe(true);
      await core.stopInNote(t1.conversationId);
      await expect.poll(() => events.length, { timeout: 10_000 }).toBe(1);
      expect(events[0]?.state).toBe("stopped");

      const afterPermStop = await readLog();
      expect(afterPermStop.some((e) => e.event === "perm_reply" && e.outcome === "cancelled")).toBe(
        true,
      );
      const pid1 = afterPermStop.find((e) => e.event === "spawn")?.pid ?? 0;
      expect(pid1).toBeGreaterThan(0);

      // Part B: Turn 2 reuses PID 1, then Stop triggers a session/prompt JSON-RPC error -> must retire PID 1!
      const t2 = await core.askInNote({
        mindId: noteA.id,
        conversationId: t1.conversationId,
        words: "HOLD_ERR",
      });
      expect(t2.kind).toBe("started");
      await expect
        .poll(async () => (await readFile(errPendingFile, "utf8").catch(() => "")) === "1", {
          timeout: 10_000,
        })
        .toBe(true);
      expect((await readLog()).filter((e) => e.event === "spawn")).toHaveLength(1);

      await core.stopInNote(t1.conversationId);
      await expect.poll(() => events.length, { timeout: 10_000 }).toBe(2);
      expect(events[1]?.state).toBe("stopped");

      // Turn 3 must NOT reuse PID 1 after the prompt error!
      const t3 = await core.askInNote({
        mindId: noteA.id,
        conversationId: t1.conversationId,
        words: "After prompt error",
      });
      expect(t3.kind).toBe("started");
      await expect.poll(() => events.length, { timeout: 10_000 }).toBe(3);
      expect(events[2]?.state).toBe("landed");
      const spawns = (await readLog()).filter((e) => e.event === "spawn");
      expect(spawns).toHaveLength(2);
      expect(spawns[1]?.pid).not.toBe(pid1);
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });

  // protects=a stale result from an earlier prompt arriving during Claude Stop grace does not settle the interrupted follow-up turn or leave the process/MCP lease reusable; fails_when=saving the earlier prompt's result on interrupt receipt marks the warm process idle and reuses PID 1 on the next turn
  it("retires the warm Claude process and lease when only a stale earlier result arrives during Stop grace", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();
    const logFile = join(tempDir, "claude-stale-result.ndjson");
    const p2TakenFile = join(tempDir, "claude-p2-taken");

    const fakeClaude = join(commands, "fake-claude-stale-result.mjs");
    await writeFile(
      fakeClaude,
      `#!${process.execPath}
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, ...o }) + "\\n");
if (args.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") { console.log("ok"); process.exit(0); }
log({ event: "spawn" });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let initialized = false;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    const sub = msg.request?.subtype;
    if (sub === "initialize") {
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { hooks_applied: true, hook_on_failure_supported: true, current_permission_mode: "default", capabilities: ["interrupt_cancel_queued_v1"] } } });
    } else if (sub === "get_settings") {
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { effective: {} } } });
    } else if (sub === "interrupt") {
      log({ event: "interrupt" });
      // Emit ONLY Prompt 1's stale result before the interrupt receipt; Prompt 2's interrupted turn never finishes within grace.
      send({ type: "result", subtype: "success", is_error: false, result: "Stale P1 result" });
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { still_queued: [], cancelled: [] } } });
    }
  } else if (msg.type === "user") {
    const text = msg.message?.content ?? "";
    if (!initialized) {
      initialized = true;
      send({ type: "system", subtype: "init", session_id: "sess-stale-1", model: "claude-sonnet-5-5", permissionMode: "default", tools: [], mcp_servers: [{ name: "incarnamind", status: "connected" }] });
    }
    send({ type: "user", isReplay: true, message: msg.message });
    if (text.includes("HOLD_P1")) {
      send({ type: "assistant", message: { content: [{ type: "text", text: "P1 working..." }] } });
    } else if (text.includes("ACTIVE_P2")) {
      writeFileSync(${JSON.stringify(p2TakenFile)}, "1");
    } else {
      send({ type: "assistant", message: { content: [{ type: "text", text: "FreshPID=" + process.pid }] } });
      send({ type: "result", subtype: "success", is_error: false, result: "FreshPID=" + process.pid });
    }
  }
});
`,
    );
    await chmod(fakeClaude, 0o755);

    const ownAi = createOwnAi({
      command: fakeClaude,
      conversations: join(dataDir, "conversations"),
      warmIdleMs: 10_000,
      stopGraceMs: 250,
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
      await core.setOwnAiProgram("claude-code", true);
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") events.push(event);
      });
      const readLog = async () =>
        (await readFile(logFile, "utf8").catch(() => ""))
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as { pid: number; event: string });

      const t1 = await core.askInNote({ mindId: noteA.id, words: "HOLD_P1" });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") throw new Error("Expected started");
      await expect.poll(async () => (await readLog()).some((e) => e.event === "spawn")).toBe(true);

      // Send P2 into the live process so Claude replays it as active while P1's result is still pending.
      const p2 = await core.askInNote({
        mindId: noteA.id,
        conversationId: t1.conversationId,
        words: "ACTIVE_P2",
      });
      expect(p2.kind).toBe("sent");
      if (p2.kind !== "sent") throw new Error("Expected sent");
      await core.sendNowInNote(t1.conversationId, p2.turnId);
      await expect
        .poll(async () => (await readFile(p2TakenFile, "utf8").catch(() => "")) === "1")
        .toBe(true);

      await core.stopInNote(t1.conversationId);
      await expect
        .poll(() => events.some((e) => e.state === "stopped"), { timeout: 10_000 })
        .toBe(true);

      // Next turn MUST spawn a fresh Claude PID (PID 1 was retired because only stale P1's result arrived).
      const tNext = await core.askInNote({
        mindId: noteA.id,
        conversationId: t1.conversationId,
        words: "After stale result stop",
      });
      expect(tNext.kind).toBe("started");
      if (tNext.kind !== "started") throw new Error("Expected started");
      await expect
        .poll(() => events.find((e) => e.turnId === tNext.turnId)?.state, { timeout: 10_000 })
        .toBe("landed");

      const spawns = (await readLog()).filter((e) => e.event === "spawn");
      expect(spawns).toHaveLength(2);
      expect(spawns[1]?.pid).not.toBe(spawns[0]?.pid);
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });

  // protects=when Claude finishes a background task (background.running() false) while still owing the follow-up background result (background.goesOn() true, saved answer in kept), Stop takes the hard-stop path and preserves the saved answer instead of dropping it; fails_when=graceful Stop runs while background.goesOn() is true and drops the saved answer
  it("preserves Claude's saved answer when Stop arrives while a completed background task's result is still owed", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();
    const readyToStopFile = join(tempDir, "claude-bg-owed-ready");

    const fakeClaude = join(commands, "fake-claude-bg-owed.mjs");
    await writeFile(
      fakeClaude,
      `#!${process.execPath}
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") { console.log("ok"); process.exit(0); }
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    const sub = msg.request?.subtype;
    if (sub === "initialize") {
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { hooks_applied: true, hook_on_failure_supported: true, current_permission_mode: "default", capabilities: ["interrupt_cancel_queued_v1"] } } });
    } else if (sub === "get_settings") {
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { effective: {} } } });
    } else if (sub === "interrupt") {
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { still_queued: [], cancelled: [] } } });
    }
  } else if (msg.type === "user") {
    send({ type: "system", subtype: "init", session_id: "sess-bg-owed-1", model: "claude-sonnet-5-5", permissionMode: "default", tools: [], mcp_servers: [{ name: "incarnamind", status: "connected" }] });
    send({ type: "user", isReplay: true, message: msg.message });
    send({ type: "system", subtype: "task_started", task_id: "bg-1", is_backgrounded: true });
    send({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "bg-1" }] });
    send({ type: "assistant", message: { content: [{ type: "text", text: "Saved initial answer." }] } });
    send({ type: "result", subtype: "success", is_error: false, result: "Saved initial answer." });
    // Task ends (background.running() becomes false), but run-1 is unanswered so background.goesOn() stays true.
    send({ type: "system", subtype: "task_notification", task_id: "bg-1", run_id: "run-1", status: "completed" });
    send({ type: "system", subtype: "background_tasks_changed", tasks: [] });
    setTimeout(() => writeFileSync(${JSON.stringify(readyToStopFile)}, "1"), 30);
  }
});
`,
    );
    await chmod(fakeClaude, 0o755);

    const ownAi = createOwnAi({
      command: fakeClaude,
      conversations: join(dataDir, "conversations"),
      warmIdleMs: 10_000,
      settleMs: 5_000,
      stopGraceMs: 500,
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
      await core.setOwnAiProgram("claude-code", true);
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") events.push(event);
      });

      const t1 = await core.askInNote({ mindId: noteA.id, words: "Run background task" });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") throw new Error("Expected started");
      await expect
        .poll(async () => (await readFile(readyToStopFile, "utf8").catch(() => "")) === "1", {
          timeout: 10_000,
        })
        .toBe(true);

      await core.stopInNote(t1.conversationId);
      await expect.poll(() => events.length, { timeout: 10_000 }).toBe(1);
      expect(events[0]?.problem).toBe("background-stopped");
      expect(events[0]?.reply).toContain("Saved initial answer.");
    } finally {
      core.close();
      await ownAi.closeWarm?.();
    }
  });
});

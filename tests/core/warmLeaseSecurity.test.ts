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
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { type AgentLaunch, ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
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
      expect(run.runs[1]?.leaseKey).toBeUndefined();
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
});

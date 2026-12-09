/**
 * Deterministic ordering tests for Note-input AI writes (#4272):
 * 1. Every ordering of early apply (`saveCheckpoint` with `turnId`), Yjs sync of accepted edits
 *    back to core, multi-write turns, and `request.end` (`withNoteCheckpoints` -> `saveAiCheckpoint`)
 *    produces exactly one `"accept"` History Checkpoint holding the pre-AI Note.
 * 2. A turn whose request fails after an early apply keeps its pre-AI History Checkpoint and can
 *    restore the Note to its pre-AI text.
 * 3. Continuing a warm conversation from a different Note awaits closing the stale cross-Note warm
 *    process before starting Turn 2, and pressing Stop while it closes settles as `"stopped"`
 *    without starting Turn 2.
 */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { MIND_CONTENT_FIELD, type NoteTurnEvent } from "../../src/core/api";
import { docOf } from "../../src/core/proposals/merge";
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

interface Harness {
  core: ReturnType<typeof startCore>;
  noteA: { id: string };
  noteB: { id: string };
  turns: NoteTurnEvent[];
  runs: Array<{ client: OwnAiClient; leaseKey?: string }>;
  setOnRun: (
    fn:
      | ((
          request: Parameters<OwnAiRunner["run"]>[0],
        ) => Promise<Awaited<ReturnType<OwnAiRunner["run"]>>>)
      | null,
  ) => void;
  setOnCloseWarm: (
    fn: ((client?: OwnAiClient, conversationKey?: string) => Promise<void>) | null,
  ) => void;
  waitForEnd: (turnId: string) => Promise<NoteTurnEvent>;
}

async function setupHarness(): Promise<Harness> {
  const dataDir = await createTempDataFolder();
  const home = await createTempDataFolder();
  const applications = await createTempDataFolder();
  const commands = await createTempDataFolder();
  const tempDir = await createTempDataFolder();
  const shim = await buildAgentShim();

  const runs: Harness["runs"] = [];
  let onRun: Parameters<Harness["setOnRun"]>[0] = null;
  let onCloseWarm: Parameters<Harness["setOnCloseWarm"]>[0] = null;

  const runner: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async () => true,
    preflightFresh: async () => true,
    status: async () => ({ kind: "ready" }),
    hasWarm: () => true,
    run: async (request) => {
      runs.push({
        client: request.client,
        ...(request.leaseKey !== undefined && { leaseKey: request.leaseKey }),
      });
      if (onRun) return onRun(request);
      request.started?.();
      return { kind: "finished", reply: "Done." };
    },
    closeWarm: async (client, conversationKey) => {
      if (onCloseWarm) await onCloseWarm(client, conversationKey);
    },
    purge: async () => true,
  };

  const core = startCore(dataDir, {
    paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
    ownAi: runner,
    agents: {
      ...(await agentsAdapter(dataDir)),
      shimScript: shim,
      applications: [applications],
      commandFolders: async () => [commands],
      openLink: async () => undefined,
    },
  });

  await core.setOwnAiProgram("claude-code", true);
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const noteA = await core.createMind({ title: "Note A", folderId: folder.id });
  const noteB = await core.createMind({ title: "Note B", folderId: folder.id });
  const clientA = await connectToMind(core, noteA.id);
  writeMind(clientA, [note("Original line before AI.")]);
  await clientA.settled();

  const turns: NoteTurnEvent[] = [];
  const waiters = new Map<string, (event: NoteTurnEvent) => void>();
  core.on("agents.noteTurn", (event) => {
    if (event.state === "working") return;
    turns.push(event);
    const resolve = waiters.get(event.turnId);
    if (resolve) {
      waiters.delete(event.turnId);
      resolve(event);
    }
  });

  const waitForEnd = (turnId: string): Promise<NoteTurnEvent> => {
    const already = turns.find((e) => e.turnId === turnId);
    if (already) return Promise.resolve(already);
    return new Promise((resolve) => {
      waiters.set(turnId, resolve);
    });
  };

  return {
    core,
    noteA,
    noteB,
    turns,
    runs,
    setOnRun: (fn) => {
      onRun = fn;
    },
    setOnCloseWarm: (fn) => {
      onCloseWarm = fn;
    },
    waitForEnd,
  };
}

async function proposeAppend(
  agent: Awaited<ReturnType<typeof connectLegacyAgent>>,
  mindId: string,
  text: string,
): Promise<void> {
  const read = (await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }))
    .structuredContent as { version: string; markdown: string };
  const names = [...(read.markdown ?? "").matchAll(/^¶(\d+)/gm)].map((m) => Number(m[1]));
  const result = await agent.callTool({
    name: "propose_changes",
    arguments: {
      mindId,
      version: read.version,
      changes: [{ paragraph: `¶${Math.max(1, ...names)}+`, text }],
    },
  });
  if (result.isError) throw new Error(`propose_changes failed: ${JSON.stringify(result)}`);
}

function acceptAllPendingInClient(client: Awaited<ReturnType<typeof connectToMind>>): void {
  const blocks = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
  const requests = new Set(pendingProposals(blocks).map((each) => each.request));
  expect(requests.size).toBeGreaterThan(0);
  client.doc.transact(() => {
    resolveProposals(blocks, (ref) => requests.has(ref.request), "accept");
  });
}

function restoredCheckpointText(bytes: Uint8Array): string {
  const doc = docOf(bytes);
  try {
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    resolveProposals(blocks, () => true, "reject");
    return blocks.toString();
  } finally {
    doc.destroy();
  }
}

async function acceptCheckpoints(core: ReturnType<typeof startCore>, mindId: string) {
  const { checkpoints } = await core.listCheckpoints(mindId);
  return checkpoints.filter((cp) => cp.reason === "accept");
}

describe("Turn Checkpoint & Cross-Note Warm Close Ordering (#4272)", () => {
  // protects=every ordering of early apply, Yjs sync back to core, folded multi-write turns, and request.end saves exactly one pre-AI accept Checkpoint stamped with AI provenance; fails_when=early apply syncing before request.end or a second write in the same turn creates a duplicate accept Checkpoint
  test.each([
    { order: "R -> E -> S (endTurn before early apply and sync)" as const },
    { order: "E -> R -> S (early apply checkpoint, then endTurn, then sync)" as const },
    { order: "E -> S -> R (early apply + sync before endTurn)" as const },
    { order: "E1 -> S1 -> E2 -> S2 -> R (two writes in one turn before endTurn)" as const },
  ])("produces exactly one pre-AI accept Checkpoint for $order", async ({ order }) => {
    const h = await setupHarness();
    const client = await connectToMind(h.core, h.noteA.id);
    try {
      const canFinish = Promise.withResolvers<void>();
      const write1Done = Promise.withResolvers<void>();
      const allowWrite2 = Promise.withResolvers<void>();
      const write2Done = Promise.withResolvers<void>();
      const twoWrites = order.startsWith("E1");

      h.setOnRun(async (request) => {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        try {
          await proposeAppend(agent, h.noteA.id, "AI write one.");
          write1Done.resolve();
          if (twoWrites) {
            await allowWrite2.promise;
            await proposeAppend(agent, h.noteA.id, "AI write two.");
            write2Done.resolve();
          }
          await canFinish.promise;
          return { kind: "finished", reply: "Updated note." };
        } finally {
          await agent.close();
        }
      });

      const started = await h.core.askInNote({ mindId: h.noteA.id, words: "Add summary" });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("Expected started");
      const { turnId } = started;

      await write1Done.promise;
      await client.settled();

      if (order.startsWith("R -> E -> S")) {
        canFinish.resolve();
        const ended = await h.waitForEnd(turnId);
        expect(ended.state).toBe("landed");
        await h.core.saveCheckpoint(h.noteA.id, "accept", { turnId });
        acceptAllPendingInClient(client);
        await client.settled();
      } else if (order.startsWith("E -> R -> S")) {
        await h.core.saveCheckpoint(h.noteA.id, "accept", { turnId });
        canFinish.resolve();
        const ended = await h.waitForEnd(turnId);
        expect(ended.state).toBe("landed");
        acceptAllPendingInClient(client);
        await client.settled();
      } else if (order.startsWith("E -> S -> R")) {
        await h.core.saveCheckpoint(h.noteA.id, "accept", { turnId });
        acceptAllPendingInClient(client);
        await client.settled();
        canFinish.resolve();
        const ended = await h.waitForEnd(turnId);
        expect(ended.state).toBe("landed");
      } else {
        // E1 -> S1 -> E2 -> S2 -> R
        await h.core.saveCheckpoint(h.noteA.id, "accept", { turnId });
        acceptAllPendingInClient(client);
        await client.settled();
        allowWrite2.resolve();
        await write2Done.promise;
        await client.settled();
        // Even if renderer calls saveCheckpoint again for write 2 with the same turnId, core returns the first.
        await h.core.saveCheckpoint(h.noteA.id, "accept", { turnId });
        acceptAllPendingInClient(client);
        await client.settled();
        canFinish.resolve();
        const ended = await h.waitForEnd(turnId);
        expect(ended.state).toBe("landed");
      }

      const cps = await acceptCheckpoints(h.core, h.noteA.id);
      expect(cps).toHaveLength(1);
      const cp = cps[0];
      expect(cp).toBeDefined();
      if (!cp) throw new Error("Expected one accept checkpoint");

      // Checkpoint restores the pre-AI state (Original line only, not AI write one/two).
      const content = await h.core.readVersionContent({ kind: "mind", id: h.noteA.id }, cp.id);
      expect(content.kind).toBe("mind");
      if (content.kind === "mind") {
        const text = restoredCheckpointText(content.snapshot);
        expect(text).toContain("Original line before AI.");
        expect(text).not.toContain("AI write one.");
        expect(text).not.toContain("AI write two.");
      }

      // Unified version list attributes that single checkpoint to the AI turn.
      const listed = await h.core.listVersions({ kind: "mind", id: h.noteA.id });
      const aiVersions = listed.versions.filter((v) => v.actor.kind === "ai");
      expect(aiVersions).toHaveLength(1);
      expect(aiVersions[0]?.id).toBe(cp.id);
    } finally {
      h.core.close();
    }
  });

  // protects=when a turn fails after an early apply has already landed and synced, the pre-AI History Checkpoint remains saved and restores the pre-AI Note; fails_when=a failed turn drops or duplicates the pre-AI Checkpoint
  test("keeps the one pre-AI History Checkpoint when a turn fails after an early apply", async () => {
    const h = await setupHarness();
    const client = await connectToMind(h.core, h.noteA.id);
    try {
      const write1Done = Promise.withResolvers<void>();
      const failNow = Promise.withResolvers<void>();

      h.setOnRun(async (request) => {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        try {
          await proposeAppend(agent, h.noteA.id, "Landed before failure.");
          write1Done.resolve();
          await failNow.promise;
          return { kind: "failed", reason: "other" };
        } finally {
          await agent.close();
        }
      });

      const started = await h.core.askInNote({ mindId: h.noteA.id, words: "Write then fail" });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("Expected started");

      await write1Done.promise;
      await client.settled();
      await h.core.saveCheckpoint(h.noteA.id, "accept", { turnId: started.turnId });
      acceptAllPendingInClient(client);
      await client.settled();

      failNow.resolve();
      const ended = await h.waitForEnd(started.turnId);
      // A write that already landed is never shown as failed afterwards.
      expect(ended.state).toBe("landed");

      const cps = await acceptCheckpoints(h.core, h.noteA.id);
      expect(cps).toHaveLength(1);
      const cp = cps[0];
      if (!cp) throw new Error("Expected checkpoint");
      const content = await h.core.readVersionContent({ kind: "mind", id: h.noteA.id }, cp.id);
      expect(content.kind).toBe("mind");
      if (content.kind === "mind") {
        const text = restoredCheckpointText(content.snapshot);
        expect(text).toContain("Original line before AI.");
        expect(text).not.toContain("Landed before failure.");
      }
    } finally {
      h.core.close();
    }
  });

  // protects=when an idle Checkpoint already holds the exact state right before early apply in E -> S -> R order, upgrading and linking it to turnId keeps one accept Checkpoint instead of creating a post-accept duplicate; fails_when=reusing an existing Checkpoint on unchanged content fails to link turnId
  test("does not duplicate accept Checkpoint when early apply upgrades an unchanged idle Checkpoint before syncing", async () => {
    const h = await setupHarness();
    const client = await connectToMind(h.core, h.noteA.id);
    try {
      const writeDone = Promise.withResolvers<void>();
      const canFinish = Promise.withResolvers<void>();

      h.setOnRun(async (request) => {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        try {
          await proposeAppend(agent, h.noteA.id, "Second turn write.");
          writeDone.resolve();
          await canFinish.promise;
          return { kind: "finished", reply: "Done." };
        } finally {
          await agent.close();
        }
      });

      const started = await h.core.askInNote({ mindId: h.noteA.id, words: "Retry summary" });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("Expected started");

      await writeDone.promise;
      await client.settled();
      // An idle checkpoint fires right before early apply saves its accept checkpoint.
      const idleCp = await h.core.saveCheckpoint(h.noteA.id, "idle");
      const reused = await h.core.saveCheckpoint(h.noteA.id, "accept", { turnId: started.turnId });
      expect(reused.id).toBe(idleCp.id);
      acceptAllPendingInClient(client);
      await client.settled();

      canFinish.resolve();
      const ended = await h.waitForEnd(started.turnId);
      expect(ended.state).toBe("landed");

      const cps = await acceptCheckpoints(h.core, h.noteA.id);
      expect(cps).toHaveLength(1);
      expect(cps[0]?.id).toBe(idleCp.id);
    } finally {
      h.core.close();
    }
  });

  // protects=continuing a warm conversation from a different Note awaits closing the stale cross-Note warm process before starting Turn 2; fails_when=Turn 2 calls runner.run while closeWarm for Turn 1 is still in flight
  test("awaits closing the stale cross-Note warm process before starting Turn 2 on another Note", async () => {
    const h = await setupHarness();
    try {
      // Turn 1 on Note A leaves an idle warm lease.
      const t1 = await h.core.askInNote({ mindId: h.noteA.id, words: "Start on Note A" });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") throw new Error("Expected started");
      expect((await h.waitForEnd(t1.turnId)).state).toBe("landed");
      expect(h.runs).toHaveLength(1);

      // Gate closeWarm for cross-Note continuation onto Note B.
      const closeStarted = Promise.withResolvers<void>();
      const allowCloseFinish = Promise.withResolvers<void>();
      let closeFinished = false;
      h.setOnCloseWarm(async () => {
        closeStarted.resolve();
        await allowCloseFinish.promise;
        closeFinished = true;
      });
      let run2SawCloseFinished: boolean | null = null;
      h.setOnRun(async (request) => {
        run2SawCloseFinished = closeFinished;
        request.started?.();
        return { kind: "finished", reply: "Continued on Note B." };
      });

      const t2 = await h.core.askInNote({
        mindId: h.noteB.id,
        conversationId: t1.conversationId,
        words: "Continue on Note B",
      });
      expect(t2.kind).toBe("started");
      if (t2.kind !== "started") throw new Error("Expected started");

      await closeStarted.promise;
      // Flush microtasks/macrotask: Turn 2 must NOT have called runner.run yet.
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(h.runs).toHaveLength(1);

      allowCloseFinish.resolve();
      const ended2 = await h.waitForEnd(t2.turnId);
      expect(ended2.state).toBe("landed");
      expect(h.runs).toHaveLength(2);
      expect(run2SawCloseFinished).toBe(true);
      expect(h.runs[1]?.leaseKey).toBeTruthy();
      expect(h.runs[1]?.leaseKey).not.toBe(h.runs[0]?.leaseKey);
    } finally {
      h.core.close();
    }
  });

  // protects=pressing Stop while a stale cross-Note warm process is still closing settles as stopped without ever starting Turn 2; fails_when=Turn 2 spawns after Stop or ends as failed
  test("cancels cleanly as stopped without starting Turn 2 when Stop is pressed while the stale cross-Note lease closes", async () => {
    const h = await setupHarness();
    try {
      const t1 = await h.core.askInNote({ mindId: h.noteA.id, words: "Start on Note A" });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") throw new Error("Expected started");
      expect((await h.waitForEnd(t1.turnId)).state).toBe("landed");
      expect(h.runs).toHaveLength(1);

      const closeStarted = Promise.withResolvers<void>();
      const allowCloseFinish = Promise.withResolvers<void>();
      let closeCalls = 0;
      h.setOnCloseWarm(async () => {
        closeCalls += 1;
        if (closeCalls === 1) {
          closeStarted.resolve();
          await allowCloseFinish.promise;
        }
      });

      const t2 = await h.core.askInNote({
        mindId: h.noteB.id,
        conversationId: t1.conversationId,
        words: "Continue on Note B then stop",
      });
      expect(t2.kind).toBe("started");
      if (t2.kind !== "started") throw new Error("Expected started");

      await closeStarted.promise;
      await h.core.stopInNote(t1.conversationId);
      allowCloseFinish.resolve();

      const ended2 = await h.waitForEnd(t2.turnId);
      expect(ended2.state).toBe("stopped");
      expect(ended2.problem).toBeNull();
      // runner.run was never called for Turn 2.
      expect(h.runs).toHaveLength(1);

      // A later Turn 3 on Note B runs cleanly with no leftover busy lease.
      h.setOnCloseWarm(null);
      const t3 = await h.core.askInNote({
        mindId: h.noteB.id,
        conversationId: t1.conversationId,
        words: "Turn 3 after stop",
      });
      expect(t3.kind).toBe("started");
      if (t3.kind !== "started") throw new Error("Expected started");
      expect((await h.waitForEnd(t3.turnId)).state).toBe("landed");
      expect(h.runs).toHaveLength(2);
    } finally {
      h.core.close();
    }
  });
});

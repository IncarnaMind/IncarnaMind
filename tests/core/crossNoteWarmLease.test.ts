import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import {
  retireStaleWarmLeases,
  type ScopedWarmLease,
} from "../../src/core/agents/conversationLease";
import type { NoteTurnEvent } from "../../src/core/api";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type CloseFn = (client?: OwnAiClient, key?: string) => Promise<void>;

async function createCrossNoteHarness() {
  const dataDir = await createTempDataFolder();
  const home = await createTempDataFolder();
  const applications = await createTempDataFolder();
  const commands = await createTempDataFolder();
  const tempDir = await createTempDataFolder();
  const shim = await buildAgentShim();
  const runs: Array<{ at: number; leaseKey?: string }> = [];
  const alive = new Set<string>();
  const closeCalls: Array<{
    client?: OwnAiClient;
    key?: string;
    beganAt: number;
    endedAt?: number;
  }> = [];
  let closeFn: CloseFn | null = null;

  const runner: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async () => true,
    preflightFresh: async () => true,
    status: async () => ({ kind: "ready" }),
    hasWarm: (_client, _key, lease) => alive.has(lease),
    run: async (request) => {
      runs.push({
        at: Date.now(),
        ...(request.leaseKey !== undefined && { leaseKey: request.leaseKey }),
      });
      request.started?.();
      if (request.leaseKey) alive.add(request.leaseKey);
      return { kind: "finished", reply: "Done." };
    },
    closeWarm: async (client, key) => {
      const record: { client?: OwnAiClient; key?: string; beganAt: number; endedAt?: number } = {
        beganAt: Date.now(),
        ...(client !== undefined && { client }),
        ...(key !== undefined && { key }),
      };
      closeCalls.push(record);
      alive.clear();
      if (closeFn) await closeFn(client, key);
      record.endedAt = Date.now();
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

  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => {
    events.push(event);
  });

  const waitEnd = async (turnId: string, timeoutMs = 4000): Promise<NoteTurnEvent | null> => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const ended = events.find((each) => each.turnId === turnId && each.state !== "working");
      if (ended) return ended;
      await sleep(10);
    }
    return null;
  };

  return {
    core,
    noteA,
    noteB,
    runs,
    closeCalls,
    events,
    waitEnd,
    setClose: (fn: CloseFn | null) => {
      closeFn = fn;
    },
  };
}

describe("Cross-Note warm lease retirement (#4272)", () => {
  // protects=continuing a warm conversation on another Note awaits closing the earlier Note's warm process before starting turn 2 (#4272); fails_when=turn 2 calls runner.run while the stale Note's closeWarm is still pending
  test("awaits stale cross-Note closeWarm before starting turn 2", async () => {
    const h = await createCrossNoteHarness();
    const release = Promise.withResolvers<void>();
    try {
      const t1 = await h.core.askInNote({ mindId: h.noteA.id, words: "Start on A" });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") return;
      expect((await h.waitEnd(t1.turnId))?.state).toBe("landed");
      expect(h.runs).toHaveLength(1);

      h.setClose(() => release.promise);
      const t2 = await h.core.askInNote({
        mindId: h.noteB.id,
        conversationId: t1.conversationId,
        words: "Continue on B",
      });
      expect(t2.kind).toBe("started");
      if (t2.kind !== "started") return;

      await sleep(80);
      expect(h.closeCalls).toHaveLength(1);
      expect(h.closeCalls[0]?.endedAt).toBeUndefined();
      // Turn 2 must NOT have called runner.run while Note A's warm process is still closing.
      expect(h.runs).toHaveLength(1);

      release.resolve();
      const end2 = await h.waitEnd(t2.turnId);
      expect(end2?.state).toBe("landed");
      expect(h.runs).toHaveLength(2);
      expect(h.closeCalls[0]?.endedAt).toBeDefined();
      expect(h.runs[1]?.at).toBeGreaterThanOrEqual(h.closeCalls[0]?.endedAt ?? 0);
      expect(h.runs[1]?.leaseKey).not.toBe(h.runs[0]?.leaseKey);
    } finally {
      release.resolve();
      h.core.close();
    }
  });

  // protects=pressing Stop while a stale cross-Note closeWarm is pending emits stopped immediately without running turn 2, while a later turn still waits for the retiring close to settle (#4272); fails_when=Stop hangs waiting on closeWarm or a subsequent turn starts before closeWarm finishes
  test("ends turn at once on Stop while closeWarm is pending and still guards the next turn", async () => {
    const h = await createCrossNoteHarness();
    const hung = Promise.withResolvers<void>();
    let closeSettled = false;
    void hung.promise.then(() => {
      closeSettled = true;
    });
    try {
      const t1 = await h.core.askInNote({ mindId: h.noteA.id, words: "Start on A" });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") return;
      expect((await h.waitEnd(t1.turnId))?.state).toBe("landed");

      h.setClose(() => hung.promise);
      const t2 = await h.core.askInNote({
        mindId: h.noteB.id,
        conversationId: t1.conversationId,
        words: "Continue on B",
      });
      expect(t2.kind).toBe("started");
      if (t2.kind !== "started") return;

      await sleep(50);
      expect(h.closeCalls).toHaveLength(1);
      expect(h.runs).toHaveLength(1);

      await h.core.stopInNote(t1.conversationId);
      const end2 = await h.waitEnd(t2.turnId, 2_000);
      expect(end2?.state).toBe("stopped");
      expect(end2?.problem).toBeNull();
      // Turn 2 settled while the retiring closeWarm promise was still unresolved.
      expect(closeSettled).toBe(false);
      // Turn 2 never called runner.run and did not start a duplicate closeWarm.
      expect(h.runs).toHaveLength(1);
      expect(h.closeCalls).toHaveLength(1);

      // A third turn on Note B started while closeWarm is still hung waits for it, never racing it.
      const t3 = await h.core.askInNote({
        mindId: h.noteB.id,
        conversationId: t1.conversationId,
        words: "Retry on B",
      });
      expect(t3.kind).toBe("started");
      if (t3.kind !== "started") return;
      await sleep(60);
      expect(h.runs).toHaveLength(1);

      // Once the retiring closeWarm settles, turn 3 runs and lands cleanly.
      hung.resolve();
      const end3 = await h.waitEnd(t3.turnId);
      expect(end3?.state).toBe("landed");
      expect(h.runs).toHaveLength(2);
    } finally {
      hung.resolve();
      h.core.close();
    }
  });

  // protects=retireStaleWarmLeases calls closeWarm once when multiple stale leases exist for other Notes on the same conversation and zero times when none exist (#4253 item 5); fails_when=closeWarm is called per stale entry or when no stale entries exist
  test("retireStaleWarmLeases invokes closeWarm once across multiple stale entries and never for zero (#4253)", async () => {
    const mk = (mindId: string): ScopedWarmLease => ({
      key: `claude-code:p1:c1:${mindId}`,
      pairingId: "p1",
      client: "claude-code",
      conversationId: "c1",
      mindId,
      inUse: false,
      idleTimer: null,
    });
    const pending = new Map<string, Promise<void>>();
    const closedEntries: string[] = [];
    const closeWarm = vi.fn(async () => {});

    // Zero stale leases -> closeWarm is not called.
    const none = retireStaleWarmLeases(
      [mk("m-target")],
      pending,
      { pairingId: "p1", client: "claude-code", conversationId: "c1", mindId: "m-target" },
      async (e) => {
        closedEntries.push(e.mindId);
      },
      closeWarm,
    );
    expect(none).toEqual({ busy: false, retiring: null });
    expect(closeWarm).toHaveBeenCalledTimes(0);
    expect(closedEntries).toEqual([]);

    // Two stale leases on other Notes of the same conversation -> both entries closed, closeWarm called once.
    const two = retireStaleWarmLeases(
      [mk("m-old-1"), mk("m-old-2"), mk("m-target")],
      pending,
      { pairingId: "p1", client: "claude-code", conversationId: "c1", mindId: "m-target" },
      async (e) => {
        closedEntries.push(e.mindId);
      },
      closeWarm,
    );
    expect(two.busy).toBe(false);
    if (!two.busy) await two.retiring;
    expect(closedEntries).toEqual(["m-old-1", "m-old-2"]);
    expect(closeWarm).toHaveBeenCalledTimes(1);
  });
});

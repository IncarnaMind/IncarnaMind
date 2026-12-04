import { describe, expect, it, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { RunCall } from "../../src/core/agents/askedChecks";
import { createNoteCheckShares, createTurnChecks } from "../../src/core/agents/noteCheckShares";
import { createOwnAiChecks } from "../../src/core/agents/ownRun";
import type { AgentPairing, OwnAiCheckEnd, ReplyCheckEnd } from "../../src/core/api";

const PAIRING: AgentPairing = {
  id: "pairing-1",
  name: "Codex",
  folderIds: [],
  client: "codex",
  propose: false,
  lastUsedAt: null,
  createdAt: "2026-11-30T00:00:00.000Z",
};

describe("own-AI check stop followed immediately by recheck", () => {
  // protects=stopping a running own-AI Note check and pressing Check again before the stopping run finishes teardown starts a fresh check instead of attaching to the dying one; fails_when=the second check returns started for the stopping run and ends stopped with no second run launched
  it("waits for a stopping Note check to finish teardown and starts a fresh run", async () => {
    const ended: OwnAiCheckEnd[] = [];
    const calls: ((call: RunCall) => void)[] = [];
    let releaseFirstExit = () => {};
    let runCount = 0;

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      run: async (request) => {
        runCount += 1;
        const which = runCount;
        request.started?.();
        if (which === 1) {
          await new Promise<void>((resolve) => {
            request.signal.addEventListener("abort", () => {
              releaseFirstExit = resolve;
            });
          });
          return { kind: "failed", reason: "other" };
        }
        calls[which - 1]?.({
          tool: "report_check",
          summary: "Tides",
          outcome: "done",
          problem: null,
          count: 1,
          documentIds: [],
          effects: [],
        });
        return { kind: "finished", reply: "Checked." };
      },
      purge: async () => true,
    };

    const checks = createOwnAiChecks({
      runner,
      askable: () => [PAIRING],
      checkGrant: (_pairingId, _mindId, _stopped, _share, onCall) => {
        if (onCall) calls.push(onCall);
        return {
          launch: { command: "incarnamind", args: [], env: {} },
          end: async () => undefined,
        };
      },
      consented: async () => true,
      heldBack: () => null,
      stillReading: () => false,
      progress: () => ({ done: 1, total: 1 }),
      onReachChange: () => () => undefined,
      ended: (end) => ended.push(end),
      titleOf: () => "Tides",
      lifetime: new AbortController().signal,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(await checks.check("mind-1")).toEqual({ kind: "started", pairing: PAIRING });
    checks.stop("mind-1");

    // Re-check immediately while the first run is still exiting after abort.
    const secondStart = checks.check("mind-1");
    await Promise.resolve();
    releaseFirstExit();

    expect(await secondStart).toEqual({ kind: "started", pairing: PAIRING });
    await vi.waitFor(() => expect(ended).toHaveLength(2));
    expect(ended[0]).toMatchObject({ mindId: "mind-1", outcome: "stopped" });
    expect(ended[1]).toMatchObject({ mindId: "mind-1", outcome: "landed", problem: null });
    expect(runCount).toBe(2);
    expect(checks.runningChecks()).toEqual([]);
  });

  // protects=stopping a running own-AI reply check and rechecking before teardown finishes launches a new reply check; fails_when=the recheck attaches to the stopping reply check and drops the request
  it("waits for a stopping reply check to finish teardown and starts a fresh run", async () => {
    const replyEnded: ReplyCheckEnd[] = [];
    const calls: ((call: RunCall) => void)[] = [];
    let releaseFirstExit = () => {};
    let runCount = 0;

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      run: async (request) => {
        runCount += 1;
        const which = runCount;
        request.started?.();
        if (which === 1) {
          await new Promise<void>((resolve) => {
            request.signal.addEventListener("abort", () => {
              releaseFirstExit = resolve;
            });
          });
          return { kind: "failed", reason: "other" };
        }
        calls[which - 1]?.({
          tool: "report_check",
          summary: "Reply",
          outcome: "done",
          problem: null,
          count: 1,
          documentIds: [],
          effects: [],
        });
        return { kind: "finished", reply: "Checked." };
      },
      purge: async () => true,
    };

    const checks = createOwnAiChecks({
      runner,
      askable: () => [PAIRING],
      checkGrant: () => ({
        launch: { command: "incarnamind", args: [], env: {} },
        end: async () => undefined,
      }),
      replyCheckGrant: (_pairingId, _turnId, _mindId, _stopped, onCall) => {
        if (onCall) calls.push(onCall);
        return {
          launch: { command: "incarnamind", args: [], env: {} },
          end: async () => undefined,
        };
      },
      consented: async () => true,
      heldBack: () => null,
      stillReading: () => false,
      progress: () => ({ done: 1, total: 1 }),
      onReachChange: () => () => undefined,
      ended: () => undefined,
      replyEnded: (end) => replyEnded.push(end),
      titleOf: () => "Tides",
      lifetime: new AbortController().signal,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    const target = { turnId: "turn-1", conversationId: "conv-1", mindId: "mind-1" };
    expect(await checks.checkReply(target)).toEqual({ kind: "started", pairing: PAIRING });
    checks.stopReply("turn-1");

    const secondStart = checks.checkReply(target);
    await Promise.resolve();
    releaseFirstExit();

    expect(await secondStart).toEqual({ kind: "started", pairing: PAIRING });
    await vi.waitFor(() => expect(replyEnded).toHaveLength(2));
    expect(replyEnded[0]).toMatchObject({ turnId: "turn-1", outcome: "stopped" });
    expect(replyEnded[1]).toMatchObject({ turnId: "turn-1", outcome: "landed", problem: null });
    expect(runCount).toBe(2);
  });

  // protects=a Stop pressed after a Check was queued behind a stopping run cancels the queued Check before it launches; fails_when=the queued Check launches a second run after the User pressed Stop
  it("cancels a queued Check when Stop arrives before the stopping run finishes", async () => {
    const ended: OwnAiCheckEnd[] = [];
    let releaseFirstExit = () => {};
    let runCount = 0;

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      run: async (request) => {
        runCount += 1;
        request.started?.();
        await new Promise<void>((resolve) => {
          request.signal.addEventListener("abort", () => {
            releaseFirstExit = resolve;
          });
        });
        return { kind: "failed", reason: "other" };
      },
      purge: async () => true,
    };

    const checks = createOwnAiChecks({
      runner,
      askable: () => [PAIRING],
      checkGrant: () => ({
        launch: { command: "incarnamind", args: [], env: {} },
        end: async () => undefined,
      }),
      consented: async () => true,
      heldBack: () => null,
      stillReading: () => false,
      progress: () => ({ done: 1, total: 1 }),
      onReachChange: () => () => undefined,
      ended: (end) => ended.push(end),
      titleOf: () => "Tides",
      lifetime: new AbortController().signal,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(await checks.check("mind-1")).toEqual({ kind: "started", pairing: PAIRING });
    checks.stop("mind-1");

    const queued = checks.check("mind-1");
    await Promise.resolve();
    checks.stop("mind-1");
    releaseFirstExit();

    expect(await queued).toEqual({ kind: "stopped" });
    await vi.waitFor(() => expect(ended).toHaveLength(1));
    expect(ended[0]).toMatchObject({ mindId: "mind-1", outcome: "stopped" });
    expect(runCount).toBe(1);
    expect(checks.runningChecks()).toEqual([]);
  });
});

describe("turn check share lease after finish", () => {
  // protects=calling share(mindId, true) on a finished TurnCheckTracker never acquires an orphaned lease; fails_when=a late call acquires a lease after finish() that is never released
  it("returns undefined and acquires no lease once finish() has run", () => {
    const shares = createNoteCheckShares();
    const acquireSpy = vi.fn((mindId: string) => shares.acquire(mindId));
    const tracker = createTurnChecks({
      acquireShare: acquireSpy,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(tracker.share("mind-1", true)).toBeDefined();
    expect(acquireSpy).toHaveBeenCalledTimes(1);
    tracker.finish(false, "conv-1:");

    expect(tracker.share("mind-1", true)).toBeUndefined();
    expect(acquireSpy).toHaveBeenCalledTimes(1);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentPairing,
  CoreEventListener,
  CoreEventName,
  OwnAiCheckStarted,
} from "../../src/core/api";

const {
  listeners,
  cancelCheck,
  stopItemCheck: coreStop,
  listRunningChecks,
} = vi.hoisted(() => ({
  listeners: new Map<string, Set<(payload: unknown) => void>>(),
  cancelCheck: vi.fn(async () => undefined),
  stopItemCheck: vi.fn(async () => undefined),
  listRunningChecks: vi.fn<() => Promise<{ builtIn: never[]; ownAi: OwnAiCheckStarted[] }>>(
    async () => ({ builtIn: [], ownAi: [] }),
  ),
}));

function emit<E extends CoreEventName>(event: E, payload: unknown): void {
  for (const listener of listeners.get(event) ?? []) listener(payload);
}

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: <E extends CoreEventName>(event: E, listener: CoreEventListener<E>) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener as (payload: unknown) => void);
      listeners.set(event, set);
      return () => set.delete(listener as (payload: unknown) => void);
    },
    cancelCheck,
    stopItemCheck: coreStop,
    listRunningChecks,
  },
  files: {},
}));

const PAIRING: AgentPairing = {
  id: "pairing-1",
  name: "Claude Code",
  client: "claude-code",
  folderIds: [],
  propose: false,
  createdAt: "2026-11-29T00:00:00.000Z",
  lastUsedAt: null,
};

import {
  heardOwnCheckStarted,
  hydrateOwnAiChecks,
  installAskedAgent,
  ownAiHydrationWatermark,
  useAgentAsked,
} from "../../src/renderer/src/askedAgent";
import {
  claimCheckHold,
  isCheckHoldOwned,
  onHeldCheckEnded,
  releaseCheckHold,
} from "../../src/renderer/src/checkHoldSync";
import {
  heardCheckRunning,
  hydrateRunningChecks,
  resetCheckSync,
  setCheckRunning,
  stopCheck,
  useChecks,
} from "../../src/renderer/src/checks";
import { installEarlyChecks, useEarlyChecks } from "../../src/renderer/src/earlyChecks";
import { stopItemCheck } from "../../src/renderer/src/itemCheck";
import { installWrittenChecks } from "../../src/renderer/src/writtenChecks";

describe("running check sync across windows (#3937)", () => {
  afterEach(() => {
    resetCheckSync();
    useChecks.setState({ running: {}, background: {}, problems: {} });
    useAgentAsked.setState({ byKey: {} });
    useEarlyChecks.setState({ byMind: {} });
    cancelCheck.mockClear();
    coreStop.mockClear();
  });

  // protects=a built-in Check running in Window 1 shows in Window 2 with Stop, Stop cancels once and clears both, and Window 1's own reading->checkMind transition is never clobbered (#3937); fails_when=Window 2 misses running state, Stop fails to cancel, or reading end clears Window 1's local hold
  it("syncs built-in checks across windows without clobbering a local reading transition", () => {
    // Window 2 hears a remote check start and can stop it.
    heardCheckRunning({
      mindId: "mind-1",
      requestId: "req-remote",
      action: "whole-mind",
      running: true,
    });
    expect(useChecks.getState().running["mind-1"]).toEqual({
      requestId: "req-remote",
      action: "whole-mind",
    });

    stopCheck("mind-1");
    expect(cancelCheck).toHaveBeenCalledTimes(1);
    expect(cancelCheck).toHaveBeenCalledWith("req-remote");

    heardCheckRunning({
      mindId: "mind-1",
      requestId: "req-remote",
      action: "whole-mind",
      running: false,
    });
    expect(useChecks.getState().running["mind-1"]).toBeUndefined();

    // Hydrating a check already running before this window opened shows it immediately.
    hydrateRunningChecks([{ mindId: "mind-2", requestId: "req-2", action: "whole-mind" }]);
    expect(useChecks.getState().running["mind-2"]).toEqual({
      requestId: "req-2",
      action: "whole-mind",
    });

    // Local request started in this window (e.g. reading -> checkMind) is not cleared by the reading end event.
    setCheckRunning("mind-3", { requestId: "req-local", action: "reading" });
    heardCheckRunning({
      mindId: "mind-3",
      requestId: "req-local",
      action: "reading",
      running: false,
    });
    expect(useChecks.getState().running["mind-3"]).toEqual({
      requestId: "req-local",
      action: "reading",
    });
    setCheckRunning("mind-3", null);
    expect(useChecks.getState().running["mind-3"]).toBeUndefined();

    // Concurrent local and remote checks on the same Mind: local completion falls back to remote.
    setCheckRunning("mind-4", { requestId: "req-local-4", action: "check-against-documents" });
    heardCheckRunning({
      mindId: "mind-4",
      requestId: "req-remote-4",
      action: "check-against-documents",
      running: true,
    });
    expect(useChecks.getState().running["mind-4"]).toEqual({
      requestId: "req-local-4",
      action: "check-against-documents",
    });
    setCheckRunning("mind-4", null);
    expect(useChecks.getState().running["mind-4"]).toEqual({
      requestId: "req-remote-4",
      action: "check-against-documents",
    });
    heardCheckRunning({
      mindId: "mind-4",
      requestId: "req-remote-4",
      action: "check-against-documents",
      running: false,
    });
    expect(useChecks.getState().running["mind-4"]).toBeUndefined();
  });

  // protects=stopping a remote Check during contradiction watch cancels both the held Note Check request and the contradiction watch request (#3937); fails_when=stopCheck cancels only the first requestId in remoteByMind
  it("cancels every active remote request for a Mind when Stop is pressed during contradiction watch", () => {
    heardCheckRunning({
      mindId: "mind-watch",
      requestId: "req-hold",
      action: "whole-mind",
      running: true,
    });
    heardCheckRunning({
      mindId: "mind-watch",
      requestId: "req-watch",
      action: "contradiction-watch",
      running: true,
    });

    stopCheck("mind-watch");
    expect(cancelCheck).toHaveBeenCalledWith("req-hold");
    expect(cancelCheck).toHaveBeenCalledWith("req-watch");
    expect(cancelCheck).toHaveBeenCalledTimes(2);
  });

  // protects=Window A ignores its own hold broadcast while showing its price question, and clears that question if Window B stops the held Check (#3937); fails_when=Window A shows running over its own price question or never hears Window B stop it
  it("ignores own hold broadcast during price question and notifies when another window stops it", () => {
    const ended: Array<{ mindId: string; requestId: string }> = [];
    const unsubscribe = onHeldCheckEnded((mindId, requestId) => ended.push({ mindId, requestId }));
    try {
      claimCheckHold("req-price-ask");
      heardCheckRunning({
        mindId: "mind-ask",
        requestId: "req-price-ask",
        action: "whole-mind",
        running: true,
      });
      // Window A stays free to show its own price question instead of running.
      expect(useChecks.getState().running["mind-ask"]).toBeUndefined();

      // Window B stops the held Check -> Window A loses hold ownership and receives ended notification.
      expect(isCheckHoldOwned("req-price-ask")).toBe(true);
      heardCheckRunning({
        mindId: "mind-ask",
        requestId: "req-price-ask",
        action: "whole-mind",
        running: false,
      });
      expect(isCheckHoldOwned("req-price-ask")).toBe(false);
      expect(ended).toEqual([{ mindId: "mind-ask", requestId: "req-price-ask" }]);
      expect(useChecks.getState().running["mind-ask"]).toBeUndefined();

      // Normal local release does not trigger remote-ended notification.
      claimCheckHold("req-local-release");
      releaseCheckHold("req-local-release");
      heardCheckRunning({
        mindId: "mind-ask",
        requestId: "req-local-release",
        action: "whole-mind",
        running: false,
      });
      expect(ended).toHaveLength(1);
    } finally {
      unsubscribe();
    }
  });

  // protects=an own-AI background check started in Window 1 shows in Window 2 with Stop and Stop from either ends it cleanly (#3937); fails_when=Window 2 misses agents.ownCheckStarted or doesn't clear on agents.ownCheck stopped
  it("syncs own-AI background checks across windows via events and hydration", async () => {
    installAskedAgent();
    const stopEarly = installEarlyChecks();
    try {
      emit("agents.ownCheckStarted", {
        mindId: "mind-1",
        pairing: PAIRING,
        at: "2026-11-29T10:00:00.000Z",
      });
      expect(useAgentAsked.getState().byKey["mind:mind-1"]).toMatchObject({
        agent: PAIRING,
        state: "working",
        background: true,
      });

      await stopItemCheck({ kind: "note", mindId: "mind-1" });
      expect(coreStop).toHaveBeenCalledTimes(1);
      expect(coreStop).toHaveBeenCalledWith({ kind: "note", mindId: "mind-1" });

      emit("agents.ownCheck", {
        mindId: "mind-1",
        pairingId: PAIRING.id,
        outcome: "stopped",
        problem: null,
      });
      expect(useAgentAsked.getState().byKey["mind:mind-1"]).toBeUndefined();

      // Hydration for a window opened mid-check seeds progress and live checking marks immediately (#4036).
      const earlyPayload = {
        mindId: "mind-2",
        requestId: "pressed-1:",
        sentences: [
          {
            from: { blockId: "b-1", offset: 0 },
            to: { blockId: "b-1", offset: 24 },
            text: "First held sentence text.",
            occurrence: 0,
          },
        ],
      };
      hydrateOwnAiChecks([
        {
          mindId: "mind-2",
          pairing: PAIRING,
          at: "2026-11-29T10:01:00.000Z",
          progress: { done: 3, total: 12 },
          early: earlyPayload,
        },
      ]);
      expect(useAgentAsked.getState().byKey["mind:mind-2"]?.state).toBe("working");
      expect(useAgentAsked.getState().byKey["mind:mind-2"]?.progress).toEqual({
        done: 3,
        total: 12,
      });
      expect(useEarlyChecks.getState().byMind["mind-2"]).toEqual(earlyPayload);

      // Hydration never clobbers a newer live mindCheck.early event already received by the window.
      const newerEarly = {
        mindId: "mind-2",
        requestId: "pressed-1:",
        sentences: [
          {
            from: { blockId: "b-2", offset: 0 },
            to: { blockId: "b-2", offset: 25 },
            text: "Second held sentence text.",
            occurrence: 0,
          },
        ],
      };
      emit("mindCheck.early", newerEarly);
      hydrateOwnAiChecks([
        {
          mindId: "mind-2",
          pairing: PAIRING,
          at: "2026-11-29T10:01:00.000Z",
          progress: { done: 3, total: 12 },
          early: earlyPayload,
        },
      ]);
      expect(useEarlyChecks.getState().byMind["mind-2"]).toEqual(newerEarly);

      // Direct helper call also populates working state.
      heardOwnCheckStarted({
        mindId: "mind-3",
        pairing: PAIRING,
        at: "2026-11-29T10:02:00.000Z",
      });
      expect(useAgentAsked.getState().byKey["mind:mind-3"]?.background).toBe(true);
    } finally {
      stopEarly();
    }
  });

  // protects=#4036: a Check that ends after listRunningChecks() is computed and before the renderer applies it never leaves orphaned checking marks or working state; fails_when=late hydration resurrects marks or progress for an ended run
  it("never seeds checking marks or working state when a Check ends before hydration applies (#4036)", () => {
    installAskedAgent();
    const stopEarly = installEarlyChecks();
    try {
      // 1. Watermark captured when listRunningChecks() starts; Check ends before hydration runs.
      const since = ownAiHydrationWatermark();
      const staleRun = {
        mindId: "mind-race-end",
        pairing: PAIRING,
        at: "2026-11-29T10:05:00.000Z",
        progress: { done: 3, total: 12 },
        early: {
          mindId: "mind-race-end",
          requestId: "pressed-race-1:",
          sentences: [
            {
              from: { blockId: "b-race", offset: 0 },
              to: { blockId: "b-race", offset: 20 },
              text: "Stale held sentence.",
              occurrence: 0,
            },
          ],
        },
      };
      emit("mindCheck.early", {
        mindId: "mind-race-end",
        requestId: "pressed-race-1:",
        sentences: [],
      });
      emit("agents.ownCheck", {
        mindId: "mind-race-end",
        pairingId: PAIRING.id,
        outcome: "landed",
        problem: null,
      });

      hydrateOwnAiChecks([staleRun], since);
      expect(useEarlyChecks.getState().byMind["mind-race-end"]).toBeUndefined();
      expect(useAgentAsked.getState().byKey["mind:mind-race-end"]).toBeUndefined();

      // 2. Even without a watermark, a requestId that already cleared via live mindCheck.early is never resurrected.
      emit("mindCheck.early", {
        mindId: "mind-race-clear",
        requestId: "pressed-race-2:",
        sentences: [],
      });
      hydrateOwnAiChecks([
        {
          mindId: "mind-race-clear",
          pairing: PAIRING,
          at: "2026-11-29T10:06:00.000Z",
          progress: { done: 1, total: 6 },
          early: {
            mindId: "mind-race-clear",
            requestId: "pressed-race-2:",
            sentences: [
              {
                from: { blockId: "b-race-2", offset: 0 },
                to: { blockId: "b-race-2", offset: 18 },
                text: "Cleared sentence.",
                occurrence: 0,
              },
            ],
          },
        },
      ]);
      expect(useEarlyChecks.getState().byMind["mind-race-clear"]).toBeUndefined();

      // 3. Stale hydration from Check #1 arriving after Check #1 ended and Check #2 started leaves Check #2 intact.
      const since2 = ownAiHydrationWatermark();
      emit("mindCheck.early", {
        mindId: "mind-race-next",
        requestId: "pressed-old:",
        sentences: [],
      });
      emit("agents.ownCheck", {
        mindId: "mind-race-next",
        pairingId: PAIRING.id,
        outcome: "stopped",
        problem: null,
      });
      emit("agents.ownCheckStarted", {
        mindId: "mind-race-next",
        pairing: PAIRING,
        at: "2026-11-29T10:07:00.000Z",
        progress: { done: 0, total: 20 },
      });
      const nextEarly = {
        mindId: "mind-race-next",
        requestId: "pressed-new:",
        sentences: [
          {
            from: { blockId: "b-new", offset: 0 },
            to: { blockId: "b-new", offset: 16 },
            text: "New run sentence.",
            occurrence: 0,
          },
        ],
      };
      emit("mindCheck.early", nextEarly);

      hydrateOwnAiChecks(
        [
          {
            mindId: "mind-race-next",
            pairing: PAIRING,
            at: "2026-11-29T10:06:30.000Z",
            progress: { done: 5, total: 10 },
            early: {
              mindId: "mind-race-next",
              requestId: "pressed-old:",
              sentences: [
                {
                  from: { blockId: "b-old", offset: 0 },
                  to: { blockId: "b-old", offset: 16 },
                  text: "Old run sentence.",
                  occurrence: 0,
                },
              ],
            },
          },
        ],
        since2,
      );
      expect(useAgentAsked.getState().byKey["mind:mind-race-next"]?.progress).toEqual({
        done: 0,
        total: 20,
      });
      expect(useEarlyChecks.getState().byMind["mind-race-next"]).toEqual(nextEarly);
    } finally {
      stopEarly();
    }
  });

  // protects=#4036: installWrittenChecks() captures the hydration watermark before listRunningChecks() resolves, so a Check ending while IPC is in flight leaves neither marks nor working state; fails_when=installWrittenChecks applies stale listRunningChecks output after agents.ownCheck
  it("keeps installWrittenChecks from seeding marks or progress when the Check ends while listRunningChecks is in flight (#4036)", async () => {
    let resolveRunning: (value: { builtIn: never[]; ownAi: OwnAiCheckStarted[] }) => void = () =>
      undefined;
    listRunningChecks.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRunning = resolve;
        }),
    );

    installWrittenChecks();

    // Check ends in main while listRunningChecks IPC is still in flight.
    emit("mindCheck.early", {
      mindId: "mind-ipc-race",
      requestId: "pressed-ipc-1:",
      sentences: [],
    });
    emit("agents.ownCheck", {
      mindId: "mind-ipc-race",
      pairingId: PAIRING.id,
      outcome: "landed",
      problem: null,
    });

    resolveRunning({
      builtIn: [],
      ownAi: [
        {
          mindId: "mind-ipc-race",
          pairing: PAIRING,
          at: "2026-11-29T10:08:00.000Z",
          progress: { done: 4, total: 10 },
          early: {
            mindId: "mind-ipc-race",
            requestId: "pressed-ipc-1:",
            sentences: [
              {
                from: { blockId: "b-ipc", offset: 0 },
                to: { blockId: "b-ipc", offset: 14 },
                text: "IPC race line.",
                occurrence: 0,
              },
            ],
          },
        },
      ],
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(useEarlyChecks.getState().byMind["mind-ipc-race"]).toBeUndefined();
    expect(useAgentAsked.getState().byKey["mind:mind-ipc-race"]).toBeUndefined();
  });
});

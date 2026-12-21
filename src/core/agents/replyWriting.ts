import type { OwnAiEnd } from "../adapters";
import type { NoteTurnEvent } from "../api";
import type { OwnAiProgress } from "./ownAiProgress";
import {
  awaitLandingsBeforeToolCall,
  type ClearLandingsMode,
  drainPendingLandings,
  LANDING_DRAIN_MS,
  type PendingTurnEnd,
  reconcileAndClearLandings,
} from "./replyWritingDrain";
import type { NoteWritePlace } from "./replyWritingMarker";
import { finalizeWritingTurn } from "./replyWritingReply";
import {
  finishWritingEntry,
  finishWritingOnTurnEnd,
  processMarkerEvents,
  type ReplyWritingControllerDeps,
  type ReplyWritingRuntime,
  sealProsePart,
} from "./replyWritingStream";
import { createActiveReplyWriting, nextStreamDelta } from "./replyWritingText";
import {
  type ActiveReplyWriting,
  emptyReplyWritingState,
  type InFlightLanding,
  isCleanWritingFinish,
  type ReplySegment,
  type ReplyWritingHears,
  type ReplyWritingLandResult,
  type ReplyWritingTurn,
  recordStoppedWriting,
  type TurnReplyWritingState,
} from "./replyWritingTypes";

export {
  LANDING_DRAIN_MS,
  type PendingTurnEnd,
  RECONCILE_SETTLE_MS,
  trackPendingTurnEnd,
} from "./replyWritingDrain";
export { endedTurnOutcome } from "./replyWritingReply";
export { hasNonWhitespace } from "./replyWritingText";
export {
  isNewerVersionWriteCall,
  type ReplyWritingHears,
  type ReplyWritingLandControl,
  type ReplyWritingLandResult,
  type ReplyWritingTurn,
} from "./replyWritingTypes";

export type ReplyWritingSaidResult =
  | { readonly kind: "passthrough" }
  | { readonly kind: "consumed" }
  | { readonly kind: "prose"; readonly text: string };

/**
 * Streams reply text opened by a `<<note ¶0+>>` or `<<note ¶end+>>` line into `StreamedDrafts`
 * chunk by chunk and lands it through `propose_changes` on `<</note>>`, before a later Tool call,
 * when a later message is taken, or when the request ends (#4392). Inactive when `enabled` is false.
 */
export function createReplyWritingController<TTurn extends ReplyWritingTurn>(
  deps: ReplyWritingControllerDeps<TTurn>,
) {
  const byTurn = new WeakMap<TTurn, TurnReplyWritingState>();
  const allInFlight = new Set<InFlightLanding<TTurn>>();
  const reconciling = new Set<InFlightLanding<TTurn>>();
  let active: ActiveReplyWriting<TTurn> | null = null;
  let landingFor: TTurn | null = null;

  const stateOf = (of: TTurn): TurnReplyWritingState => {
    let state = byTurn.get(of);
    if (!state) {
      state = emptyReplyWritingState();
      byTurn.set(of, state);
    }
    return state;
  };

  const invokeLand = (
    entry: ActiveReplyWriting<TTurn>,
    fullText: string,
    record: InFlightLanding<TTurn>,
  ): Promise<ReplyWritingLandResult | null> => {
    const prevLandingFor = landingFor;
    landingFor = entry.of;
    try {
      return entry.land(fullText, {
        signal: record.cancel.signal,
        markHandover: (onReconcileTimeout) => {
          record.handedToEditor = true;
          record.onReconcileTimeout = onReconcileTimeout;
        },
      });
    } finally {
      landingFor = prevLandingFor;
    }
  };

  const clearActive = (keepIfStopped: boolean): void => {
    if (!active) return;
    const entry = active;
    active = null;
    stateOf(entry.of).parser.endWriting(true);
    recordStoppedWriting(
      entry,
      deps.cleanText,
      keepIfStopped && deps.isStopped() && !deps.isLost?.(),
    );
    deps.drafts.clearForCall(deps.conversationId, entry.mindId, entry.callId);
  };

  const openMarkerWriting = (
    of: TTurn,
    state: TurnReplyWritingState,
    place: NoteWritePlace,
    rawLine: string,
  ): void => {
    state.used = true;
    state.endedInWriting = false;
    state.currentProseSegment = null;
    state.trimNextProseLead = false;
    const segment: ReplySegment = { kind: "writing", text: "" };
    state.segments.push(segment);
    const callId = deps.newCallId();
    const frontSnapshot = deps.snapshotFront?.();
    active = createActiveReplyWriting(
      of,
      state,
      {
        callId,
        mindId: deps.mindId,
        paragraph: place,
        rawOpenLine: rawLine,
        land: (text, control) =>
          deps.land(
            deps.mindId,
            place,
            text,
            callId,
            control ? { ...control, ...(frontSnapshot && { front: frontSnapshot }) } : undefined,
          ),
      },
      segment,
    );
  };

  const rt: ReplyWritingRuntime<TTurn> = {
    deps,
    allInFlight,
    stateOf,
    getState: (of) => byTurn.get(of),
    getActive: () => active,
    setActive: (next) => {
      active = next;
    },
    openMarkerWriting,
    clearActive,
    invokeLand,
  };

  const clearMode = (): ClearLandingsMode =>
    deps.isLost?.() ? "discard" : deps.isStopped() ? "stopped" : "timeout";

  const reconcileAndClear = (resolveMode: () => ClearLandingsMode): Promise<boolean> =>
    reconcileAndClearLandings(
      allInFlight,
      reconciling,
      stateOf,
      (mindId, callId) => deps.drafts.clearForCall(deps.conversationId, mindId, callId),
      resolveMode,
      () => deps.t("agents.propose.replyFallbackOther"),
    );

  const handleDrainTimeout = async (): Promise<boolean> => {
    const allLanded = await reconcileAndClear(clearMode);
    if (!allLanded) {
      if (clearMode() === "timeout") deps.onDrainTimeout?.();
      clearActive(true);
    }
    return allLanded;
  };

  const startActiveFor = (of: TTurn): void => {
    if (!active || active.of !== of) return;
    const state = stateOf(of);
    processMarkerEvents(rt, of, state, state.parser.endWriting(false));
    if (!active || active.of !== of) return;
    const entry = active;
    active = null;
    void finishWritingEntry(rt, entry);
  };

  const onStepInterrupt = (of: TTurn, stepId: string | undefined, seenSet: Set<string>): void => {
    const state = stateOf(of);
    const alreadySeen = Boolean(stepId && seenSet.has(stepId));
    if (stepId) seenSet.add(stepId);
    if (active && active.of === of) {
      if (stepId && (active.seenToolIdsAtStart.has(stepId) || active.seenOwnIdsAtStart.has(stepId)))
        return;
      startActiveFor(of);
      sealProsePart(rt, of, state);
    } else if (!alreadySeen) {
      sealProsePart(rt, of, state);
    }
  };

  return {
    hearsFor(getTurn: () => TTurn): ReplyWritingHears {
      if (!deps.enabled) return {};
      return {
        beforeToolCall: (tool) =>
          awaitLandingsBeforeToolCall({
            allInFlight,
            isStopped: deps.isStopped,
            unshared: deps.unshared,
            ...(deps.isLost && { isLost: deps.isLost }),
            signal: deps.signal,
            startActive: () => startActiveFor(getTurn()),
            discardAll: () => clearActive(true),
            reconcileAndClear,
            t: deps.t,
            ...(tool !== undefined && { tool }),
          }),
        takeReplyWritingFailure: () => {
          const state = byTurn.get(getTurn());
          const msg = state?.pendingAiFailure ?? null;
          if (state) state.pendingAiFailure = null;
          return msg;
        },
      };
    },

    onSaid(of: TTurn, text: string, delta?: string, partId?: string): ReplyWritingSaidResult {
      if (!deps.enabled) return { kind: "passthrough" };
      const state = stateOf(of);
      const next = nextStreamDelta(state, text, delta, partId);
      if (next === null) return { kind: "consumed" };
      let lastProse: string | null = null;
      let startNewWritePart = false;
      if (next.isNewPart) {
        const boundaryProse = processMarkerEvents(rt, of, state, state.parser.onPartBoundary());
        if (boundaryProse !== null) lastProse = boundaryProse;
        if (active && active.of === of) startNewWritePart = true;
        else state.currentProseSegment = null;
      }
      const pushedProse = processMarkerEvents(rt, of, state, state.parser.push(next.delta), {
        ...(partId !== undefined && { partId }),
        startNewWritePart,
      });
      if (pushedProse !== null) lastProse = pushedProse;
      if (lastProse !== null) {
        return { kind: "prose", text: lastProse };
      }
      return { kind: "consumed" };
    },

    onToolProgress(of: TTurn, step: Extract<OwnAiProgress, { kind: "tool" }>): void {
      if (!deps.enabled || step.done) return;
      onStepInterrupt(of, step.id, stateOf(of).seenToolIds);
    },

    onOwnProgress(of: TTurn, step: Extract<OwnAiProgress, { kind: "own" }>): void {
      if (!deps.enabled) return;
      const startsNew = step.preview ? step.state !== "dropped" : step.state === "going";
      if (startsNew) onStepInterrupt(of, step.id, stateOf(of).seenOwnIds);
    },

    needsFinishOnReply(of: TTurn, end: OwnAiEnd, abortedOrLost: boolean): boolean {
      if (!deps.enabled || !isCleanWritingFinish(end, abortedOrLost)) return false;
      return byTurn.get(of)?.parser.hasBufferedLine === true || end.reply.includes("<<note");
    },

    finishOnTurnEnd(of: TTurn, end: OwnAiEnd, abortedOrLost: boolean): Promise<void> {
      return deps.enabled ? finishWritingOnTurnEnd(rt, of, end, abortedOrLost) : Promise.resolve();
    },

    drainPending(
      pendingEnds: ReadonlySet<PendingTurnEnd>,
      signal?: AbortSignal,
      limitMs = LANDING_DRAIN_MS,
    ): Promise<boolean> {
      return drainPendingLandings(allInFlight, pendingEnds, handleDrainTimeout, signal, limitMs);
    },

    async cancelInFlight(pendingEnds?: ReadonlySet<PendingTurnEnd>): Promise<void> {
      clearActive(true);
      await reconcileAndClear(clearMode);
      if (pendingEnds) {
        for (const each of [...pendingEnds]) each.forceFinish();
      }
    },

    activeLandingTurn: (): TTurn | null => landingFor,
    discardAll: (): void => clearActive(false),
    isActive: (of: TTurn): boolean => active !== null && active.of === of,
    isDrawing: (of: TTurn): boolean => active !== null && active.of === of && active.started,
    hasActiveOrPending: (of: TTurn): boolean =>
      (active !== null && active.of === of) || (byTurn.get(of)?.inFlight.size ?? 0) > 0,
    finalizeTurn: (
      of: TTurn,
      end: OwnAiEnd,
      computeOutcome: (
        effective: OwnAiEnd,
        used: boolean,
        cleanlyLanded: boolean,
      ) => Pick<NoteTurnEvent, "state" | "problem" | "limit">,
      defaultReply?: (outcome: Pick<NoteTurnEvent, "state" | "problem" | "limit">) => string,
    ) =>
      finalizeWritingTurn(
        deps.enabled,
        byTurn.get(of),
        of,
        end,
        deps.hasLanded(of),
        computeOutcome,
        defaultReply,
      ),
  };
}

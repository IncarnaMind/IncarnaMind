import type { MessageKey, MessageParams } from "../../shared/i18n";
import type { OwnAiEnd } from "../adapters";
import type { NoteTurnEvent } from "../api";
import type { OwnAiProgress } from "./ownAiProgress";
import {
  awaitLandingsBeforeToolCall,
  createInFlightLanding,
  drainPendingLandings,
  keepTimedOutLandings,
  LANDING_DRAIN_MS,
  type PendingTurnEnd,
} from "./replyWritingDrain";
import { finalizeWritingTurn, recordLandedVersion } from "./replyWritingReply";
import {
  appendProseSegment,
  createActiveReplyWriting,
  finalWritingTail,
  nextWritingDelta,
} from "./replyWritingText";
import {
  type ActiveReplyWriting,
  emptyReplyWritingState,
  type InFlightLanding,
  isCleanWritingFinish,
  type ReplySegment,
  type ReplyWritingHears,
  type ReplyWritingStart,
  type ReplyWritingTurn,
  recordLandingFailure,
  type TurnReplyWritingState,
} from "./replyWritingTypes";
import type { DraftTargetResolver, StreamedDrafts } from "./streamedDrafts";

export { LANDING_DRAIN_MS, type PendingTurnEnd, trackPendingTurnEnd } from "./replyWritingDrain";
export { hasNonWhitespace } from "./replyWritingText";
export {
  isNewerVersionWriteCall,
  type ReplyWritingHears,
  type ReplyWritingLandResult,
  type ReplyWritingStart,
  type ReplyWritingTurn,
} from "./replyWritingTypes";

/**
 * Feeds reply text after a successful `start_writing` call into `StreamedDrafts` chunk by chunk
 * and lands it through `propose_changes` when the next Tool call starts, a later message is taken,
 * or the request ends (#4392). Inactive (no-op) whenever `enabled` is false.
 */
export function createReplyWritingController<TTurn extends ReplyWritingTurn>(deps: {
  enabled: boolean;
  conversationId: string;
  drafts: StreamedDrafts;
  resolveTarget(mindId: string, version?: string): DraftTargetResolver | null;
  isStopped(): boolean;
  /** Whether the run stopped because its Note is no longer shared, not by the User's Stop. */
  unshared(): boolean;
  signal?: AbortSignal;
  hasLanded(of: TTurn): boolean;
  keepsDoing(of: TTurn): boolean;
  hasActiveOwn(of: TTurn): boolean;
  tellWorking(waitMs?: number): void;
  t(key: MessageKey, params?: MessageParams): string;
  onLandError(error: unknown): void;
  onDrainTimeout?(): void;
}) {
  const byTurn = new WeakMap<TTurn, TurnReplyWritingState>();
  const allInFlight = new Set<InFlightLanding<TTurn>>();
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

  const applyDelta = (entry: ActiveReplyWriting<TTurn>, delta: string): void => {
    if (delta === "") return;
    entry.chunks.push(delta);
    if (deps.isStopped()) return;
    const first = !entry.started;
    entry.started = true;
    const shown = deps.drafts.applyDelta({
      conversationId: deps.conversationId,
      callId: entry.callId,
      mindId: entry.mindId,
      ...(entry.version !== "" ? { version: entry.version } : {}),
      changes: first
        ? [{ index: 0, paragraph: entry.paragraph, textDelta: delta }]
        : [{ index: 0, textDelta: delta }],
      resolveTarget: (targetMindId, version) => deps.resolveTarget(targetMindId, version),
    });
    const of = entry.of;
    if (
      shown &&
      !deps.keepsDoing(of) &&
      of.activeCalls.length === 0 &&
      !deps.hasActiveOwn(of) &&
      (!entry.toldWriting || of.doing?.kind !== "writing" || of.doing.tool !== "propose_changes")
    ) {
      entry.toldWriting = true;
      of.doing = { kind: "writing", tool: "propose_changes", text: "" };
      deps.tellWorking(0);
    }
  };

  const finishEntry = (entry: ActiveReplyWriting<TTurn>, endedTurn = false): Promise<void> => {
    const state = stateOf(entry.of);
    const fullText = entry.chunks.join("");
    const trimmed = fullText.trim();
    entry.segment.text = trimmed;
    state.suppressEndReply = true;
    if (trimmed === "" || deps.isStopped()) {
      deps.drafts.clearForCall(deps.conversationId, entry.mindId, entry.callId);
      return Promise.resolve();
    }
    const record = createInFlightLanding(entry, trimmed, endedTurn);
    const prevLandingFor = landingFor;
    landingFor = entry.of;
    let landingPromise: ReturnType<ReplyWritingStart["land"]>;
    try {
      landingPromise = entry.land(fullText, () => record.timedOut);
    } finally {
      landingFor = prevLandingFor;
    }
    const landing = landingPromise
      .then((landed) => {
        if (!record.timedOut && landed) recordLandedVersion(state, entry, landed);
      })
      .catch((error: unknown) => {
        if (record.timedOut) return;
        deps.drafts.clearForCall(deps.conversationId, entry.mindId, entry.callId);
        recordLandingFailure({
          state,
          segment: entry.segment,
          trimmed,
          endedTurn,
          stopped: deps.isStopped(),
          error,
          t: deps.t,
          onLandError: deps.onLandError,
        });
      })
      .finally(() => {
        state.inFlight.delete(landing);
        allInFlight.delete(record);
        record.wakeWaiters();
      });
    record.promise = landing;
    state.inFlight.add(landing);
    allInFlight.add(record);
    return landing;
  };

  const discardAll = (): void => {
    if (!active) return;
    const entry = active;
    active = null;
    deps.drafts.clearForCall(deps.conversationId, entry.mindId, entry.callId);
  };

  const clearLandingsAs = (stopped: boolean): void => {
    keepTimedOutLandings(
      allInFlight,
      stateOf,
      (mindId, callId) => deps.drafts.clearForCall(deps.conversationId, mindId, callId),
      stopped,
      deps.t("agents.propose.replyFallbackOther"),
    );
  };

  const handleDrainTimeout = (): void => {
    deps.onDrainTimeout?.();
    clearLandingsAs(deps.isStopped());
    discardAll();
  };

  const drainPending = (
    pendingEnds: ReadonlySet<PendingTurnEnd>,
    signal?: AbortSignal,
    limitMs = LANDING_DRAIN_MS,
  ): Promise<boolean> =>
    drainPendingLandings(allInFlight, pendingEnds, handleDrainTimeout, signal, limitMs);

  const startActiveFor = (of: TTurn): void => {
    if (!active || active.of !== of) return;
    const entry = active;
    active = null;
    void finishEntry(entry);
  };

  const finishActiveFor = (of: TTurn, tool?: string): Promise<void> =>
    awaitLandingsBeforeToolCall({
      allInFlight,
      isStopped: deps.isStopped,
      unshared: deps.unshared,
      signal: deps.signal,
      startActive: () => startActiveFor(of),
      discardAll,
      clearAs: clearLandingsAs,
      t: deps.t,
      ...(tool !== undefined && { tool }),
    });

  const begin = (of: TTurn, start: ReplyWritingStart): void => {
    if (!deps.enabled) return;
    const state = stateOf(of);
    state.used = true;
    state.endedInWriting = false;
    const segment: ReplySegment = { kind: "writing", text: "" };
    state.segments.push(segment);
    active = createActiveReplyWriting(of, state, start, segment);
  };

  return {
    hearsFor(getTurn: () => TTurn): ReplyWritingHears {
      if (!deps.enabled) return {};
      return {
        beforeToolCall: (tool) => finishActiveFor(getTurn(), tool),
        beginReplyWriting: (start) => begin(getTurn(), start),
        replyWritingLanded: (mindId) => byTurn.get(getTurn())?.landedByMind.get(mindId),
        takeReplyWritingFailure: () => {
          const state = byTurn.get(getTurn());
          const msg = state?.pendingAiFailure ?? null;
          if (state) state.pendingAiFailure = null;
          return msg;
        },
      };
    },

    onSaid(of: TTurn, text: string, delta?: string, partId?: string): boolean {
      if (!deps.enabled) return false;
      const entry = active;
      if (!entry || entry.of !== of) {
        appendProseSegment(stateOf(of), text);
        return false;
      }
      entry.receivedSaid = true;
      const next = nextWritingDelta(entry, text, delta, partId);
      if (next !== null) applyDelta(entry, next);
      return true;
    },

    onToolProgress(of: TTurn, step: Extract<OwnAiProgress, { kind: "tool" }>): void {
      if (!deps.enabled || step.done) return;
      const state = stateOf(of);
      if (step.id) state.seenToolIds.add(step.id);
      if (!active || active.of !== of) return;
      if (step.id && active.seenToolIdsAtStart.has(step.id)) return;
      if (!step.id && step.name === "start_writing" && !active.receivedSaid) return;
      startActiveFor(of);
    },

    onOwnProgress(of: TTurn, step: Extract<OwnAiProgress, { kind: "own" }>): void {
      if (!deps.enabled) return;
      const state = stateOf(of);
      const startsNew = step.preview ? step.state !== "dropped" : step.state === "going";
      if (!startsNew) return;
      if (step.id) state.seenOwnIds.add(step.id);
      if (!active || active.of !== of) return;
      if (step.id && active.seenOwnIdsAtStart.has(step.id)) return;
      startActiveFor(of);
    },

    async finishOnTurnEnd(of: TTurn, end: OwnAiEnd, abortedOrLost: boolean): Promise<void> {
      if (!deps.enabled) return;
      const state = byTurn.get(of);
      if (!isCleanWritingFinish(end, abortedOrLost)) {
        if (active && active.of === of) {
          const entry = active;
          active = null;
          entry.segment.text = entry.chunks.join("").trim();
          const turnState = stateOf(of);
          turnState.endedInWriting = true;
          turnState.abortedInWriting = true;
          deps.drafts.clearForCall(deps.conversationId, entry.mindId, entry.callId);
        } else if (abortedOrLost && state?.used) {
          state.abortedInWriting = true;
        }
        if (state && state.inFlight.size > 0) await Promise.all(state.inFlight);
        return;
      }
      if (active && active.of === of) {
        const entry = active;
        active = null;
        stateOf(of).endedInWriting = true;
        const tail = finalWritingTail(entry, end.reply);
        if (tail !== null) applyDelta(entry, tail);
        await finishEntry(entry, true);
      }
      if (state && state.inFlight.size > 0) await Promise.all(state.inFlight);
    },

    drainPending,
    activeLandingTurn: (): TTurn | null => landingFor,
    discardAll,
    isActive: (of: TTurn): boolean => active !== null && active.of === of,
    hasActiveOrPending: (of: TTurn): boolean =>
      (active !== null && active.of === of) || (byTurn.get(of)?.inFlight.size ?? 0) > 0,
    finalizeTurn: (
      of: TTurn,
      end: OwnAiEnd,
      computeOutcome: (
        effective: OwnAiEnd,
        used: boolean,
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

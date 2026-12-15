import type { MessageKey, MessageParams } from "../../shared/i18n";
import type { OwnAiEnd } from "../adapters";
import type { NoteTurnEvent } from "../api";
import type { OwnAiProgress } from "./ownAiProgress";
import {
  type ActiveReplyWriting,
  emptyReplyWritingState,
  type ReplySegment,
  type ReplyWritingHears,
  type ReplyWritingStart,
  type ReplyWritingTurn,
  replyFallbackNotice,
  resolveTurnReplyAfterWriting,
  type TurnReplyWritingState,
} from "./replyWritingTypes";
import type { DraftTargetResolver, StreamedDrafts } from "./streamedDrafts";

export type {
  ReplyWritingHears,
  ReplyWritingLandResult,
  ReplyWritingStart,
  ReplyWritingTurn,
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
  keepsDoing(of: TTurn): boolean;
  hasActiveOwn(of: TTurn): boolean;
  tellWorking(waitMs?: number): void;
  t(key: MessageKey, params?: MessageParams): string;
  onLandError(error: unknown): void;
}) {
  const byTurn = new WeakMap<TTurn, TurnReplyWritingState>();
  const allInFlight = new Set<Promise<void>>();
  let active: ActiveReplyWriting<TTurn> | null = null;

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

  const finishEntry = (entry: ActiveReplyWriting<TTurn>): Promise<void> => {
    const state = stateOf(entry.of);
    const fullText = entry.chunks.join("");
    const trimmed = fullText.trim();
    entry.segment.text = trimmed;
    state.suppressEndReply = true;
    if (trimmed === "" || deps.isStopped()) {
      deps.drafts.clearForCall(deps.conversationId, entry.mindId, entry.callId);
      return Promise.resolve();
    }
    const landing = entry
      .land(fullText)
      .then((landed) => {
        if (!landed) return;
        const prev = state.landedByMind.get(entry.mindId);
        const accepted = new Set(prev?.acceptedFromVersions ?? []);
        accepted.add(entry.inputVersion);
        accepted.add(entry.version);
        accepted.add(landed.version);
        state.landedByMind.set(entry.mindId, {
          acceptedFromVersions: accepted,
          landedVersion: landed.version,
          landedSettled: landed.settled,
        });
      })
      .catch((error: unknown) => {
        deps.drafts.clearForCall(deps.conversationId, entry.mindId, entry.callId);
        const notice = !deps.isStopped() ? replyFallbackNotice(error, deps.t) : null;
        if (notice !== null) {
          state.fallbackReplies.push(`${notice}\n\n${trimmed}`);
          return;
        }
        state.landingFailed = true;
        deps.onLandError(error);
      })
      .finally(() => {
        state.inFlight.delete(landing);
        allInFlight.delete(landing);
      });
    state.inFlight.add(landing);
    allInFlight.add(landing);
    return landing;
  };

  const waitAllPending = (): Promise<void> =>
    allInFlight.size === 0 ? Promise.resolve() : Promise.all(allInFlight).then(() => undefined);

  const finishActiveFor = (of: TTurn): Promise<void> => {
    const tasks: Promise<void>[] = [];
    if (active && active.of === of) {
      const entry = active;
      active = null;
      tasks.push(finishEntry(entry));
    }
    if (allInFlight.size > 0) tasks.push(...allInFlight);
    return tasks.length === 0 ? Promise.resolve() : Promise.all(tasks).then(() => undefined);
  };

  const begin = (of: TTurn, start: ReplyWritingStart): void => {
    if (!deps.enabled) return;
    const state = stateOf(of);
    state.used = true;
    state.endedInWriting = false;
    const segment: ReplySegment = { kind: "writing", text: "" };
    state.segments.push(segment);
    active = {
      of,
      callId: start.callId,
      mindId: start.mindId,
      paragraph: start.paragraph,
      version: start.version,
      inputVersion: start.inputVersion,
      land: start.land,
      replyBeforeStart: of.written,
      seenToolIdsAtStart: new Set(state.seenToolIds),
      seenOwnIdsAtStart: new Set(state.seenOwnIds),
      segment,
      segmentText: "",
      chunks: [],
      receivedSaid: false,
      started: false,
      toldWriting: false,
    };
  };

  const resolveReply = (
    of: TTurn,
    end: OwnAiEnd,
    outcomeState: NoteTurnEvent["state"],
    problem?: string | null,
  ): string =>
    resolveTurnReplyAfterWriting(deps.enabled, byTurn.get(of), of, end, outcomeState, problem);

  return {
    hearsFor(getTurn: () => TTurn): ReplyWritingHears {
      if (!deps.enabled) return {};
      return {
        beforeToolCall: () => finishActiveFor(getTurn()),
        beginReplyWriting: (start) => begin(getTurn(), start),
        replyWritingLanded: (mindId) => byTurn.get(getTurn())?.landedByMind.get(mindId),
      };
    },

    onSaid(of: TTurn, text: string): boolean {
      if (!deps.enabled) return false;
      const entry = active;
      if (!entry || entry.of !== of) {
        const state = stateOf(of);
        state.suppressEndReply = false;
        const last = state.segments.at(-1);
        if (last?.kind === "prose" && text.startsWith(last.text)) last.text = text;
        else state.segments.push({ kind: "prose", text });
        return false;
      }
      entry.receivedSaid = true;
      const prev = entry.segmentText;
      if (prev === "") {
        entry.segmentText = text;
        applyDelta(entry, text);
        return true;
      }
      if (text === prev) return true;
      if (text.length > prev.length && text.startsWith(prev)) {
        const delta = text.slice(prev.length);
        entry.segmentText = text;
        applyDelta(entry, delta);
        return true;
      }
      const joined = entry.chunks.at(-1) ?? "";
      const sep =
        joined === "" ? "" : joined.endsWith("\n\n") ? "" : joined.endsWith("\n") ? "\n" : "\n\n";
      entry.segmentText = text;
      applyDelta(entry, `${sep}${text}`);
      return true;
    },

    onToolProgress(of: TTurn, step: Extract<OwnAiProgress, { kind: "tool" }>): void {
      if (!deps.enabled || step.done) return;
      const state = stateOf(of);
      if (step.id) state.seenToolIds.add(step.id);
      if (!active || active.of !== of) return;
      if (step.id && active.seenToolIdsAtStart.has(step.id)) return;
      if (!step.id && step.name === "start_writing" && !active.receivedSaid) return;
      void finishActiveFor(of);
    },

    onOwnProgress(of: TTurn, step: Extract<OwnAiProgress, { kind: "own" }>): void {
      if (!deps.enabled) return;
      const state = stateOf(of);
      const startsNew = step.preview ? step.state !== "dropped" : step.state === "going";
      if (!startsNew) return;
      if (step.id) state.seenOwnIds.add(step.id);
      if (!active || active.of !== of) return;
      if (step.id && active.seenOwnIdsAtStart.has(step.id)) return;
      void finishActiveFor(of);
    },

    async finishOnTurnEnd(of: TTurn, end: OwnAiEnd, abortedOrLost: boolean): Promise<void> {
      if (!deps.enabled) return;
      const state = byTurn.get(of);
      const cleanFinish =
        !abortedOrLost &&
        end.kind === "finished" &&
        end.endedBy === undefined &&
        end.stoppedAnswering !== true &&
        end.backgroundStopped !== true;
      if (!cleanFinish) {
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
        const turnState = stateOf(of);
        turnState.endedInWriting = true;
        const finalText = end.reply;
        if (entry.receivedSaid) {
          if (
            finalText.length > entry.segmentText.length &&
            finalText.startsWith(entry.segmentText)
          ) {
            const tail = finalText.slice(entry.segmentText.length);
            entry.segmentText = finalText;
            applyDelta(entry, tail);
          }
        } else if (finalText.trim() !== "" && finalText.trim() !== entry.replyBeforeStart.trim()) {
          entry.segmentText = finalText;
          applyDelta(entry, finalText);
        }
        await finishEntry(entry);
      }
      if (state && state.inFlight.size > 0) await Promise.all(state.inFlight);
    },

    waitAllPending,

    discardAll(): void {
      if (!active) return;
      const entry = active;
      active = null;
      deps.drafts.clearForCall(deps.conversationId, entry.mindId, entry.callId);
    },

    usedBy(of: TTurn): boolean {
      return deps.enabled && byTurn.get(of)?.used === true;
    },

    isActive(of: TTurn): boolean {
      return active !== null && active.of === of;
    },

    hasActiveOrPending(of: TTurn): boolean {
      return (active !== null && active.of === of) || (byTurn.get(of)?.inFlight.size ?? 0) > 0;
    },

    effectiveEnd(of: TTurn, end: OwnAiEnd): OwnAiEnd {
      if (!deps.enabled) return end;
      const state = byTurn.get(of);
      if (!state?.used || end.kind !== "finished") return end;
      const reply = resolveReply(of, end, "landed");
      if (state.landingFailed && reply === "" && !of.readOnly && !of.keptYours) {
        return { kind: "failed", reason: "other" };
      }
      return reply === end.reply ? end : { ...end, reply };
    },

    resolveReply,
  };
}

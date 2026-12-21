import type { MessageKey, MessageParams } from "../../shared/i18n";
import type { OwnAiEnd } from "../adapters";
import type { ConversationRun } from "./askedChecks";
import { attachInFlightLanding, createInFlightLanding } from "./replyWritingDrain";
import type { MarkerEvent, NoteWritePlace } from "./replyWritingMarker";
import {
  appendProseChunk,
  appendWritingRaw,
  applyReplyWritingDelta,
  keepTailInReply,
  partSeparatorFor,
  unstreamedReplyTail,
} from "./replyWritingText";
import {
  type ActiveReplyWriting,
  cleanWritingText,
  type InFlightLanding,
  isCleanWritingFinish,
  type ReplyWritingLandControl,
  type ReplyWritingLandResult,
  type ReplyWritingTurn,
  recordStoppedWriting,
  type TurnReplyWritingState,
} from "./replyWritingTypes";
import type { DraftTargetResolver, StreamedDrafts } from "./streamedDrafts";

export interface ReplyWritingStreamDeps<TTurn extends ReplyWritingTurn> {
  conversationId: string;
  drafts: StreamedDrafts;
  resolveTarget(
    mindId: string,
    version?: string,
    versionlessInsert?: boolean,
  ): DraftTargetResolver | null;
  cleanText?(raw: string, landed: boolean): string;
  showTextFor?(mindId: string): ((raw: string) => string) | undefined;
  isStopped(): boolean;
  isLost?(): boolean;
  keepsDoing(of: TTurn): boolean;
  hasActiveOwn(of: TTurn): boolean;
  tellWorking(waitMs?: number): void;
  t(key: MessageKey, params?: MessageParams): string;
  onLandError(error: unknown): void;
}

export interface ReplyWritingControllerDeps<TTurn extends ReplyWritingTurn>
  extends ReplyWritingStreamDeps<TTurn> {
  enabled: boolean;
  mindId: string;
  newCallId(): string;
  snapshotFront?(): ConversationRun["front"];
  land(
    mindId: string,
    paragraph: NoteWritePlace,
    text: string,
    callId: string,
    control?: ReplyWritingLandControl,
  ): Promise<ReplyWritingLandResult | null>;
  /** Whether the run stopped because its Note is no longer shared, not by the User's Stop. */
  unshared(): boolean;
  signal?: AbortSignal;
  hasLanded(of: TTurn): boolean;
  onDrainTimeout?(): void;
}

export interface ReplyWritingRuntime<TTurn extends ReplyWritingTurn> {
  deps: ReplyWritingStreamDeps<TTurn>;
  allInFlight: Set<InFlightLanding<TTurn>>;
  stateOf(of: TTurn): TurnReplyWritingState;
  getState(of: TTurn): TurnReplyWritingState | undefined;
  getActive(): ActiveReplyWriting<TTurn> | null;
  setActive(next: ActiveReplyWriting<TTurn> | null): void;
  openMarkerWriting(
    of: TTurn,
    state: TurnReplyWritingState,
    place: NoteWritePlace,
    rawLine: string,
  ): void;
  clearActive(keepIfStopped: boolean): void;
  invokeLand(
    entry: ActiveReplyWriting<TTurn>,
    fullText: string,
    record: InFlightLanding<TTurn>,
  ): Promise<ReplyWritingLandResult | null>;
}

export function finishWritingEntry<TTurn extends ReplyWritingTurn>(
  rt: ReplyWritingRuntime<TTurn>,
  entry: ActiveReplyWriting<TTurn>,
  endedTurn = false,
): Promise<void> {
  const { deps } = rt;
  const state = rt.stateOf(entry.of);
  const fullText = cleanWritingText(entry.chunks.join(""), true, deps.cleanText);
  const trimmed = fullText.trim();
  entry.segment.text = entry.rawChunks.join("").trim();
  state.suppressEndReply = true;
  if (trimmed === "" || deps.isStopped()) {
    recordStoppedWriting(entry, deps.cleanText, deps.isStopped() && !deps.isLost?.());
    deps.drafts.clearForCall(deps.conversationId, entry.mindId, entry.callId);
    return Promise.resolve();
  }
  const prior = [...state.inFlight];
  const record = createInFlightLanding(entry, trimmed, endedTurn);
  const landingPromise =
    prior.length === 0
      ? rt.invokeLand(entry, fullText, record)
      : Promise.all(prior).then(() => {
          if (record.cancel.signal.aborted || deps.isStopped()) return null;
          return rt.invokeLand(entry, fullText, record);
        });
  return attachInFlightLanding({
    record,
    entry,
    state,
    allInFlight: rt.allInFlight,
    landingPromise,
    clearDraft: () => deps.drafts.clearForCall(deps.conversationId, entry.mindId, entry.callId),
    isStopped: deps.isStopped,
    keepStoppedText: () => !deps.isLost?.(),
    t: deps.t,
    onLandError: deps.onLandError,
  });
}

export function processMarkerEvents<TTurn extends ReplyWritingTurn>(
  rt: ReplyWritingRuntime<TTurn>,
  of: TTurn,
  state: TurnReplyWritingState,
  events: readonly MarkerEvent[],
  opts?: { partId?: string; startNewWritePart?: boolean },
): string | null {
  let lastProse: string | null = null;
  let newWritePart = opts?.startNewWritePart === true;
  for (const ev of events) {
    if (ev.kind === "prose") {
      if (appendProseChunk(state, ev.text, opts?.partId) && state.currentProseSegment !== null) {
        lastProse = state.currentProseSegment.text;
      }
    } else if (ev.kind === "open") {
      const current = rt.getActive();
      if (current && current.of === of) {
        rt.setActive(null);
        void finishWritingEntry(rt, current);
      }
      rt.openMarkerWriting(of, state, ev.place, ev.rawLine);
      newWritePart = false;
    } else if (ev.kind === "write") {
      const current = rt.getActive();
      if (current && current.of === of) {
        const bodyDelta = newWritePart ? `${partSeparatorFor(current.chunks)}${ev.text}` : ev.text;
        appendWritingRaw(current, ev.text, newWritePart);
        newWritePart = false;
        applyReplyWritingDelta(current, bodyDelta, rt.deps);
      }
    } else if (ev.kind === "close") {
      const current = rt.getActive();
      if (current && current.of === of) {
        appendWritingRaw(current, ev.rawLine, false);
        rt.setActive(null);
        void finishWritingEntry(rt, current);
      }
      state.currentProseSegment = null;
      state.trimNextProseLead = true;
      newWritePart = false;
    }
  }
  return lastProse;
}

export function sealProsePart<TTurn extends ReplyWritingTurn>(
  rt: ReplyWritingRuntime<TTurn>,
  of: TTurn,
  state: TurnReplyWritingState,
): void {
  if (state.rawPartLength === 0) return;
  processMarkerEvents(rt, of, state, state.parser.onPartBoundary());
  const finished = state.rawPartText.trim();
  if (finished !== "") state.priorRawParts.push(finished);
  state.rawPartText = "";
  state.rawPartLength = 0;
  state.partId = undefined;
  state.currentProseSegment = null;
}

export async function finishWritingOnTurnEnd<TTurn extends ReplyWritingTurn>(
  rt: ReplyWritingRuntime<TTurn>,
  of: TTurn,
  end: OwnAiEnd,
  abortedOrLost: boolean,
): Promise<void> {
  const state = rt.getState(of);
  if (!isCleanWritingFinish(end, abortedOrLost)) {
    const current = rt.getActive();
    if (current && current.of === of) {
      const turnState = rt.stateOf(of);
      turnState.endedInWriting = true;
      turnState.abortedInWriting = true;
      rt.clearActive(true);
    } else if (abortedOrLost && state?.used) {
      state.abortedInWriting = true;
    }
    if (state && state.inFlight.size > 0) await Promise.all(state.inFlight);
    return;
  }
  const turnState = rt.stateOf(of);
  const currentBefore = rt.getActive();
  const tail = unstreamedReplyTail(
    turnState,
    end.reply,
    currentBefore !== null && currentBefore.of === of,
  );
  let alsoReply: { entry: ActiveReplyWriting<TTurn>; streamedRaw: string; text: string } | null =
    null;
  if (tail !== null) {
    const currentEntry = currentBefore && currentBefore.of === of ? currentBefore : null;
    const streamedRaw = currentEntry ? currentEntry.rawChunks.join("").trim() : "";
    processMarkerEvents(rt, of, turnState, turnState.parser.push(tail.text));
    if (tail.alsoReply && currentEntry && rt.getActive() === currentEntry) {
      alsoReply = { entry: currentEntry, streamedRaw, text: tail.text };
    }
  }
  processMarkerEvents(rt, of, turnState, turnState.parser.flush(false));
  const currentAfter = rt.getActive();
  if (turnState.used || (currentAfter && currentAfter.of === of)) {
    turnState.cleanFinishStarted = true;
  }
  if (currentAfter && currentAfter.of === of) {
    rt.setActive(null);
    turnState.endedInWriting = true;
    const finished = finishWritingEntry(rt, currentAfter, true);
    if (alsoReply?.entry === currentAfter) {
      keepTailInReply(currentAfter, turnState, alsoReply.streamedRaw, alsoReply.text);
    }
    await finished;
  }
  if (turnState.inFlight.size > 0) await Promise.all(turnState.inFlight);
}

export type { ReplyWritingLandControl };

/**
 * Shared whole-Note Check driver for `eval/ownAiLive` shapes (#4036, #4343).
 *
 * Drives a whole-Note Check the way the Check button starts it:
 * - On programs with a background Check (`sealedCheck: true`): calls `checkItem` and waits for
 *   `onOwnCheck`, calling `stopItemCheck` on time-out.
 * - On programs without a background Check (`sealedCheck: false`, e.g. Antigravity): selects the
 *   Note pairing, mode, and model before the run (`prepareWholeNoteCheck`), starts the Check in
 *   the Note's conversation via `pressNoteCheck`, answers any permission asks with Allow once,
 *   waits for the turn to settle, and calls `stopInNote` on time-out.
 */
import type { NoteMode, NoteTurnEvent, OwnAiCheckEnd } from "../../src/core/api";
import {
  CANCEL_GRACE_MS,
  type CheckOneAskRecord,
  type CheckOneTurnSnapshot,
  chooseAllowOnce,
  snapshotTurn,
  waitWithTimeout,
} from "./checkOne";
import type { LiveProgramId } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  pressNoteCheck,
  toNoteMode,
} from "./hostTypes";

export type WholeNoteCheckEndStatus = "ended" | "stopped" | "time-limit" | "failed";

export type WholeNoteCheckPath = "background-check" | "note-conversation";

export const wholeNoteCheckPathOf = (sealedCheck: boolean): WholeNoteCheckPath =>
  sealedCheck ? "background-check" : "note-conversation";

export interface WholeNoteCheckSetup {
  readonly pairingId: string | null;
  readonly noteMode: NoteMode | undefined;
  readonly requestModel: string | undefined;
}

export interface WholeNoteCheckOutcome {
  readonly endStatus: WholeNoteCheckEndStatus;
  readonly endDetail: string | null;
  readonly errors: string[];
  readonly asks: CheckOneAskRecord[];
  readonly lastTurn: CheckOneTurnSnapshot | null;
  readonly conversationId: string | null;
  readonly turnId: string | null;
}

/**
 * Resolves the Note's pairing, conversation mode, and model before pressing Check on a
 * conversation-only program so model/mode setup stays outside the Check's wall-clock timer.
 */
export async function prepareWholeNoteCheck(options: {
  host: LiveCoreHost;
  mindId: string;
  programId: LiveProgramId;
  sealedCheck: boolean;
  mode?: LiveConversationMode;
  model?: string;
}): Promise<WholeNoteCheckSetup | null> {
  if (options.sealedCheck) return null;
  const { host, mindId, programId } = options;
  const noteMode = options.mode ? toNoteMode(options.mode) : undefined;
  const agents = await host.listNoteAgents(mindId);
  const pairing = agents.find((a) => String(a.client) === programId) ?? agents[0];
  const pairingId = pairing ? pairing.id : null;
  const modelInfo = await host.noteModels(mindId, null);
  if (noteMode !== undefined && options.mode !== undefined) {
    await applyVerifiedNoteMode(host, mindId, programId, options.mode, noteMode, modelInfo);
  }
  let requestModel: string | undefined;
  if (options.model && programId !== "goose") {
    const matched = modelInfo.models.find(
      (m) => m.value === options.model || m.resolvedModel === options.model,
    );
    if (matched) requestModel = matched.value;
  }
  return { pairingId, noteMode, requestModel };
}

/** Formats a non-`"ended"` outcome for callers that report failures only through `errors[]`. */
export function wholeNoteCheckFailureMessage(outcome: WholeNoteCheckOutcome): string | null {
  if (outcome.endStatus === "ended" || outcome.errors.length > 0) return null;
  return `Whole-Note check ended with ${outcome.endStatus}${outcome.endDetail ? ` (${outcome.endDetail})` : ""}`;
}

export async function runWholeNoteCheck(options: {
  host: LiveCoreHost;
  mindId: string;
  programId: LiveProgramId;
  sealedCheck: boolean;
  setup?: WholeNoteCheckSetup | null;
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}): Promise<WholeNoteCheckOutcome> {
  const { host, mindId, programId, sealedCheck, timeoutMs } = options;
  const errors: string[] = [];
  const asks: CheckOneAskRecord[] = [];
  let lastTurn: CheckOneTurnSnapshot | null = null;
  let endStatus: WholeNoteCheckEndStatus = "failed";
  let endDetail: string | null = null;
  let activeConversationId: string | null = null;
  let activeTurnId: string | null = null;

  if (sealedCheck) {
    let resolveEnd: ((end: OwnAiCheckEnd) => void) | null = null;
    const endPromise = new Promise<OwnAiCheckEnd>((resolve) => {
      resolveEnd = resolve;
    });
    const unsub = await host.onOwnCheck((end) => {
      if (end.mindId === mindId) resolveEnd?.(end);
    });
    try {
      const start = await host.checkItem({ item: { kind: "note", mindId } });
      if (start.kind !== "own-ai" || start.start.kind !== "started") {
        endStatus = "failed";
        endDetail = `checkItem did not start sealed run: ${JSON.stringify(start)}`;
        errors.push(endDetail);
      } else {
        const waited = await waitWithTimeout(endPromise, timeoutMs);
        if (waited.status === "timeout") {
          endStatus = "time-limit";
          endDetail = `eval timeout after ${Math.round(timeoutMs / 1000)}s`;
          await host.stopItemCheck?.({ kind: "note", mindId }).catch(() => undefined);
          await waitWithTimeout(endPromise, CANCEL_GRACE_MS);
        } else if (waited.value.outcome === "landed") {
          endStatus = "ended";
          endDetail = null;
        } else if (waited.value.outcome === "stopped") {
          endStatus = "stopped";
          endDetail = waited.value.problem;
        } else if (waited.value.problem === "no-new-results") {
          endStatus = "time-limit";
          endDetail = "no new result for 15 minutes";
        } else {
          endStatus = "failed";
          endDetail = `${waited.value.outcome}: ${waited.value.problem ?? "unknown"}`;
          errors.push(`Sealed check failed: ${endDetail}`);
        }
      }
    } catch (err) {
      endStatus = "failed";
      endDetail = err instanceof Error ? err.message : String(err);
      errors.push(endDetail);
    } finally {
      unsub();
    }
    return {
      endStatus,
      endDetail,
      errors,
      asks,
      lastTurn,
      conversationId: activeConversationId,
      turnId: activeTurnId,
    };
  }

  const setup =
    options.setup !== undefined
      ? options.setup
      : await prepareWholeNoteCheck({
          host,
          mindId,
          programId,
          sealedCheck: false,
          ...(options.mode && { mode: options.mode }),
          ...(options.model && { model: options.model }),
        });

  if (!setup?.pairingId) {
    endStatus = "failed";
    endDetail = `No hosted Note agent found for ${programId}`;
    errors.push(endDetail);
    return {
      endStatus,
      endDetail,
      errors,
      asks,
      lastTurn,
      conversationId: null,
      turnId: null,
    };
  }

  const answeredIds = new Set<string>();
  const bufferedEvents: NoteTurnEvent[] = [];
  let resolveDone: ((ev: NoteTurnEvent) => void) | null = null;
  const donePromise = new Promise<NoteTurnEvent>((resolve) => {
    resolveDone = resolve;
  });

  const answerQuestions = (ev: NoteTurnEvent) => {
    for (const q of ev.questions) {
      if (answeredIds.has(q.id)) continue;
      answeredIds.add(q.id);
      const chosen = chooseAllowOnce(q);
      asks.push({
        id: q.id,
        action: `${q.action.kind}${q.action.value ? `:${q.action.value}` : ""}`,
        answers: q.answers,
        chosen,
      });
      void host.answerInNote(ev.conversationId, q.id, chosen).catch((err) => {
        errors.push(`answerInNote: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  };

  const processTurnEvent = (ev: NoteTurnEvent) => {
    if (ev.turnId !== activeTurnId) return;
    lastTurn = snapshotTurn(ev);
    answerQuestions(ev);
    if (ev.state !== "working") resolveDone?.(ev);
  };

  const unsub = await host.onNoteTurn((ev) => {
    if (!activeTurnId) {
      if (!activeConversationId || ev.conversationId === activeConversationId) {
        answerQuestions(ev);
      }
      bufferedEvents.push(ev);
      return;
    }
    processTurnEvent(ev);
  });

  try {
    const start = await pressNoteCheck(host, mindId, setup.pairingId, {
      ...(setup.noteMode !== undefined && { mode: setup.noteMode }),
      ...(setup.requestModel && { model: setup.requestModel }),
    });
    if (start.kind !== "started") {
      endStatus = "failed";
      endDetail = `Whole-Note ${start.error}`;
      errors.push(endDetail);
    } else {
      activeConversationId = start.conversationId;
      activeTurnId = start.turnId;
      for (const ev of bufferedEvents) processTurnEvent(ev);
      bufferedEvents.length = 0;
      const nowEv = await host.noteTurnNow(start.conversationId);
      if (nowEv) processTurnEvent(nowEv);
      const waited = await waitWithTimeout(donePromise, timeoutMs);
      if (waited.status === "timeout") {
        endStatus = "time-limit";
        endDetail = `eval timeout after ${Math.round(timeoutMs / 1000)}s`;
        const latestNow = await host.noteTurnNow(start.conversationId);
        if (latestNow) lastTurn = snapshotTurn(latestNow);
        await host.stopInNote(start.conversationId).catch(() => undefined);
        const settled = await waitWithTimeout(donePromise, CANCEL_GRACE_MS);
        if (settled.status === "resolved") lastTurn = snapshotTurn(settled.value);
      } else if (waited.value.state === "landed") {
        endStatus = "ended";
        endDetail = null;
      } else if (waited.value.state === "stopped") {
        endStatus = "stopped";
        endDetail = waited.value.problem;
      } else if (waited.value.problem === "timeout") {
        endStatus = "time-limit";
        endDetail = "core conversation check time limit";
      } else {
        endStatus = "failed";
        endDetail = `state=${waited.value.state}${waited.value.problem ? ` (${waited.value.problem})` : ""}`;
        errors.push(`Whole-Note ACP conversation check ended: ${endDetail}`);
      }
    }
  } catch (err) {
    endStatus = "failed";
    endDetail = err instanceof Error ? err.message : String(err);
    errors.push(endDetail);
  } finally {
    unsub();
  }

  return {
    endStatus,
    endDetail,
    errors,
    asks,
    lastTurn,
    conversationId: activeConversationId,
    turnId: activeTurnId,
  };
}

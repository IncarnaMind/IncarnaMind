/**
 * Background claim checks pressed on Note conversation replies (#3889): tracks running and failed
 * reply checks by turnId, listens to "agents.replyCheck", and evaluates each cited reply with the
 * Note's exact `checkButtonOf` rules.
 */
import { useMemo } from "react";
import { create } from "zustand";
import type {
  AgentPairing,
  NoteCitation,
  OwnAiCheckProblem,
  OwnAiCheckStart,
  ReplyCheckEnd,
} from "../../core/api";
import { ownCheckProblemKey, runnerName } from "./askedAgent";
import { core } from "./core";
import { type CheckButtonView, checkButtonOf, nothingToCheckView } from "./editor/checkButtonState";
import { type CheckRow, checkRows } from "./editor/healthCounts";
import { useLanguage, useT } from "./i18n";
import { useNoteColumns } from "./noteConversations";
import { evaluateReplyCheck, type ReplyCheckEvaluation } from "./replyDoc";
import { useAppStore } from "./store";
import { useKeptInsideOf } from "./turnWall";

export interface ReplyCheckRunState {
  state: "working" | "failed";
  pairing?: AgentPairing;
  problem?: OwnAiCheckProblem | "unavailable";
  versions?: { found: string; lowest: string };
  /** Some of its marks landed before it stopped (#3955). */
  marked?: true;
}

export const useReplyChecks = create<{
  byTurn: Readonly<Record<string, ReplyCheckRunState>>;
}>(() => ({
  byTurn: {},
}));

let listening = false;
let replyCheckEventSeq = 0;
const endedByTurn = new Map<string, { seq: number; end: ReplyCheckEnd }>();

function settledReplyState(
  pairing: AgentPairing | undefined,
  end: ReplyCheckEnd,
): ReplyCheckRunState | null {
  if (end.outcome === "failed") {
    return {
      state: "failed",
      ...(pairing && { pairing }),
      problem: end.problem ?? "failed",
      ...(end.marked && { marked: true }),
    };
  }
  if (end.outcome === "landed" && end.unkept !== undefined && end.unkept > 0) {
    return { state: "failed", ...(pairing && { pairing }), problem: "evidence-unkept" };
  }
  return null;
}

function onReplyCheckEnd(end: ReplyCheckEnd): void {
  replyCheckEventSeq += 1;
  endedByTurn.set(end.turnId, { seq: replyCheckEventSeq, end });
  useReplyChecks.setState((state) => {
    const current = state.byTurn[end.turnId];
    if (!current || current.pairing?.id !== end.pairingId) return state;
    const next = { ...state.byTurn };
    const settled = settledReplyState(current.pairing, end);
    if (settled) next[end.turnId] = settled;
    else delete next[end.turnId];
    return { byTurn: next };
  });
  if (end.outcome === "landed" || end.marked) {
    useNoteColumns.setState((state) => ({ changed: state.changed + 1 }));
  }
}

function listen(): void {
  if (listening) return;
  listening = true;
  core.on("agents.replyCheck", onReplyCheckEnd);
}

/** Captures the reply-check event sequence before `core.checkItem` so fast ends aren't overwritten. */
export function replyCheckWatermark(): number {
  listen();
  return replyCheckEventSeq;
}

/** What starting a reply's check on the User's own AI did (#3889): whether it is running now. */
export function heardReplyStart(
  turnId: string,
  started: OwnAiCheckStart | null,
  since?: number,
): boolean {
  listen();
  if (started?.kind === "stopped") return false;
  if (started === null || started.kind === "link") {
    useReplyChecks.setState((state) => ({
      byTurn: {
        ...state.byTurn,
        [turnId]: { state: "failed", problem: "unavailable" },
      },
    }));
    return false;
  }
  if (started.kind === "started" && since !== undefined) {
    const ended = endedByTurn.get(turnId);
    if (ended && ended.seq > since && ended.end.pairingId === started.pairing.id) {
      const settled = settledReplyState(started.pairing, ended.end);
      useReplyChecks.setState((state) => {
        const next = { ...state.byTurn };
        if (settled) next[turnId] = settled;
        else delete next[turnId];
        return { byTurn: next };
      });
      return true;
    }
  }
  useReplyChecks.setState((state) => ({
    byTurn: {
      ...state.byTurn,
      [turnId]:
        started.kind === "started"
          ? { state: "working", pairing: started.pairing }
          : {
              state: "failed",
              pairing: started.pairing,
              problem: started.problem,
              ...(started.versions && { versions: started.versions }),
            },
    },
  }));
  return started.kind === "started";
}

/** Clears a failed reply-check notice so the reply returns to its standing check state. */
export function dismissReplyCheckProblem(turnId: string): void {
  useReplyChecks.setState((state) => {
    if (!(turnId in state.byTurn)) return state;
    const { [turnId]: _gone, ...rest } = state.byTurn;
    return { byTurn: rest };
  });
}

export interface ReplyCheckViewState {
  evaluation: ReplyCheckEvaluation;
  view: CheckButtonView;
  rows: readonly { row: CheckRow; places: readonly number[] }[];
  run: ReplyCheckRunState | undefined;
  problemText: string | null;
}

/**
 * Evaluates a reply's check state and CheckButton view (#3889, #4392): any reply with words is
 * checked as a Note is.
 */
export function useReplyCheckView({
  turnId,
  mindId,
  reply,
  citations = [],
  checkDoc,
}: {
  turnId: string;
  mindId: string;
  reply: string;
  citations?: readonly NoteCitation[];
  checkDoc: Uint8Array | null;
}): ReplyCheckViewState | null {
  const t = useT();
  const language = useLanguage();
  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const keptCitationTexts = useAppStore((state) => state.keptCitationTexts);
  const folderId = useAppStore(
    (state) => state.minds.find((each) => each.id === mindId)?.folderId ?? null,
  );
  const keptInside = useKeptInsideOf();
  const run = useReplyChecks((state) => state.byTurn[turnId]);

  const evaluation = useMemo(() => {
    if (reply.trim() === "") return null;
    return evaluateReplyCheck({
      reply,
      citations,
      checkDoc,
      documents,
      keptCitationTexts,
      folderId,
      keptInside,
    });
  }, [reply, citations, checkDoc, documents, keptCitationTexts, folderId, keptInside]);

  if (!evaluation) return null;

  const agent = run?.pairing ? runnerName({ agent: run.pairing, background: true }) : "";
  const working = run?.state === "working";
  const failed = run?.state === "failed";
  const why =
    failed && run
      ? t(ownCheckProblemKey(run.problem ?? "failed", run.pairing?.client ?? null), {
          agent,
          found: run.versions?.found ?? "",
          lowest: run.versions?.lowest ?? "",
        })
      : null;
  const problemText = why !== null && run?.marked ? t("agents.ownCheck.marksStay", { why }) : why;

  const view = checkButtonOf(
    {
      state: evaluation.state,
      running: working
        ? {
            words: t("agents.asked.checking", { agent }),
            done: 0,
            total: 0,
          }
        : null,
      asked:
        failed && problemText
          ? {
              short: agent
                ? t("agents.asked.short.failed", { agent })
                : t("agents.asked.short.unavailable"),
              words: problemText,
              failed: true,
            }
          : null,
      waiting: failed,
      justChecked: false,
      wholeCheck: evaluation.wholeCheck,
    },
    t,
    language,
  );

  // A reply with nothing to check shows what a Note with nothing to check shows (#4392).
  const shown = view ?? nothingToCheckView(t, t("checkButton.nothingToCheck"));
  if (!shown) return null;

  return {
    evaluation,
    view: shown,
    rows: checkRows(evaluation.health),
    run,
    problemText,
  };
}

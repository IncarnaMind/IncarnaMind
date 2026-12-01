/**
 * Background claim checks pressed on Note conversation replies (#3889): tracks running and failed
 * reply checks by turnId, listens to "agents.replyCheck", and evaluates each cited reply with the
 * Note's exact `checkButtonOf` rules.
 */
import { useMemo } from "react";
import { create } from "zustand";
import type { AgentPairing, NoteCitation, OwnAiCheckProblem, ReplyCheckEnd } from "../../core/api";
import { ownCheckProblemKey, runnerName } from "./askedAgent";
import { core } from "./core";
import { type CheckButtonView, checkButtonOf } from "./editor/checkButtonState";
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
  /** For "sign-in-oauth": the AI model's provider whose sign-in the check can't use. */
  provider?: string;
}

export const useReplyChecks = create<{
  byTurn: Readonly<Record<string, ReplyCheckRunState>>;
  everyResultByTurn: Readonly<Record<string, boolean>>;
}>(() => ({
  byTurn: {},
  everyResultByTurn: {},
}));

let listening = false;

function onReplyCheckEnd(end: ReplyCheckEnd): void {
  useReplyChecks.setState((state) => {
    const current = state.byTurn[end.turnId];
    if (!current || current.pairing?.id !== end.pairingId) return state;
    const next = { ...state.byTurn };
    if (end.outcome === "failed") {
      next[end.turnId] = {
        ...current,
        state: "failed",
        problem: end.problem ?? "failed",
        ...(end.marked && { marked: true }),
        ...(end.provider !== undefined && { provider: end.provider }),
      };
    } else if (end.outcome === "landed" && end.unkept !== undefined && end.unkept > 0) {
      next[end.turnId] = {
        ...current,
        state: "failed",
        problem: "evidence-unkept",
      };
    } else {
      delete next[end.turnId];
    }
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

/** Starts checking a cited Note conversation reply through the User's own AI. */
export async function startReplyCheck(turnId: string, pairingId?: string): Promise<boolean> {
  listen();
  const started = await core.checkReplyWithOwnAi(turnId, pairingId);
  if (started.kind === "link") {
    useReplyChecks.setState((state) => ({
      byTurn: {
        ...state.byTurn,
        [turnId]: { state: "failed", problem: "unavailable" },
      },
    }));
    return false;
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
              ...(started.provider !== undefined && { provider: started.provider }),
            },
    },
  }));
  return started.kind === "started";
}

/** Stops an active check on `turnId`. */
export const stopReplyCheck = (turnId: string): Promise<void> => core.stopReplyCheck(turnId);

/** Clears a failed reply-check notice so the reply returns to its standing check state. */
export function dismissReplyCheckProblem(turnId: string): void {
  useReplyChecks.setState((state) => {
    if (!(turnId in state.byTurn)) return state;
    const { [turnId]: _gone, ...rest } = state.byTurn;
    return { byTurn: rest };
  });
}

export function useReplyEveryResult(turnId: string | undefined): boolean {
  return useReplyChecks((state) => (turnId ? state.everyResultByTurn[turnId] === true : false));
}

export function setReplyEveryResult(turnId: string, every: boolean): void {
  useReplyChecks.setState((state) => ({
    everyResultByTurn: { ...state.everyResultByTurn, [turnId]: every },
  }));
}

export interface ReplyCheckViewState {
  evaluation: ReplyCheckEvaluation;
  view: CheckButtonView;
  rows: readonly { row: CheckRow; places: readonly number[] }[];
  run: ReplyCheckRunState | undefined;
  problemText: string | null;
}

/**
 * Evaluates a reply's check state and CheckButton view. Returns null for non-Document replies
 * (replies with no Citations), which show no Check button or marks (#3889).
 */
export function useReplyCheckView({
  turnId,
  mindId,
  reply,
  citations,
  checkDoc,
}: {
  turnId: string;
  mindId: string;
  reply: string;
  citations: readonly NoteCitation[];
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
    if (citations.length === 0 || reply.trim() === "") return null;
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
  const problem = run?.problem ?? "failed";
  const problemKey = ownCheckProblemKey(problem, run?.pairing?.client);
  const why =
    failed && run
      ? t(problemKey, {
          agent,
          found: run.versions?.found ?? "",
          lowest: run.versions?.lowest ?? "",
          provider: run.provider ?? "",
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

  if (!view) return null;

  return {
    evaluation,
    view,
    rows: checkRows(evaluation.health),
    run,
    problemText,
  };
}

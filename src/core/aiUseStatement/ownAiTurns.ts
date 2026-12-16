import type {
  AiUseEntry,
  NoteStep,
  NoteTurn,
  NoteTurnChange,
  NoteTurnEvent,
  NoteTurnProblem,
  RecordAiUseInput,
} from "../api";
import type { CheckedSentence, Use } from "./figures";

export type StatementModelName = (
  providerId: string | null,
  modelId: string | null,
  agent?: string | null,
) => string | null;

export interface CheckedMarkForCount {
  result: CheckedSentence["result"];
  model: string | null;
  carried: boolean;
  request: string;
  outside: boolean;
}

/** Records one checked sentence for both the statement table and check-run-id deduplication (#4303). */
export function addCheckedSentence(
  checked: CheckedSentence[],
  checkedForCount: CheckedMarkForCount[],
  sentence: string,
  result: CheckedSentence["result"],
  model: string | null,
  checkedAt: string | null,
  carried: boolean,
  request: string,
  outside: boolean,
): void {
  checked.push({ sentence, result, model, checkedAt, carried });
  checkedForCount.push({ result, model, carried, request, outside });
}

export interface OwnAiTurnUseInput {
  mindId: string;
  agent: string;
  modelId: string | null;
  outcome: NoteTurn["outcome"];
  problem?: NoteTurnProblem | null;
  reply: string;
  steps: readonly NoteStep[];
  changedThisNote: boolean;
  checkedThisNote?: boolean;
  /** Whether the request ran with at least one Document laid out as a conversation file (#4392). */
  documentsReadable?: boolean;
}

const OWN_NOT_RUN = new Set(["deny", "refused", "stopped", "closed"]);

/**
 * Durable `ai_use` rows for one finished own-AI turn (#4303): one request counts once —
 * a turn that changed or checked this Note counts under its change or check rows, a reply-only
 * turn counts as an answer, and completed Document or web searches count separately. A meeting
 * rewrite refused to keep the User's writing ends failed, yet its reply is still an answer (#4319).
 */
export function ownAiTurnUses(input: OwnAiTurnUseInput): RecordAiUseInput[] {
  const { mindId, agent, outcome, problem, reply, steps, changedThisNote } = input;
  if (outcome !== "landed" && outcome !== "stopped" && outcome !== "failed") return [];
  const cleanAgent = agent.trim();
  if (!cleanAgent) return [];
  const modelId = input.modelId?.trim().slice(0, 200) || null;
  const checkedThisNote =
    input.checkedThisNote === true ||
    steps.some(
      (step) =>
        step.kind === "call" &&
        step.tool === "report_check" &&
        step.done === true &&
        !step.stopped &&
        (step.mindId === undefined || step.mindId === mindId),
    );
  const rows: RecordAiUseInput[] = [];
  const push = (kind: "answer" | "search-documents" | "documents-readable" | "search-web") => {
    rows.push({
      mindId,
      kind,
      providerId: null,
      modelId,
      agent: cleanAgent,
      characters: 0,
      blockIds: [],
    });
  };
  const hasReply = reply.trim().length > 0;
  const answered = outcome === "landed" || outcome === "stopped" || problem === "kept-yours";
  if (!changedThisNote && !checkedThisNote && answered && hasReply) {
    push("answer");
  }
  const countedRequest =
    outcome === "landed" ||
    problem === "kept-yours" ||
    (outcome === "stopped" && (hasReply || changedThisNote || checkedThisNote));
  if (input.documentsReadable === true && countedRequest) {
    push("documents-readable");
  }
  for (const step of steps) {
    if (step.kind === "call") {
      if (step.tool === "search" && step.done === true && !step.stopped) {
        push("search-documents");
      }
      continue;
    }
    if (
      step.kind === "own" &&
      step.action.kind === "search" &&
      !step.failed &&
      !step.stopped &&
      !OWN_NOT_RUN.has(step.by ?? "")
    ) {
      push("search-web");
    }
  }
  return rows;
}

/** Writes durable `ai_use` rows for a finished turn from `ownAiConversations.endTurn` (#4303). */
export function recordOwnAiTurnUses(
  recordAiUse: ((inputs: RecordAiUseInput[]) => void) | undefined,
  mindId: string,
  agent: string,
  modelId: string | null,
  ended: { outcome: NoteTurn["outcome"]; problem: NoteTurnProblem | null },
  reply: string,
  rest: Partial<Omit<NoteTurnEvent, "state" | "problem">>,
  changedCount: number,
  noteChanges: readonly NoteTurnChange[],
  onError?: (error: unknown) => void,
  checkedThisNote = false,
  documentsReadable = false,
): void {
  if (!recordAiUse) return;
  const changedThisNote =
    changedCount > 0 ||
    (rest.waiting ?? []).some((each) => each.mindId === mindId) ||
    (rest.applied ?? []).some((each) => each.mindId === mindId) ||
    noteChanges.some(
      (each) => each.mindId === mindId && each.changed + each.added + each.waiting > 0,
    );
  const rows = ownAiTurnUses({
    mindId,
    agent,
    modelId,
    ...ended,
    reply,
    steps: rest.steps ?? [],
    changedThisNote,
    checkedThisNote,
    documentsReadable,
  });
  if (rows.length === 0) return;
  try {
    recordAiUse(rows);
  } catch (error) {
    // A Note deleted mid-turn has no record to hold its uses; never suppress turn completion.
    onError?.(error);
  }
}

/** Formats the model label for one `ai_use` entry, combining agent + reported model when present (#4303). */
export function aiUseEntryModel(
  entry: AiUseEntry,
  modelName: StatementModelName,
  agentName: (agent: string) => string,
): string | null {
  if (entry.agent === null) return modelName(entry.providerId, entry.modelId);
  if (entry.modelId !== null) return modelName(entry.providerId, entry.modelId, entry.agent);
  return entry.kind === "outside-agent-change-accepted"
    ? agentName(entry.agent)
    : modelName(entry.providerId, null, entry.agent);
}

/**
 * Adds check counts for page marks that have no recorded `ai_use` check row (#4303).
 * Matches own-AI marks by their check run id (`checkRequest`), never by model label string,
 * so legacy marks without `ai_use` rows stay counted alongside newer runs and altered marks
 * never double-count. Built-in marks follow `main`: counted only when no built-in check row exists.
 */
export function countUnrecordedChecks(
  entries: readonly AiUseEntry[],
  checked: readonly CheckedMarkForCount[],
  use: (what: Use, model: string | null) => void,
): void {
  const recordedRequests = new Set(
    entries
      .filter(
        (each) =>
          (each.kind === "sentence-checked" || each.kind === "sentence-asked") &&
          each.checkRequest !== null,
      )
      .map((each) => each.checkRequest as string),
  );
  const hasBuiltInRecorded = entries.some(
    (each) => each.kind === "sentence-checked" && each.agent === null,
  );
  for (const { result, model, carried, request, outside } of checked) {
    if (result === "notChecked") continue;
    if (carried) {
      use("sentence-checked", model);
      continue;
    }
    if (request && recordedRequests.has(request)) continue;
    if (!outside && hasBuiltInRecorded) continue;
    use("sentence-checked", model);
  }
}

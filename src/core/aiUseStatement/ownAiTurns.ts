import { parseTurnSteps } from "../agents/persistedSteps";
import type { AiUseEntry, NoteStep, NoteTurn } from "../api";
import type { Database } from "../storage";
import type { CheckedSentence, Use, UseCount } from "./figures";

export interface OwnAiStatementTurn {
  outcome: NoteTurn["outcome"];
  reply: string;
  steps: NoteStep[];
  agent: string | null;
  model: string | null;
}

export type StatementModelName = (
  providerId: string | null,
  modelId: string | null,
  agent?: string | null,
) => string | null;

const OWN_NOT_RUN = new Set(["deny", "refused", "stopped", "closed"]);

/** Reads live own-AI conversation turns for `mindId`, keeping the program's name even if disconnected. */
export function readOwnAiTurns(db: Database, mindId: string): OwnAiStatementTurn[] {
  const rows = db.all<{
    outcome: NoteTurn["outcome"];
    reply: string;
    steps: string;
    model: string | null;
    agent: string | null;
  }>(
    `SELECT t.outcome, t.reply, t.steps, t.model, p.name AS agent
     FROM own_ai_turns t
     JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
     LEFT JOIN agent_pairings p ON p.id = c.pairing_id
     WHERE t.mind_id = ? AND t.deleted_at IS NULL
     ORDER BY t.created_at, t.rowid`,
    [mindId],
  );
  return rows.map((row) => ({
    outcome: row.outcome,
    reply: row.reply,
    steps: parseTurnSteps(row.steps),
    agent: row.agent,
    model: row.model,
  }));
}

/** Counts own-AI replies, Document searches, and web searches recorded on `turns`. */
export function countOwnAiTurns(
  turns: readonly OwnAiStatementTurn[],
  modelName: StatementModelName,
  use: (what: Use, model: string | null) => void,
): void {
  for (const turn of turns) {
    if (turn.outcome !== "landed" && turn.outcome !== "stopped" && turn.outcome !== "failed") {
      continue;
    }
    const model = turn.agent ? modelName(null, turn.model, turn.agent) : null;
    if ((turn.outcome === "landed" || turn.outcome === "stopped") && turn.reply.trim().length > 0) {
      use("answer", model);
    }
    for (const step of turn.steps) {
      if (step.kind === "call") {
        if (step.tool === "search" && step.done === true && !step.stopped) {
          use("search-documents", model);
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
        use("search-web", model);
      }
    }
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

/** Adds check counts for any checked sentence whose model has no recorded `sentence-checked` entry yet. */
export function countUnrecordedChecks(
  uses: readonly UseCount[],
  checked: readonly CheckedSentence[],
  use: (what: Use, model: string | null) => void,
): void {
  const recorded = new Set(
    uses.filter((each) => each.use === "sentence-checked").map((each) => each.model),
  );
  for (const { result, model, carried } of checked) {
    if (result !== "notChecked" && (carried || !recorded.has(model))) {
      use("sentence-checked", model);
    }
  }
}

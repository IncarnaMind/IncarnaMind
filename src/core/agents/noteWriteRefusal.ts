import type { MessageKey, MessageParams } from "../../shared/i18n";
import type { AgentProblem, NoteWriteProblem } from "../api";
import type { ChangeRefused } from "./proposals";
import { AgentRefusedError } from "./refusals";

const writeProblemOf: Partial<Record<AgentProblem, NoteWriteProblem>> = {
  changed: "reread",
  waiting: "waiting",
  "read-only": "read-only",
  "outside-scope": "unavailable",
  "not-found": "unavailable",
  unpaired: "connection",
  off: "connection",
  "local-mode": "connection",
  consent: "connection",
  "no-folders": "no-folders",
  "too-many": "too-many",
  invalid: "invalid",
};

const changeProblemOf: Partial<Record<ChangeRefused["key"], NoteWriteProblem>> = {
  "agents.propose.formula": "formula",
  "agents.propose.lost": "citation",
  "agents.propose.unplaced": "citation",
  "agents.propose.tableHandle": "citation",
  "agents.propose.handle": "citation",
  "agents.propose.handleDuplicate": "citation",
  "agents.propose.leftOut": "left-out",
  "agents.propose.misnamed": "paragraph",
  "agents.propose.typedTag": "preserve-text",
  "agents.propose.missingNumber": "figure",
  "agents.propose.visualAdded": "visual",
  "agents.propose.visualKept": "visual",
  "agents.propose.chartOwnFigures": "visual",
  "agents.propose.chartKeptInside": "visual",
  "agents.propose.figureHandle": "figure",
  "agents.propose.figureWords": "figure",
  "agents.propose.figureShown": "figure",
  "agents.propose.tableFigureHandle": "figure",
  "agents.propose.emptyTab": "empty-text",
  "agents.propose.tableGone": "reread",
  "agents.propose.tableAlign": "table-align",
};

export function noteWriteProblemForTool(
  tool: string,
  error: unknown,
): { writeProblem?: NoteWriteProblem } {
  return tool === "propose_changes" || tool === "create_mind"
    ? { writeProblem: noteWriteProblem(error) }
    : {};
}

export class InvalidNoteWrite extends AgentRefusedError {
  constructor(
    message: string,
    readonly writeProblem: NoteWriteProblem,
  ) {
    super("invalid", message);
  }
}

export function invalidNoteWrite(
  t: (key: MessageKey, params?: MessageParams) => string,
  problem: NoteWriteProblem,
  key: MessageKey,
  params?: MessageParams,
): InvalidNoteWrite {
  return new InvalidNoteWrite(t(key, params), problem);
}

export function refusedChangeProblem(key: ChangeRefused["key"]): NoteWriteProblem {
  return changeProblemOf[key] ?? (key.startsWith("agents.propose.table") ? "table" : "invalid");
}

export function noteWriteProblem(error: unknown): NoteWriteProblem {
  if (error instanceof InvalidNoteWrite) return error.writeProblem;
  return error instanceof AgentRefusedError
    ? (writeProblemOf[error.problem] ?? "failed")
    : "failed";
}

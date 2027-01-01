import { MAX_NOTE_ASK_CHARS } from "../../../shared/noteAsk";
import type { OwnAiClient, OwnAiFailure, OwnAiProgress } from "../../adapters";
import {
  AGENT_TOOLS,
  type AgentPairing,
  type AgentToolName,
  type NoteTurnProblem,
} from "../../api";
import { InvalidInputError, isRecord } from "../../errors";
import type { SelectedInBlock } from "../askedChecks";
import { isNoteConversationClient } from "../clients";

/**
 * A control character in a model's name, which reaches the agent's command line as `--model`: on
 * Windows an npm-installed claude.cmd runs through cmd.exe, where a line break ends the command.
 */
export const CONTROL = /\p{Cc}/u;

export const MAX_WORDS = MAX_NOTE_ASK_CHARS;
/** How often the windows hear what a run is doing at most, as its words come a few at a time. */
export const TELL_EVERY_MS = 200;
/** Faster coalescing cadence for live streamed chat reply text, with immediate leading-edge flush. */
export const STREAM_TELL_EVERY_MS = 50;
/**
 * How long a run may send nothing, no call of it running here, before the line says it is still
 * waiting for the AI: a line that doesn't change for longer reads as stuck (#3677).
 */
export const QUIET_MS = 30_000;
/** How long a mode chosen while a request runs waits on the AI's answer before the input reads it. */
export const MODE_ANSWER_MS = 3000;
export const isAgentTool = (name: string): name is AgentToolName =>
  (AGENT_TOOLS as readonly string[]).includes(name);
export const MAX_QUOTE = MAX_NOTE_ASK_CHARS;
export const MAX_CARET = 200;
export const MAX_SELECTED_BLOCKS = 2_000;

export const PROBLEM_OF: Record<Exclude<OwnAiFailure, "lost-conversation">, NoteTurnProblem> = {
  "signed-out": "signed-out",
  "git-bash": "git-bash",
  "plan-limit": "plan-limit",
  billing: "billing",
  "org-plan-off": "org-plan-off",
  timeout: "timeout",
  isolation: "isolation",
  stalled: "stalled",
  "no-answer": "no-answer",
  offline: "offline",
  certificate: "certificate",
  safety: "safety",
  compaction: "compaction",
  unsupported: "failed",
  "check-unsupported": "failed",
  "managed-settings": "failed",
  "settings-unreadable": "failed",
  "settings-invalid": "failed",
  "unsafe-settings": "unsafe-settings",
  "standing-server": "standing-server",
  "restricted-mode": "restricted-mode",
  outside: "outside",
  unreadable: "unreadable",
  service: "service",
  update: "update",
  "bad-config": "bad-config",
  folder: "folder",
  unmoved: "unmoved",
  "tools-unavailable": "tools-unavailable",
  "unusable-path": "unusable-path",
  missing: "missing",
  other: "failed",
  "too-much": "too-much",
  "too-long": "too-long",
};

/**
 * Whether a run's step comes only once Claude Code has begun its session, and so keeps it: its
 * models, its mode and a word that something came are told before that too.
 */
export const BEGUN: Record<OwnAiProgress["kind"], boolean> = {
  heard: false,
  unreached: false,
  models: false,
  mode: false,
  modeRefused: false,
  model: true,
  thinking: true,
  said: true,
  tool: true,
  writing: true,
  draft: true,
  draftEnd: false,
  own: true,
  compacting: true,
  compacted: true,
  taken: true,
  answered: true,
  background: true,
  outside: true,
};

/**
 * Only these progress kinds — plus `tool` / `writing` naming one of `AGENT_TOOLS` — keep a
 * conversation's read set known (#4050). Any own step, background task, `outside` step, other
 * tool name, or unseen kind flips the conversation unknown permanently.
 */
export const ALLOWED_CONVERSATION_PROGRESS: ReadonlySet<OwnAiProgress["kind"]> = new Set([
  "heard",
  "unreached",
  "taken",
  "answered",
  "compacting",
  "compacted",
  "models",
  "modeRefused",
  "mode",
  "model",
  "said",
  "thinking",
  "draft",
  "draftEnd",
]);

export const isAllowedProgressStep = (step: OwnAiProgress): boolean => {
  if (ALLOWED_CONVERSATION_PROGRESS.has(step.kind)) return true;
  if (step.kind === "tool") return isAgentTool(step.name);
  if (step.kind === "writing") return isAgentTool(step.tool);
  if (step.kind === "own") return step.conversationOnly === true;
  return false;
};

export const toCheckDoc = (raw: Uint8Array | null | undefined): Uint8Array | null =>
  raw && raw.byteLength > 0 ? new Uint8Array(raw) : null;

/** The command-line AI a pairing runs in the background, a Note's conversation with it. */
export const clientOf = (pairing: AgentPairing): OwnAiClient | null =>
  isNoteConversationClient(pairing.client) ? pairing.client : null;

export const canRun = (pairing: AgentPairing) => clientOf(pairing) !== null;

export function words(value: unknown, max: number): string {
  if (typeof value !== "string") throw new InvalidInputError({ key: "error.agent.askRequest" });
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw new InvalidInputError({
      key: "error.noteAsk.tooLong",
      values: { max: new Intl.NumberFormat("en").format(max) },
    });
  }
  return trimmed;
}

export function selectionOf(value: unknown): SelectedInBlock[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SELECTED_BLOCKS) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return value.map((each) => {
    if (
      !isRecord(each) ||
      typeof each.blockId !== "string" ||
      typeof each.before !== "string" ||
      typeof each.after !== "string"
    ) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    return { blockId: each.blockId, before: each.before, after: each.after };
  });
}

import { AGENT_TOOLS } from "../api";

const LOG_TOOL_NAMES: ReadonlySet<string> = new Set<string>(AGENT_TOOLS);

/** Closed list of protocol step kinds logged for an AI program's own steps in `logs/incarnamind.log` (#4213). */
export const LOG_PROGRAM_KINDS: ReadonlySet<string> = new Set([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "subagent",
  "backgroundTask",
  "compaction",
  "mcpToolCall",
  "other",
]);

const LOG_ASK_KINDS: ReadonlySet<string> = new Set(["permission", "other"]);

const LOG_MODES: ReadonlySet<string> = new Set([
  "default",
  "plan",
  "acceptEdits",
  "bypassPermissions",
  "dontAsk",
  "auto",
  "autoEdit",
  "auto_edit",
  "yolo",
  "ask",
  "never",
  "on-request",
  "untrusted",
  "build",
  "code",
  "agent",
  "check",
  "other",
]);

const LOG_OUTCOMES: ReadonlySet<string> = new Set([
  "landed",
  "finished",
  "done",
  "failed",
  "stopped",
  "unsent",
  "ok",
  "refused",
  "timed-out",
  "unavailable",
  "no-response",
  "missing",
  "closed",
  "cancelled",
  "disconnected",
  "other",
]);

/** Maps a trace step name strictly through a closed list so free text never enters the app log (#4213). */
export function logStepName(kind: "tool" | "program" | "ask", value: string): string {
  if (kind === "tool") return LOG_TOOL_NAMES.has(value) ? value : "other";
  if (kind === "ask") return LOG_ASK_KINDS.has(value) ? value : "other";
  return LOG_PROGRAM_KINDS.has(value) ? value : "other";
}

export const logMode = (value: string): string => (LOG_MODES.has(value) ? value : "other");

export const logOutcome = (value: string): string => (LOG_OUTCOMES.has(value) ? value : "other");

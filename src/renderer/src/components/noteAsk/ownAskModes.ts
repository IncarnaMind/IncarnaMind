import type { NoteAction } from "../../../../core/api";

export const STEERED: Record<NonNullable<NoteAction["steers"]>, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  "qwen-code": "Qwen Code",
  "kimi-code": "Kimi Code",
};

/**
 * The modes of the AI's own that ask nothing (#3653): Claude Code's auto mode and the one that skips
 * every question, Codex's, OpenCode ("never"), and ACP clients' auto / auto-edit / yolo modes.
 */
export const ASKS_NOTHING: ReadonlySet<string> = new Set([
  "auto",
  "autoEdit",
  "auto_edit",
  "auto-edit",
  "bypassPermissions",
  "yolo",
  "never",
  "dangerFullAccess",
  "auto_review",
  "guardian_subagent",
]);

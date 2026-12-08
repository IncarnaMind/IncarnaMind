import type { NoteAction } from "../../../../core/api";

export const STEERED: Record<
  Exclude<NonNullable<NoteAction["steers"]>, "gemini-shared">,
  string
> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  "qwen-code": "Qwen Code",
  "kimi-code": "Kimi Code",
  antigravity: "Antigravity",
  "gemini-cli": "Gemini CLI",
  goose: "Goose",
  "copilot-cli": "GitHub Copilot CLI",
  "custom-acp": "Another program",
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
  "smart_approve",
]);

/** Modes that skip file-edit asks only for a specific program, never globally (#4049). */
const PROGRAM_UNASKING_MODES: Readonly<Record<string, ReadonlySet<string>>> = {
  antigravity: new Set(["accept-edits", "asks-next-request"]),
  "copilot-cli": new Set(["on"]),
};

/** Whether `mode` skips asks (globally, or for `client` specifically). */
export function isUnaskingMode(mode: string | null | undefined, client?: string | null): boolean {
  if (!mode) return false;
  if (ASKS_NOTHING.has(mode)) return true;
  return Boolean(client && PROGRAM_UNASKING_MODES[client]?.has(mode));
}

export const unaskingModeOf = (
  show: boolean,
  mode: string | null | undefined,
  client?: string | null,
): string | undefined => (show && mode && isUnaskingMode(mode, client) ? mode : undefined);

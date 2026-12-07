/**
 * Built-in tool name sets, ACP ask types, and structured MCP metadata helpers for `./acpAsks`.
 */
import type { OwnAiAsk } from "../core/adapters";
import type { NoteAction, NoteAnswer } from "../core/api";
import { object } from "./agentCommand";
import type { agentSteering, Places } from "./ownPlaces";

export interface AcpQuestion extends OwnAiAsk {
  answer(answer: NoteAnswer): Record<string, unknown>;
}

export interface AcpToolAsks {
  mergeToolCall(
    previous: Record<string, unknown> | undefined,
    incoming: Record<string, unknown>,
  ): Record<string, unknown>;
  toolNameOf?(toolCall: Record<string, unknown>): string;
  directOurTool(toolCall: Record<string, unknown>, server: string): string | null;
  isDirectOurServer(
    toolCall: Record<string, unknown>,
    server: string,
    priorTool?: Record<string, unknown>,
  ): boolean;
  isOnlyOurServer(toolCall: Record<string, unknown>, server: string): boolean;
  actionOfTool(
    toolCall: Record<string, unknown>,
    places: Places,
    steering: ReturnType<typeof agentSteering>,
    server: string,
  ): NoteAction | null;
  allowOnce(params: Record<string, unknown>): Record<string, unknown> | null;
  refusal(params: Record<string, unknown>): Record<string, unknown>;
  question(
    params: Record<string, unknown>,
    mergedToolCall: Record<string, unknown>,
    places: Places,
    steering: ReturnType<typeof agentSteering>,
    server: string,
  ): AcpQuestion | null;
}

export const SHELL_TOOL_NAMES = new Set(["run_shell_command", "run_command", "shell", "bash"]);
export const WRITE_TOOL_NAMES = new Set(["write_file", "write"]);
export const EDIT_TOOL_NAMES = new Set([
  "edit",
  "edit_file",
  "replace",
  "notebook_edit",
  "patch",
  "apply_patch",
]);
export const READ_TOOL_NAMES = new Set(["read_file", "read", "zoom_image", "list_directory", "ls"]);
export const SEARCH_TOOL_NAMES = new Set(["grep_search", "grep", "glob"]);
export const WEB_TOOL_NAMES = new Set(["web_fetch", "webfetch"]);
export const WEB_SEARCH_TOOL_NAMES = new Set([
  "web_search",
  "search_web",
  "google_web_search",
  "websearch",
]);
export const SKILL_TOOL_NAMES = new Set(["skill", "activate_skill"]);
export const BUILTIN_TOOL_NAMES = new Set([
  ...SHELL_TOOL_NAMES,
  ...WRITE_TOOL_NAMES,
  ...EDIT_TOOL_NAMES,
  ...READ_TOOL_NAMES,
  ...SEARCH_TOOL_NAMES,
  ...WEB_TOOL_NAMES,
  ...WEB_SEARCH_TOOL_NAMES,
  ...SKILL_TOOL_NAMES,
  "agent",
  "delegate_to_agent",
  "todo_write",
  "write_todos",
  "save_memory",
  "manage_memory",
  "search_memory",
  "ask_user",
  "ask_user_question",
]);

const text = (value: unknown) => (typeof value === "string" ? value : "");

const DISALLOWED_PRIOR_ASK_KINDS = new Set(["execute", "edit", "delete", "move", "fetch"]);

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

/**
 * Verifies that an incoming `session/request_permission` without explicit identity matches an
 * active prior `tool_call` record of our session's server (same status, non-contradicting kind,
 * no locations/content, consistent title, and identical canonical `rawInput`).
 */
export function matchesPriorDirectTool(
  rawTool: Record<string, unknown>,
  priorTool: Record<string, unknown> | undefined,
  options?: { expectedTitlePrefix?: string },
): boolean {
  if (!priorTool) return false;
  const priorStatus = text(priorTool.status);
  if (priorStatus === "completed" || priorStatus === "failed" || priorStatus === "cancelled") {
    return false;
  }
  const kind = text(rawTool.kind);
  const priorKind = text(priorTool.kind);
  if (DISALLOWED_PRIOR_ASK_KINDS.has(kind)) return false;
  if (kind !== "" && kind !== "other" && kind !== priorKind) return false;
  if (Array.isArray(rawTool.locations) && rawTool.locations.length > 0) return false;
  if (Array.isArray(rawTool.content) && rawTool.content.length > 0) return false;
  const title = text(rawTool.title);
  const priorTitle = text(priorTool.title);
  if (options?.expectedTitlePrefix !== undefined) {
    if (title === "" || title !== priorTitle) return false;
    const prefix = options.expectedTitlePrefix;
    if (title !== prefix && !title.startsWith(`${prefix} · `)) return false;
  } else if (priorTitle !== "" && title !== "" && title !== priorTitle) {
    return false;
  }
  return stableJson(object(rawTool.rawInput)) === stableJson(object(priorTool.rawInput));
}

/** Reads Gemini CLI's structured `_meta["gemini-cli"].mcp` identity when present (#4049). */
export function geminiCliMcpMetaOf(
  toolCall: Record<string, unknown>,
): { server: string; tool: string } | null {
  const gemini = object(object(toolCall._meta)["gemini-cli"]);
  const mcp = object(gemini.mcp);
  const server = text(mcp.server_name) || text(mcp.serverName);
  const tool = text(mcp.tool_name) || text(mcp.toolName);
  return server !== "" && tool !== "" ? { server, tool } : null;
}

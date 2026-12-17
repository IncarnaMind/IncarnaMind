/**
 * Built-in tool name sets and structured MCP metadata helpers for `./acpAsks`.
 */
import { object } from "./agentCommand";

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
export const READ_TOOL_NAMES = new Set(["read_file", "read", "zoom_image"]);
export const LIST_TOOL_NAMES = new Set(["list", "list_directory", "ls"]);
export const SEARCH_TOOL_NAMES = new Set(["grep_search", "grep", "glob"]);
export const FILE_SEARCH_TOOL_NAMES = new Set([...SEARCH_TOOL_NAMES, ...LIST_TOOL_NAMES]);
export const WEB_TOOL_NAMES = new Set(["web_fetch", "webfetch"]);
export const WEB_SEARCH_TOOL_NAMES = new Set([
  "web_search",
  "search_web",
  "google_web_search",
  "websearch",
]);
export const SKILL_TOOL_NAMES = new Set(["skill", "activate_skill"]);
export const QUESTION_TOOL_NAMES = new Set(["ask_user", "ask_user_question"]);
export const BUILTIN_TOOL_NAMES = new Set([
  ...SHELL_TOOL_NAMES,
  ...WRITE_TOOL_NAMES,
  ...EDIT_TOOL_NAMES,
  ...READ_TOOL_NAMES,
  ...LIST_TOOL_NAMES,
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
  ...QUESTION_TOOL_NAMES,
]);

const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * True when an ACP tool call is a file search or folder listing whose `{ kind: "read" }` action
 * must never be treated as a Document read (#4392).
 */
export function isAcpFileSearchTool(toolCall: Record<string, unknown>, name?: string): boolean {
  const toolName = (
    name ??
    (text(toolCall.name) ||
      text(object(toolCall._meta).toolName) ||
      text(object(toolCall._meta).tool))
  ).toLowerCase();
  if (FILE_SEARCH_TOOL_NAMES.has(toolName)) return true;
  return text(toolCall.kind) === "search" && !WEB_SEARCH_TOOL_NAMES.has(toolName);
}

/** Whether an ACP tool call or permission request is a question for the User (never refused or auto-answered). */
export function isQuestionAcpCall(toolCall: Record<string, unknown>, paramsKind?: string): boolean {
  if (text(toolCall.toolCallId).startsWith("interaction_")) return true;
  if (text(toolCall.kind).toLowerCase() === "question") return true;
  if (paramsKind !== undefined && paramsKind.toLowerCase() === "question") return true;
  const meta = object(toolCall._meta);
  const name = (text(toolCall.name) || text(meta.toolName) || text(meta.tool)).toLowerCase();
  return QUESTION_TOOL_NAMES.has(name);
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

/** Parses `mcp__<server>__<tool>` or `mcp_<server>_<tool>`, optionally excluding `ourServer`. */
export function mcpToolFromName(
  name: string,
  ourServer: string,
  includeOurServer: boolean,
): { server: string; tool: string } | null {
  for (const [prefix, sep] of [
    ["mcp__", "__"],
    ["mcp_", "_"],
  ] as const) {
    if (!name.startsWith(prefix)) continue;
    const rest = name.slice(prefix.length);
    if (rest.startsWith(`${ourServer}${sep}`) && rest.length > ourServer.length + sep.length) {
      return includeOurServer
        ? { server: ourServer, tool: rest.slice(ourServer.length + sep.length) }
        : null;
    }
    const at = rest.indexOf(sep);
    if (at <= 0 || at + sep.length >= rest.length) return null;
    const mcpServer = rest.slice(0, at);
    return !includeOurServer && mcpServer === ourServer
      ? null
      : { server: mcpServer, tool: rest.slice(at + sep.length) };
  }
  return null;
}

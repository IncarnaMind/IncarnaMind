/**
 * Built-in tool name sets and structured MCP metadata helpers for `./acpAsks`.
 */
import { AGENT_TOOLS, type AgentToolName, type NoteAction } from "../core/api";
import { NOTE_SESSION_SERVER } from "../shared/agentSocket";
import { object } from "./agentCommand";

const KNOWN_AGENT_TOOLS = new Set<string>(AGENT_TOOLS);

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

/**
 * Extracts a wrapped MCP request (`{ ServerName, ToolName, Arguments }` with no command, location,
 * or diff fields, as Antigravity 1.6.1 sends in `call_mcp_tool` / `kind: "execute"` updates).
 */
export function wrappedMcpCallOf(
  toolCall: Record<string, unknown>,
): { server: string; tool: string; args: Record<string, unknown> } | null {
  const meta = object(toolCall._meta);
  const name = text(toolCall.name) || text(meta.toolName) || text(meta.tool);
  if (name !== "" && name !== "call_mcp_tool") return null;
  const kind = text(toolCall.kind);
  if (kind !== "" && kind !== "execute" && kind !== "other") return null;
  if (
    Array.isArray(toolCall.locations) &&
    toolCall.locations.some((each) => text(object(each).path) !== "")
  ) {
    return null;
  }
  if (
    Array.isArray(toolCall.content) &&
    toolCall.content.some((each) => {
      const part = object(each);
      return part.type === "diff" && text(part.path) !== "" && typeof part.newText === "string";
    })
  ) {
    return null;
  }
  const input = object(toolCall.rawInput);
  if (Object.keys(input).length !== 3) return null;
  const server = text(input.ServerName).trim();
  const tool = text(input.ToolName).trim();
  const args = input.Arguments;
  if (!server || !tool || args === null || typeof args !== "object" || Array.isArray(args)) {
    return null;
  }
  return { server, tool, args: object(args) };
}

/**
 * Resolves a conversation `tool_call` / `tool_call_update` to IncarnaMind's own Tool name and
 * input: first via the program's `directOurTool`, then via a wrapped MCP request targeting
 * `serverName` with a known Tool name (conversation step attribution only; never sealed checks or
 * permission auto-approval).
 */
export function resolveConversationOurTool(
  toolCall: Record<string, unknown>,
  serverName: string,
  directOurTool: (toolCall: Record<string, unknown>, server: string) => string | null,
): { name: string; input: Record<string, unknown> } | null {
  const direct = directOurTool(toolCall, serverName);
  if (direct !== null) return { name: direct, input: object(toolCall.rawInput) };
  const wrapped = wrappedMcpCallOf(toolCall);
  if (!wrapped || wrapped.server !== serverName || !KNOWN_AGENT_TOOLS.has(wrapped.tool)) {
    return null;
  }
  return { name: wrapped.tool, input: wrapped.args };
}

export const inputEntriesOf = (input: Record<string, unknown>) =>
  Object.entries(input).map(([key, value]) => ({
    name: key,
    value: typeof value === "string" ? value : JSON.stringify(value),
  }));

export const ourToolCard = (
  tool: AgentToolName,
  server: string,
  input: Record<string, unknown>,
): NoteAction => ({
  kind: "tool",
  value: tool,
  server,
  input: inputEntriesOf(input),
  ourTool: { tool },
});

export function textContentOf(toolCall: Record<string, unknown>): string {
  const content = Array.isArray(toolCall.content) ? toolCall.content : [];
  const parts: string[] = [];
  for (const raw of content) {
    const part = object(raw);
    if (part.type === "content") {
      const inner = object(part.content);
      if (inner.type === "text" && typeof inner.text === "string" && inner.text.trim() !== "") {
        parts.push(inner.text.trim());
      }
    }
  }
  return parts.join("\n");
}

export function mcpCardOf(
  mcp: { server: string; tool: string },
  name: string,
  title: string,
  input: Record<string, unknown>,
  toolCall: Record<string, unknown>,
  ourTool?: AgentToolName,
): NoteAction {
  const entries = inputEntriesOf(input);
  const detailParts: string[] = [];
  const trimmedTitle = title.trim();
  if (
    entries.length === 0 &&
    trimmedTitle !== "" &&
    trimmedTitle !== "{}" &&
    title !== name &&
    title !== mcp.tool &&
    title !== `${mcp.tool} (${mcp.server} MCP Server)`
  ) {
    detailParts.push(title);
  }
  const extraText = textContentOf(toolCall);
  if (extraText !== "" && extraText.trim() !== "{}" && !detailParts.includes(extraText)) {
    detailParts.push(extraText);
  }
  const content = detailParts.join("\n");
  return {
    kind: "tool",
    value: mcp.tool,
    server: mcp.server,
    input: entries,
    ...(ourTool !== undefined && { ourTool: { tool: ourTool } }),
    ...(content !== "" && { content }),
  };
}

const OUR_ACP_SERVERS = [NOTE_SESSION_SERVER, "incarnamind-note", "incarnamind"] as const;
const OUR_ACP_SERVER_SET: ReadonlySet<string> = new Set(OUR_ACP_SERVERS);
const GEMINI_CALL_ID_SUFFIX = /^([a-z][a-z0-9_]*)__mcp_(.+)_\d+_\d+$/;

function isOurStructuredToolName(name: string): boolean {
  if (name === "") return false;
  for (const server of OUR_ACP_SERVERS) {
    for (const prefix of [
      `mcp__${server}__`,
      `mcp_${server}_`,
      `${server}__`,
      `${server}_`,
      `${server}.`,
      `${server}:`,
    ]) {
      if (name.startsWith(prefix) && KNOWN_AGENT_TOOLS.has(name.slice(prefix.length))) return true;
    }
  }
  return false;
}

/** Identifies our own MCP server on ACP updates from server/tool/callId fields, never `title` (#4213). */
export function isOurAcpToolCall(update: Record<string, unknown>): boolean {
  const meta = object(update._meta);
  if (OUR_ACP_SERVER_SET.has(text(meta.mcpServer))) return true;
  const gooseMeta = object(object(meta.goose).toolCall);
  if (OUR_ACP_SERVER_SET.has(text(gooseMeta.extensionName))) return true;
  const geminiMcp = geminiCliMcpMetaOf(update);
  if (geminiMcp && OUR_ACP_SERVER_SET.has(geminiMcp.server)) return true;

  const structuredName =
    text(update.name) ||
    text(meta.toolName) ||
    text(meta.tool) ||
    text(gooseMeta.toolName) ||
    text(object(update.rawInput).tool);
  if (isOurStructuredToolName(structuredName)) return true;

  const callId = text(update.toolCallId);
  for (const server of OUR_ACP_SERVERS) {
    if (callId.startsWith(`mcp__${server}__`)) return true;
    const geminiPrefix = `mcp_${server}_`;
    if (callId.startsWith(geminiPrefix)) {
      const match = GEMINI_CALL_ID_SUFFIX.exec(callId.slice(geminiPrefix.length));
      const tool = match?.[1];
      if (tool && match[2] === `${server}_${tool}` && KNOWN_AGENT_TOOLS.has(tool)) return true;
    }
  }
  return false;
}

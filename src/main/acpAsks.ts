/**
 * General ACP tool-call and permission-card translation for ACP v1 CLIs such as Qwen Code (#4049,
 * ADR-0026, ADR-0034). Recognizes IncarnaMind's Tools for step attribution and sealed Checks from
 * explicit `name`, `_meta.toolName` (`mcp__<server>__<tool>`), and unambiguous double-underscore
 * `toolCallId` prefixes. Passes every permission option the program offers through verbatim.
 */
import { resolve } from "node:path";
import { plainAllowOnceOption } from "../core/agents/noteAskOptions";
import { AGENT_TOOLS, type NoteAction } from "../core/api";
import type { AcpQuestion, AcpToolAsks } from "./acpAdapter";
import {
  diffsOf,
  explicitFilePathOf,
  fileToolAction,
  hasFileEditFields,
  withCommandDiff,
} from "./acpFileActions";
import { type AcpScopeProgram, withLastingScopes } from "./acpLastingScope";
import { answerOfferedOption, offeredOptionsOfAcp } from "./acpOfferedOptions";
import {
  BUILTIN_TOOL_NAMES,
  EDIT_TOOL_NAMES,
  geminiCliMcpMetaOf,
  isQuestionAcpCall,
  LIST_TOOL_NAMES,
  mcpToolFromName,
  QUESTION_TOOL_NAMES,
  READ_TOOL_NAMES,
  SEARCH_TOOL_NAMES,
  SHELL_TOOL_NAMES,
  SKILL_TOOL_NAMES,
  WEB_SEARCH_TOOL_NAMES,
  WEB_TOOL_NAMES,
  WRITE_TOOL_NAMES,
} from "./acpToolNames";
import { object } from "./agentCommand";
import { type agentSteering, type Places, placeOf } from "./ownPlaces";
import { searchActionOf as placeSearchActionOf } from "./ownSearch";

const KNOWN_AGENT_TOOLS = new Set<string>(AGENT_TOOLS);

const text = (value: unknown) => (typeof value === "string" ? value : "");

type Steering = ReturnType<typeof agentSteering>;

const nonEmptyObject = (value: unknown): Record<string, unknown> | null => {
  const rec = object(value);
  return Object.keys(rec).length > 0 ? rec : null;
};

/** Extracts the tool name from `toolCall.name`, `_meta.toolName`, or `_meta.tool`. */
export function acpToolName(toolCall: Record<string, unknown>): string {
  const direct = text(toolCall.name);
  if (direct !== "") return direct;
  const meta = object(toolCall._meta);
  return text(meta.toolName) || text(meta.tool);
}

/** Merges fields from a later `tool_call_update` or `session/request_permission` over an earlier record. */
export function mergeAcpToolCall(
  previous: Record<string, unknown> | undefined,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  if (!previous) return { ...incoming };
  const merged: Record<string, unknown> = { ...previous };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || value === null) continue;
    if (key === "rawInput") {
      // ACP v1 replaces `rawInput` whenever an update supplies a non-null value.
      merged.rawInput = value;
    } else if (key === "_meta") {
      const next = nonEmptyObject(value);
      if (next) merged._meta = { ...object(merged._meta), ...next };
    } else if (key === "content" || key === "locations") {
      // ACP v1 replaces `content` and `locations`, including empty arrays.
      if (Array.isArray(value)) merged[key] = value;
    } else if (key === "kind") {
      const nextKind = text(value);
      const prevKind = text(merged.kind);
      if (nextKind !== "" && !(nextKind === "other" && prevKind !== "" && prevKind !== "other")) {
        merged.kind = nextKind;
      }
    } else if (typeof value === "string") {
      if (value !== "") merged[key] = value;
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

/** Parses `tool` against our server prefixes (`mcp__<server>__`, `mcp_<server>_`, `<server>_`). */
function ourToolFromName(name: string, server: string): string | null {
  if (name === "") return null;
  for (const prefix of [
    `mcp__${server}__`,
    `mcp_${server}_`,
    `${server}__`,
    `${server}_`,
    `${server}.`,
    `${server}:`,
  ]) {
    if (name.startsWith(prefix)) {
      const tool = name.slice(prefix.length);
      return KNOWN_AGENT_TOOLS.has(tool) ? tool : null;
    }
  }
  return null;
}

const CALL_ID_DOUBLE_UNDERSCORE =
  /^([a-z][a-z0-9_]*)__(?:call_[A-Za-z0-9_]+|synth_[^\s]+|mcp_[A-Za-z0-9_.-]+_\d+_\d+)$/;
const CALL_ID_DASHED = /^([a-z][a-z0-9_]*)-\d+-\d+$/;

/**
 * Extracts our IncarnaMind Tool name when `toolCall` directly invokes `server`. Checks explicit
 * tool names (`name`, `_meta.toolName`, `_meta.tool`) and unambiguous double-underscore
 * `mcp__<server>__<tool>` call ids. Never matches from `title` alone.
 */
export function directOurAcpTool(toolCall: Record<string, unknown>, server: string): string | null {
  const geminiMcp = geminiCliMcpMetaOf(toolCall);
  if (geminiMcp) {
    return geminiMcp.server === server && KNOWN_AGENT_TOOLS.has(geminiMcp.tool)
      ? geminiMcp.tool
      : null;
  }
  const explicitName = acpToolName(toolCall);
  if (explicitName !== "") return ourToolFromName(explicitName, server);

  const callId = text(toolCall.toolCallId);
  const doublePrefix = `mcp__${server}__`;
  if (callId.startsWith(doublePrefix)) {
    const rest = callId.slice(doublePrefix.length);
    const match = rest.includes("__")
      ? CALL_ID_DOUBLE_UNDERSCORE.exec(rest)
      : CALL_ID_DASHED.exec(rest);
    const tool = match?.[1] ?? "";
    if (tool !== "" && !rest.includes("__", tool.length + 2) && KNOWN_AGENT_TOOLS.has(tool)) {
      return tool;
    }
  }
  return null;
}

function textContentOf(toolCall: Record<string, unknown>): string {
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

const explicitCommandOf = (input: Record<string, unknown>) =>
  text(input.command) || text(input.cmd) || text(input.CommandLine);

const mcpToolOf = (name: string, server: string, includeOurServer: boolean) => {
  if (includeOurServer) {
    const ownTool = ourToolFromName(name, server);
    if (ownTool !== null) return { server, tool: ownTool };
  }
  return mcpToolFromName(name, server, includeOurServer);
};

const inputEntriesOf = (input: Record<string, unknown>) =>
  Object.entries(input).map(([key, value]) => ({
    name: key,
    value: typeof value === "string" ? value : JSON.stringify(value),
  }));

const searchActionOf = (
  path: string,
  input: Record<string, unknown>,
  title: string,
  places: Places,
  kind: "find" | "list" = "find",
): NoteAction | null =>
  placeSearchActionOf(
    path,
    kind === "list" ? "" : text(input.pattern) || text(input.query),
    places,
    undefined,
    kind,
  ) ?? (title === "" ? null : { kind, value: title, inFolder: true });

const mcpCardOf = (
  mcp: { server: string; tool: string },
  name: string,
  title: string,
  input: Record<string, unknown>,
  toolCall: Record<string, unknown>,
): NoteAction => {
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
    ...(content !== "" && { content }),
  };
};

const attachCommandDiff = (
  action: NoteAction,
  name: string,
  toolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
): NoteAction =>
  diffsOf(toolCall).length === 0
    ? action
    : withCommandDiff(action, fileToolAction(name, toolCall, places, steering));

/** Maps an ACP tool call to a `NoteAction` for the step list or ask card. */
export function actionOfAcpTool(
  toolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
  server: string,
  {
    forCard = false,
    executeTitleIsCommand = false,
    isQuestion = false,
  }: { forCard?: boolean; executeTitleIsCommand?: boolean; isQuestion?: boolean } = {},
): NoteAction | null {
  const name = acpToolName(toolCall);
  const title = text(toolCall.title);
  const kind = text(toolCall.kind);
  const input = object(toolCall.rawInput);
  const geminiMcp = geminiCliMcpMetaOf(toolCall);
  const mcp =
    geminiMcp && (forCard || geminiMcp.server !== server)
      ? geminiMcp
      : mcpToolOf(name, server, forCard);
  const ownKnownTool = geminiMcp
    ? geminiMcp.server === server && KNOWN_AGENT_TOOLS.has(geminiMcp.tool)
      ? geminiMcp.tool
      : null
    : ourToolFromName(name, server);

  // Resolve explicit external MCP identity before generic `kind` or `path` branches so another
  // server's tool (such as `mcp__github__create_or_update_file` with a `path` parameter) keeps its
  // server card with the whole input rather than being misread as a local file operation.
  if (mcp && mcp.server !== server) {
    return mcpCardOf(mcp, name, title, input, toolCall);
  }

  const explicitCommand = explicitCommandOf(input);
  const filePath = explicitFilePathOf(toolCall, input);
  const hasEdit = hasFileEditFields(toolCall, input);

  // agy 1.6.1 wraps MCP requests in an execute call with no command line.
  if (forCard && name === "call_mcp_tool" && kind === "execute" && !filePath && !hasEdit) {
    const serverName = text(input.ServerName).trim();
    const tool = text(input.ToolName).trim();
    const args = input.Arguments;
    if (
      serverName &&
      tool &&
      args !== null &&
      typeof args === "object" &&
      !Array.isArray(args) &&
      Object.keys(input).length === 3
    ) {
      return mcpCardOf({ server: serverName, tool }, name, title, object(args), toolCall);
    }
  }

  if (name === "exec") {
    const code = text(input.source) || text(input.code) || explicitCommand;
    if (code !== "") {
      return attachCommandDiff(
        {
          kind: "command",
          value: code,
          ...steering.commandMark(code, process.platform !== "win32"),
        },
        name,
        toolCall,
        places,
        steering,
      );
    }
    const extraText = textContentOf(toolCall);
    const extra =
      Object.keys(input).length > 0
        ? JSON.stringify(input, null, 2)
        : extraText !== "" && extraText.trim() !== "{}"
          ? extraText
          : undefined;
    return {
      kind: "other",
      value: name,
      ...(extra !== undefined ? { content: extra } : { noDetail: true }),
    };
  }

  // The program's own tools and names shaped like our server never disguise a command or file path.
  if (SHELL_TOOL_NAMES.has(name) || kind === "execute" || (forCard && explicitCommand !== "")) {
    const titleIsCommand =
      executeTitleIsCommand &&
      kind === "execute" &&
      name === "" &&
      Object.keys(input).length === 0 &&
      Object.keys(object(toolCall._meta)).length === 0 &&
      title.trim() !== "";
    const command = forCard
      ? explicitCommand || (titleIsCommand ? title : "")
      : explicitCommand || title;
    if (command === "") return null;
    const cwd =
      text(input.directory) || text(input.dir_path) || text(input.workdir) || text(input.cwd);
    const elsewhere =
      cwd !== "" && !places.folders.some((folder) => resolve(folder) === resolve(cwd));
    const description =
      text(input.description).trim() ||
      (title !== "" && title !== command ? title : "") ||
      (explicitCommand === "" ? textContentOf(toolCall) : "");
    return attachCommandDiff(
      {
        kind: "command",
        value: command,
        ...(elsewhere && { folder: placeOf(cwd, places).value }),
        ...steering.commandMark(command, process.platform !== "win32"),
        ...(description !== "" && description !== command && { description }),
        ...(input.is_background === true && { background: true }),
      },
      name,
      toolCall,
      places,
      steering,
    );
  }

  // Under our own server's name, a known IncarnaMind Tool (e.g. `hand_over_file` or `cite` with a
  // `path` parameter) keeps its tool card with the whole input once commands are ruled out above;
  // an unknown name under our prefix (a lookalike) falls through to the file card branches below.
  if (forCard && ownKnownTool !== null) {
    return mcpCardOf({ server, tool: ownKnownTool }, name, title, input, toolCall);
  }

  if (
    WRITE_TOOL_NAMES.has(name) ||
    EDIT_TOOL_NAMES.has(name) ||
    kind === "edit" ||
    kind === "delete" ||
    kind === "move" ||
    (forCard && hasEdit && (diffsOf(toolCall).length > 0 || filePath !== ""))
  ) {
    const fileAction = fileToolAction(name, toolCall, places, steering);
    if (fileAction !== null) return fileAction;
    if (!mcp || WRITE_TOOL_NAMES.has(name) || EDIT_TOOL_NAMES.has(name)) return null;
  }

  if (forCard && filePath !== "") {
    if (LIST_TOOL_NAMES.has(name)) {
      return searchActionOf(filePath, input, title, places, "list");
    }
    if (READ_TOOL_NAMES.has(name) || kind === "read") {
      return { kind: "read", ...placeOf(filePath, places) };
    }
    if (SEARCH_TOOL_NAMES.has(name) || kind === "search") {
      return searchActionOf(filePath, input, title, places, "find");
    }
    return fileToolAction(name, toolCall, places, steering);
  }

  if (mcp) return mcpCardOf(mcp, name, title, input, toolCall);

  if (WEB_TOOL_NAMES.has(name) || kind === "fetch") {
    const url = text(input.url) || text(input.prompt);
    let host = "";
    try {
      host = new URL(url).host;
    } catch {
      const found = /https?:\/\/[^\s"'<>]+/.exec(url || title);
      if (found) {
        try {
          host = new URL(found[0]).host;
        } catch {
          host = "";
        }
      }
    }
    return host === "" ? null : { kind: "web", value: url || title, host };
  }

  if (WEB_SEARCH_TOOL_NAMES.has(name)) {
    const query = text(input.query) || title;
    return query === "" ? null : { kind: "search", value: query };
  }

  if (LIST_TOOL_NAMES.has(name)) {
    return filePath === "" ? null : searchActionOf(filePath, input, title, places, "list");
  }

  if (READ_TOOL_NAMES.has(name) || kind === "read") {
    return filePath === "" ? null : { kind: "read", ...placeOf(filePath, places) };
  }

  if (SEARCH_TOOL_NAMES.has(name) || kind === "search") {
    return searchActionOf(filePath, input, title, places, "find");
  }

  if (SKILL_TOOL_NAMES.has(name)) {
    const skill = text(input.name) || text(input.skill) || title;
    return skill === "" ? null : { kind: "skill", value: skill };
  }

  if (forCard) {
    const question = isQuestion || isQuestionAcpCall(toolCall);
    if (BUILTIN_TOOL_NAMES.has(name) && !question) return null;
    const label = question
      ? title || (QUESTION_TOOL_NAMES.has(name.toLowerCase()) ? "" : name)
      : name || title;
    if (label === "" && !question) return null;
    const extraText = textContentOf(toolCall);
    const content =
      Object.keys(input).length > 0
        ? JSON.stringify(input, null, 2)
        : extraText !== "" && extraText.trim() !== "{}"
          ? extraText
          : undefined;
    return {
      kind: "other",
      value: label,
      ...(question && { question: true as const }),
      ...(content !== undefined && { content }),
    };
  }
  const fallback = name || title;
  return fallback === "" ? null : { kind: "other", value: fallback };
}

function optionIdOf(options: readonly Record<string, unknown>[], kind: string): string | null {
  const found = options.find((each) => each.kind === kind && text(each.optionId) !== "");
  return found ? text(found.optionId) : null;
}

/** Refusal payload for a permission request: `reject_once` if offered, else `cancelled`. */
export function refusalOfAcp(params: Record<string, unknown>): Record<string, unknown> {
  const options = Array.isArray(params.options) ? params.options.map(object) : [];
  const rejectId = optionIdOf(options, "reject_once");
  return rejectId
    ? { outcome: { outcome: "selected", optionId: rejectId } }
    : { outcome: { outcome: "cancelled" } };
}

/** Plain `allow_once` payload for a direct IncarnaMind tool call; null if absent. */
export function allowOnceOfAcp(params: Record<string, unknown>): Record<string, unknown> | null {
  const options = Array.isArray(params.options) ? params.options.map(object) : [];
  const allow = plainAllowOnceOption(
    options.map((each) => ({
      id: text(each.optionId),
      kind: text(each.kind),
      name: text(each.name),
    })),
  );
  return allow ? { outcome: { outcome: "selected", optionId: allow.id } } : null;
}

/**
 * Builds the card question for an ACP `session/request_permission` request, passing every option
 * the program offers through verbatim in its own order (#4049). Fails closed when options are
 * invalid, no allow option is offered, or the tool action cannot be shown truthfully.
 */
export function questionOfAcp(
  params: Record<string, unknown>,
  mergedToolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
  server: string,
  options?: { executeTitleIsCommand?: boolean; scopeProgram?: AcpScopeProgram },
): AcpQuestion | null {
  const offered = offeredOptionsOfAcp(params);
  if (!offered) return null;
  const action = actionOfAcpTool(mergedToolCall, places, steering, server, {
    forCard: true,
    isQuestion: isQuestionAcpCall(mergedToolCall, text(params.kind)),
    ...(options?.executeTitleIsCommand && { executeTitleIsCommand: true }),
  });
  if (!action) return null;
  const scoped = withLastingScopes(
    offered,
    options?.scopeProgram ?? "custom",
    action,
    mergedToolCall,
  );
  const step = text(mergedToolCall.toolCallId) || null;
  return {
    step,
    action,
    suggested: [],
    options: scoped,
    answer: (given) => answerOfferedOption(scoped, given),
  };
}

/** Standard ACP tool/permission translation bundle for ACP v1 CLIs. */
export const GENERAL_ACP_ASKS: AcpToolAsks = {
  mergeToolCall: mergeAcpToolCall,
  directOurTool: directOurAcpTool,
  isOnlyOurServer: (toolCall, server) => directOurAcpTool(toolCall, server) !== null,
  actionOfTool: actionOfAcpTool,
  allowOnce: allowOnceOfAcp,
  refusal: refusalOfAcp,
  question: questionOfAcp,
};

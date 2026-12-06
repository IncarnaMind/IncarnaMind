/**
 * General ACP tool-call and permission-card translation for ACP v1 CLIs such as Qwen Code (#4049,
 * ADR-0026, ADR-0034). Recognizes IncarnaMind's Tools from explicit `name`, `_meta.toolName`
 * (`mcp__<server>__<tool>`), and unambiguous double-underscore `toolCallId` prefixes. Offers Deny
 * and Allow once only (omitting opaque `allow_always` rules).
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { AGENT_TOOLS, type NoteAction } from "../core/api";
import type { AcpQuestion, AcpToolAsks } from "./acpAdapter";
import { object } from "./agentCommand";
import { type agentSteering, elsewhereOnWindows, leadsTo, type Places, placeOf } from "./ownPlaces";

const KNOWN_AGENT_TOOLS = new Set<string>(AGENT_TOOLS);

const SHELL_TOOL_NAMES = new Set(["run_shell_command", "shell", "bash"]);
const WRITE_TOOL_NAMES = new Set(["write_file", "write"]);
const EDIT_TOOL_NAMES = new Set(["edit", "replace", "notebook_edit", "patch", "apply_patch"]);
const READ_TOOL_NAMES = new Set(["read_file", "read", "zoom_image", "list_directory", "ls"]);
const SEARCH_TOOL_NAMES = new Set(["grep_search", "grep", "glob"]);
const WEB_TOOL_NAMES = new Set(["web_fetch", "webfetch"]);
const WEB_SEARCH_TOOL_NAMES = new Set(["web_search", "google_web_search", "websearch"]);
const SKILL_TOOL_NAMES = new Set(["skill", "activate_skill"]);
const BUILTIN_TOOL_NAMES = new Set([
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

const ALLOWED_OPTION_KINDS = new Set([
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
]);

const text = (value: unknown) => (typeof value === "string" ? value : "");
const lines = (value: string) => (value === "" ? 0 : value.replace(/\n$/, "").split("\n").length);

type Steering = ReturnType<typeof agentSteering>;

const nonEmptyObject = (value: unknown): Record<string, unknown> | null => {
  const rec = object(value);
  return Object.keys(rec).length > 0 ? rec : null;
};

const changeOf = (pairs: readonly { from: string; to: string }[]) =>
  pairs
    .map(({ from, to }) => {
      const removed = from.replace(/\n$/, "");
      const added = to.replace(/\n$/, "");
      return [
        ...(removed === "" ? [] : removed.split("\n").map((line) => `- ${line}`)),
        ...(added === "" ? [] : added.split("\n").map((line) => `+ ${line}`)),
      ].join("\n");
    })
    .join("\n…\n");

/** Extracts the tool name from `toolCall.name`, `_meta.toolName`, or `_meta.tool`. */
function toolNameOf(toolCall: Record<string, unknown>): string {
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
  const explicitName = toolNameOf(toolCall);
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

/**
 * Whether a permission ask directly names a known Tool on our server (`server`). Requires explicit
 * `name`, `_meta.toolName`/`_meta.tool`, or unambiguous double-underscore `mcp__<server>__<tool>`:
 * never matches bare `title`.
 */
export function isDirectOurAcpServer(toolCall: Record<string, unknown>, server: string): boolean {
  return directOurAcpTool(toolCall, server) !== null;
}

function locationPathsOf(toolCall: Record<string, unknown>): string[] {
  const locations = Array.isArray(toolCall.locations) ? toolCall.locations : [];
  const paths: string[] = [];
  for (const each of locations) {
    const path = text(object(each).path);
    if (path !== "" && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

interface DiffEntry {
  path: string;
  oldText: string | null;
  newText: string;
}

function diffsOf(toolCall: Record<string, unknown>): DiffEntry[] {
  const content = Array.isArray(toolCall.content) ? toolCall.content : [];
  const entries: DiffEntry[] = [];
  for (const raw of content) {
    const part = object(raw);
    if (part.type !== "diff") continue;
    const path = text(part.path);
    if (path === "" || typeof part.newText !== "string") continue;
    entries.push({
      path,
      oldText: typeof part.oldText === "string" ? part.oldText : null,
      newText: part.newText,
    });
  }
  return entries;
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

function fileWriteAction(
  path: string,
  content: string,
  places: Places,
  steering: Steering,
): NoteAction {
  const cwd = places.folders[0] ?? "";
  const whole = resolve(cwd, path);
  const marked = steering.mark(path, cwd);
  const real = elsewhereOnWindows(whole) ? null : leadsTo(whole);
  if (real === null) return { kind: "write", ...placeOf(path, places), content, ...marked };
  const found = existsSync(real);
  return {
    kind: found ? "change" : "write",
    ...placeOf(path, places),
    size: { kind: found ? "whole" : "new", count: lines(content) },
    content,
    ...marked,
  };
}

function singleDiffAction(diff: DiffEntry, places: Places, steering: Steering): NoteAction {
  const cwd = places.folders[0] ?? "";
  if (diff.oldText === null || diff.oldText === "") {
    return fileWriteAction(diff.path, diff.newText, places, steering);
  }
  return {
    kind: "change",
    ...placeOf(diff.path, places),
    ...steering.mark(diff.path, cwd),
    size: {
      kind: "changes",
      count: Math.max(lines(diff.oldText), lines(diff.newText)),
    },
    change: changeOf([{ from: diff.oldText, to: diff.newText }]),
  };
}

function combineFileActions(actions: readonly NoteAction[]): NoteAction {
  const steers = actions.find((each) => each.steers)?.steers;
  const body = (action: NoteAction) =>
    action.change ??
    (action.content !== undefined ? action.content.replace(/\n$/, "").replace(/^/gm, "+ ") : "");
  const sizeCount = actions.reduce((sum, each) => sum + (each.size?.count ?? 0), 0);
  return {
    kind: actions.every((each) => each.kind === "write") ? "write" : "change",
    value: actions.map((each) => each.value).join("\n"),
    inFolder: actions.every((each) => each.inFolder === true),
    ...(sizeCount > 0 && { size: { kind: "changes", count: sizeCount } }),
    change: actions
      .map((each) => {
        const detail = body(each);
        return detail === "" ? each.value : `${each.value}\n${detail}`;
      })
      .join("\n…\n"),
    ...(steers && { steers }),
    ...(actions.some((each) => each.unsure) && { unsure: true }),
  };
}

function fileToolAction(
  name: string,
  toolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
): NoteAction | null {
  const cwd = places.folders[0] ?? "";
  const locations = locationPathsOf(toolCall);
  const diffs = diffsOf(toolCall);
  if (diffs.length > 0) {
    const diffPaths = new Set(diffs.map((diff) => resolve(cwd, diff.path)));
    const extraLocations = locations.filter((loc) => !diffPaths.has(resolve(cwd, loc)));
    if (diffs.length === 1 && diffs[0] && extraLocations.length === 0) {
      return singleDiffAction(diffs[0], places, steering);
    }
    const actions: NoteAction[] = [
      ...diffs.map((diff) => singleDiffAction(diff, places, steering)),
      ...extraLocations.map(
        (loc): NoteAction => ({
          kind: "change",
          ...placeOf(loc, places),
          ...steering.mark(loc, cwd),
        }),
      ),
    ];
    return combineFileActions(actions);
  }
  const input = object(toolCall.rawInput);
  const path =
    text(input.file_path) ||
    text(input.path) ||
    text(input.filePath) ||
    text(input.filepath) ||
    text(input.dir_path) ||
    locations[0] ||
    "";
  if (path === "") return null;
  const marked = steering.mark(path, cwd);
  const content = typeof input.content === "string" ? input.content : null;
  let primary: NoteAction;
  if (WRITE_TOOL_NAMES.has(name) || (content !== null && !EDIT_TOOL_NAMES.has(name))) {
    primary =
      content !== null
        ? fileWriteAction(path, content, places, steering)
        : { kind: "write", ...placeOf(path, places), ...marked };
  } else {
    const from =
      typeof input.old_string === "string"
        ? input.old_string
        : typeof input.oldString === "string"
          ? input.oldString
          : null;
    const to =
      typeof input.new_string === "string"
        ? input.new_string
        : typeof input.newString === "string"
          ? input.newString
          : null;
    if (from !== null || to !== null) {
      const oldVal = from ?? "";
      const newVal = to ?? "";
      primary = {
        kind: "change",
        ...placeOf(path, places),
        ...marked,
        size: { kind: "changes", count: Math.max(lines(oldVal), lines(newVal)) },
        change: changeOf([{ from: oldVal, to: newVal }]),
      };
    } else {
      primary = { kind: "change", ...placeOf(path, places), ...marked };
    }
  }
  const primaryResolved = resolve(cwd, path);
  const extraLocations = locations.filter((loc) => resolve(cwd, loc) !== primaryResolved);
  if (extraLocations.length === 0) return primary;
  return combineFileActions([
    primary,
    ...extraLocations.map(
      (loc): NoteAction => ({
        kind: "change",
        ...placeOf(loc, places),
        ...steering.mark(loc, cwd),
      }),
    ),
  ]);
}

function foreignMcpOf(name: string, server: string): { server: string; tool: string } | null {
  if (name.startsWith("mcp__")) {
    const rest = name.slice("mcp__".length);
    const at = rest.indexOf("__");
    if (at > 0 && at + 2 < rest.length) {
      const mcpServer = rest.slice(0, at);
      return mcpServer === server ? null : { server: mcpServer, tool: rest.slice(at + 2) };
    }
  }
  if (name.startsWith("mcp_")) {
    const rest = name.slice("mcp_".length);
    const at = rest.indexOf("_");
    if (at > 0 && at + 1 < rest.length) {
      const mcpServer = rest.slice(0, at);
      return mcpServer === server ? null : { server: mcpServer, tool: rest.slice(at + 1) };
    }
  }
  return null;
}

const inputEntriesOf = (input: Record<string, unknown>) =>
  Object.entries(input).map(([key, value]) => ({
    name: key,
    value: typeof value === "string" ? value : JSON.stringify(value),
  }));

/** Maps an ACP tool call to a `NoteAction` for the step list or ask card. */
export function actionOfAcpTool(
  toolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
  server: string,
  { forCard = false }: { forCard?: boolean } = {},
): NoteAction | null {
  const name = toolNameOf(toolCall);
  const title = text(toolCall.title);
  const kind = text(toolCall.kind);
  const input = object(toolCall.rawInput);

  // Resolve explicit external MCP identity before generic `kind` branches so an external lookup
  // reporting `kind: "read"` (with a record ID rather than a file path) produces a server card.
  const mcp = foreignMcpOf(name, server);
  if (mcp) {
    const entries = inputEntriesOf(input);
    const detailParts: string[] = [];
    if (entries.length === 0) {
      const bare = `${mcp.tool} (${mcp.server} MCP Server)`;
      if (title !== "" && title !== mcp.tool && title !== bare) detailParts.push(title);
    }
    const extraText = textContentOf(toolCall);
    if (extraText !== "" && !detailParts.includes(extraText)) detailParts.push(extraText);
    const content = detailParts.join("\n");
    return {
      kind: "tool",
      value: mcp.tool,
      server: mcp.server,
      input: entries,
      ...(content !== "" && { content }),
    };
  }

  if (name === "exec") {
    const code = text(input.source) || text(input.code);
    if (code !== "") {
      return {
        kind: "command",
        value: code,
        ...steering.commandMark(code, process.platform !== "win32"),
      };
    }
    const extra =
      Object.keys(input).length > 0
        ? JSON.stringify(input, null, 2)
        : textContentOf(toolCall) || undefined;
    return {
      kind: "other",
      value: name,
      ...(extra !== undefined ? { content: extra } : { noDetail: true }),
    };
  }

  if (SHELL_TOOL_NAMES.has(name) || kind === "execute") {
    const explicitCommand = text(input.command) || text(input.cmd);
    const command = forCard ? explicitCommand : explicitCommand || title;
    if (command === "") return null;
    const cwd =
      text(input.directory) || text(input.dir_path) || text(input.workdir) || text(input.cwd);
    const elsewhere =
      cwd !== "" && !places.folders.some((folder) => resolve(folder) === resolve(cwd));
    const description =
      text(input.description).trim() ||
      (title !== "" && title !== command ? title : "") ||
      (explicitCommand === "" ? textContentOf(toolCall) : "");
    return {
      kind: "command",
      value: command,
      ...(elsewhere && { folder: placeOf(cwd, places).value }),
      ...steering.commandMark(command, process.platform !== "win32"),
      ...(description !== "" && description !== command && { description }),
      ...(input.is_background === true && { background: true }),
    };
  }

  if (
    WRITE_TOOL_NAMES.has(name) ||
    EDIT_TOOL_NAMES.has(name) ||
    kind === "edit" ||
    kind === "delete" ||
    kind === "move"
  ) {
    return fileToolAction(name, toolCall, places, steering);
  }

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

  if (READ_TOOL_NAMES.has(name) || kind === "read") {
    const path =
      text(input.file_path) ||
      text(input.path) ||
      text(input.dir_path) ||
      text(input.filePath) ||
      locationPathsOf(toolCall)[0] ||
      "";
    return path === "" ? null : { kind: "read", ...placeOf(path, places) };
  }

  if (SEARCH_TOOL_NAMES.has(name) || kind === "search") {
    const path =
      text(input.dir_path) ||
      text(input.path) ||
      text(input.file_path) ||
      locationPathsOf(toolCall)[0] ||
      "";
    const pattern = text(input.pattern) || text(input.query);
    const where = path === "" ? { value: "", inFolder: true } : placeOf(path, places);
    const value = [where.value, pattern]
      .filter((part) => part !== "")
      .join(where.value === "" ? "" : " ");
    return value === ""
      ? title === ""
        ? null
        : { kind: "read", value: title, inFolder: true }
      : { kind: "read", value, inFolder: where.inFolder };
  }

  if (SKILL_TOOL_NAMES.has(name)) {
    const skill = text(input.name) || text(input.skill) || title;
    return skill === "" ? null : { kind: "skill", value: skill };
  }

  if (forCard) {
    if (BUILTIN_TOOL_NAMES.has(name)) return null;
    const label = name || title;
    if (label === "") return null;
    const content =
      Object.keys(input).length > 0
        ? JSON.stringify(input, null, 2)
        : textContentOf(toolCall) || undefined;
    return {
      kind: "other",
      value: label,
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

/** `allow_once` payload for a direct IncarnaMind tool call; null if absent. */
export function allowOnceOfAcp(params: Record<string, unknown>): Record<string, unknown> | null {
  const options = Array.isArray(params.options) ? params.options.map(object) : [];
  const allowId = optionIdOf(options, "allow_once");
  return allowId ? { outcome: { outcome: "selected", optionId: allowId } } : null;
}

/**
 * Builds the card question for an ACP `session/request_permission` request (Deny and Allow once
 * only; never exposes opaque `allow_always`). Fails closed when `allow_once` is missing, an
 * option kind is unrecognized, or the tool action cannot be shown truthfully.
 */
export function questionOfAcp(
  params: Record<string, unknown>,
  mergedToolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
  server: string,
): AcpQuestion | null {
  const options = Array.isArray(params.options) ? params.options.map(object) : [];
  if (options.some((each) => !ALLOWED_OPTION_KINDS.has(text(each.kind)))) return null;
  const allowId = optionIdOf(options, "allow_once");
  if (!allowId) return null;
  const rejectId = optionIdOf(options, "reject_once");
  const action = actionOfAcpTool(mergedToolCall, places, steering, server, { forCard: true });
  if (!action) return null;
  const step = text(mergedToolCall.toolCallId) || null;
  return {
    step,
    action,
    suggested: [],
    answer: (given) =>
      given === "once"
        ? { outcome: { outcome: "selected", optionId: allowId } }
        : rejectId
          ? { outcome: { outcome: "selected", optionId: rejectId } }
          : { outcome: { outcome: "cancelled" } },
  };
}

/** Standard ACP tool/permission translation bundle for ACP v1 CLIs. */
export const GENERAL_ACP_ASKS: AcpToolAsks = {
  mergeToolCall: mergeAcpToolCall,
  directOurTool: directOurAcpTool,
  isDirectOurServer: isDirectOurAcpServer,
  isOnlyOurServer: isDirectOurAcpServer,
  actionOfTool: actionOfAcpTool,
  allowOnce: allowOnceOfAcp,
  refusal: refusalOfAcp,
  question: questionOfAcp,
};

/**
 * What the User's own OpenCode does and asks in a Note's conversation (#3653), read from its ACP
 * `session/update` tool calls and `session/request_permission` prompts. Passes every permission
 * option OpenCode offers through verbatim (#4049), and maps code-mode `execute` asks to the full
 * untruncated `code`.
 */
import { resolve } from "node:path";
import type { OwnAiAsk } from "../core/adapters";
import { plainAllowOnceOption } from "../core/agents/noteAskOptions";
import { AGENT_TOOLS, type NoteAction, type NoteAnswer } from "../core/api";
import {
  type AcpDiffEntry,
  diffsOf,
  fileWriteAction,
  locationPathsOf,
  withCommandDiff,
} from "./acpFileActions";
import { withLastingScopes } from "./acpLastingScope";
import { answerOfferedOption, offeredOptionsOfAcp } from "./acpOfferedOptions";
import { isQuestionAcpCall, QUESTION_TOOL_NAMES } from "./acpToolNames";
import { object } from "./agentCommand";
import { type agentSteering, type Places, placeOf } from "./ownPlaces";

const KNOWN_AGENT_TOOLS = new Set<string>(AGENT_TOOLS);
const FILE_TOOL_NAMES = new Set([
  "write",
  "edit",
  "patch",
  "apply_patch",
  "read",
  "glob",
  "grep",
  "list",
  "ls",
]);
const PRESERVED_EXTDIR_NAMES = new Set([...FILE_TOOL_NAMES, "shell", "bash"]);
const BUILTIN_TOOL_NAMES = new Set([
  ...FILE_TOOL_NAMES,
  "shell",
  "bash",
  "webfetch",
  "websearch",
  "web_search",
  "skill",
  "execute",
]);

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Extracts the tool name from `toolCall.name`, falling back to `_meta.toolName` or `_meta.tool`. */
export function openCodeToolName(toolCall: Record<string, unknown>): string {
  const direct = text(toolCall.name);
  if (direct !== "") return direct;
  const meta = object(toolCall._meta);
  return text(meta.toolName) || text(meta.tool);
}

const toolNameOf = openCodeToolName;

const lines = (value: string) => (value === "" ? 0 : value.replace(/\n$/, "").split("\n").length);

type Steering = ReturnType<typeof agentSteering>;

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

const nonEmptyObject = (value: unknown): Record<string, unknown> | null => {
  const rec = object(value);
  return Object.keys(rec).length > 0 ? rec : null;
};

/** Merges fields from a later `tool_call_update` or `session/request_permission` over an earlier record. */
export function mergeOpenCodeToolCall(
  previous: Record<string, unknown> | undefined,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  if (!previous) return { ...incoming };
  const merged: Record<string, unknown> = { ...previous };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || value === null) continue;
    if (key === "rawInput" || key === "_meta") {
      const next = nonEmptyObject(value);
      if (next) merged[key] = { ...object(merged[key]), ...next };
    } else if (key === "content" || key === "locations") {
      if (Array.isArray(value) && value.length > 0) merged[key] = value;
    } else if (key === "kind") {
      const nextKind = text(value);
      const prevKind = text(merged.kind);
      if (nextKind !== "" && !(nextKind === "other" && prevKind !== "" && prevKind !== "other")) {
        merged.kind = nextKind;
      }
    } else if (key === "name") {
      const nextName = text(value);
      const prevName = text(merged.name);
      // Only keep an earlier file or shell tool name across OpenCode's sequential external_directory
      // asks; never keep an unrelated earlier tool (such as incarnamind_note_*) on an external_directory ask.
      if (
        nextName !== "" &&
        !(nextName === "external_directory" && PRESERVED_EXTDIR_NAMES.has(prevName))
      ) {
        merged.name = nextName;
      }
    } else if (typeof value === "string") {
      if (value !== "") merged[key] = value;
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

/** The known IncarnaMind Tool name when `toolCall` directly invokes our run server, else null. */
export function directOurOpenCodeTool(
  toolCall: Record<string, unknown>,
  server: string,
): string | null {
  const name = toolNameOf(toolCall);
  if (name === "") return null;
  for (const prefix of [`${server}_`, `${server}.`, `${server}:`, `mcp__${server}__`]) {
    if (name.startsWith(prefix)) {
      const tool = name.slice(prefix.length);
      return KNOWN_AGENT_TOOLS.has(tool) ? tool : null;
    }
  }
  return null;
}

const FORBIDDEN_CODE_WORDS = [
  "globalThis",
  "window",
  "self",
  "eval",
  "Function",
  "Reflect",
  "Proxy",
  "Object",
  "process",
  "require",
  "import",
  "export",
  "fetch",
  "Bun",
  "Deno",
  "child_process",
  "new",
  "constructor",
  "__proto__",
  "prototype",
  "this",
  "arguments",
  "function",
  "class",
  "with",
  "delete",
  "yield",
  "throw",
] as const;
const FORBIDDEN_CODE_TOKEN = new RegExp(`\\b(?:${FORBIDDEN_CODE_WORDS.join("|")})\\b`);
const FORBIDDEN_SYNTAX = /(?:=>|\?\.|(?:[A-Za-z0-9_$)\]]|\?\.)\s*\[)/;

/**
 * Strips single- and double-quoted string literals to `""` so words inside tool arguments don't
 * cause false positives, failing closed (`null`) on comments, backticks, regex/division slashes,
 * backslash Unicode escapes outside strings, or unterminated strings.
 */
function codeSkeleton(code: string): string | null {
  let out = "";
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === "`" || ch === "/" || ch === "\\") return null;
    if ((ch === "<" && code.startsWith("<!--", i)) || (ch === "-" && code.startsWith("-->", i))) {
      return null;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let closed = false;
      while (i < code.length) {
        const cur = code[i];
        if (cur === "\\") {
          if (i + 1 >= code.length) return null;
          i += 2;
          continue;
        }
        if (cur === "\n" || cur === "\r") return null;
        if (cur === quote) {
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) return null;
      out += '""';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Whether an unasked OpenCode tool call is purely a known Tool on IncarnaMind's own MCP server
 * (either a direct `incarnamind_note` tool or an `execute` code-mode call whose every call
 * expression is `tools.<server>.<knownTool>(...)` with no other calls, comments, backticks,
 * dynamic access or globals), so IncarnaMind's own step list doesn't duplicate it as a raw
 * `execute` step. Fails closed (`false`) on any mixed or arbitrary JS.
 */
export function isOnlyOurOpenCodeServer(
  toolCall: Record<string, unknown>,
  server: string,
): boolean {
  if (directOurOpenCodeTool(toolCall, server) !== null) return true;
  const name = toolNameOf(toolCall);
  const title = text(toolCall.title);
  if (name !== "execute" && !(name === "" && title === "execute")) return false;
  const code = text(object(toolCall.rawInput).code);
  if (code === "") return false;
  const skeleton = codeSkeleton(code);
  if (skeleton === null) return false;
  if (FORBIDDEN_CODE_TOKEN.test(skeleton) || FORBIDDEN_SYNTAX.test(skeleton)) return false;

  const allowedParens = new Set<number>();
  let matched = 0;
  for (const hit of skeleton.matchAll(/\btools\b/g)) {
    const at = hit.index;
    if (at === undefined) return false;
    if (skeleton.slice(0, at).trimEnd().endsWith(".")) return false;
    const call = /^tools\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_]+)\s*\(/.exec(skeleton.slice(at));
    if (!call) return false;
    const [, targetServer, targetTool] = call;
    if (targetServer !== server || !targetTool || !KNOWN_AGENT_TOOLS.has(targetTool)) return false;
    allowedParens.add(at + call[0].length - 1);
    matched += 1;
  }
  if (matched === 0) return false;
  for (let i = 0; i < skeleton.length; i++) {
    if (skeleton[i] === "(" && !allowedParens.has(i)) return false;
  }
  return true;
}

function firstLocationPath(toolCall: Record<string, unknown>): string {
  return locationPathsOf(toolCall)[0] ?? "";
}

/**
 * Surfaces extra paths listed in `toolCall.locations` (such as a move/rename patch's source path
 * when `content` carries only the destination diff) so every touched path appears on the card and
 * is checked for agent steering (#3653).
 */
function withExtraLocations(
  action: NoteAction,
  toolCall: Record<string, unknown>,
  coveredPaths: readonly string[],
  places: Places,
  steering: Steering,
): NoteAction {
  const cwd = places.folders[0] ?? "";
  const seen = new Set(coveredPaths.map((each) => resolve(cwd, each)));
  const extras: string[] = [];
  for (const path of locationPathsOf(toolCall)) {
    const resolved = resolve(cwd, path);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    extras.push(path);
  }
  if (extras.length === 0) return action;
  const extraPlaces = extras.map((each) => placeOf(each, places));
  const extraMarks = extras.map((each) => steering.mark(each, cwd));
  const steers = action.steers ?? extraMarks.find((each) => each.steers)?.steers;
  const unsure = action.unsure === true || extraMarks.some((each) => each.unsure === true);
  return {
    ...action,
    kind: "change",
    value: [...extraPlaces.map((each) => each.value), action.value].join("\n"),
    inFolder: action.inFolder === true && extraPlaces.every((each) => each.inFolder === true),
    ...(steers && { steers }),
    ...(unsure && { unsure: true }),
  };
}

function singleDiffAction(diff: AcpDiffEntry, places: Places, steering: Steering): NoteAction {
  const cwd = places.folders[0] ?? "";
  if (diff.oldText === null) return fileWriteAction(diff.path, diff.newText, places, steering);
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

const explicitCommandOf = (input: Record<string, unknown>) =>
  text(input.command) || text(input.cmd) || text(input.CommandLine);

const explicitFilePathOf = (toolCall: Record<string, unknown>, input: Record<string, unknown>) =>
  text(input.path) ||
  text(input.filePath) ||
  text(input.filepath) ||
  text(input.file_path) ||
  text(input.dir_path) ||
  text(input.target_file) ||
  text(input.targetFile) ||
  text(input.parentDir) ||
  firstLocationPath(toolCall);

function fileToolAction(
  name: string,
  toolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
): NoteAction | null {
  const input = object(toolCall.rawInput);
  const diffs = diffsOf(toolCall);
  if (diffs.length === 1 && diffs[0]) {
    return withExtraLocations(
      singleDiffAction(diffs[0], places, steering),
      toolCall,
      [diffs[0].path],
      places,
      steering,
    );
  }
  if (diffs.length > 1) {
    const actions = diffs.map((diff) => singleDiffAction(diff, places, steering));
    const steers = actions.find((each) => each.steers)?.steers;
    const body = (action: NoteAction) =>
      action.change ?? (action.content ?? "").replace(/\n$/, "").replace(/^/gm, "+ ");
    return withExtraLocations(
      {
        kind: actions.every((each) => each.kind === "write") ? "write" : "change",
        value: actions.map((each) => each.value).join("\n"),
        inFolder: actions.every((each) => each.inFolder === true),
        size: {
          kind: "changes",
          count: actions.reduce((sum, each) => sum + (each.size?.count ?? 0), 0),
        },
        change: actions.map((each) => `${each.value}\n${body(each)}`).join("\n…\n"),
        ...(steers && { steers }),
        ...(actions.some((each) => each.unsure) && { unsure: true }),
      },
      toolCall,
      diffs.map((each) => each.path),
      places,
      steering,
    );
  }
  const path = explicitFilePathOf(toolCall, input);
  if (path === "") return null;
  const cwd = places.folders[0] ?? "";
  const marked = steering.mark(path, cwd);
  const content = typeof input.content === "string" ? input.content : null;
  if (name === "write" || (content !== null && name !== "edit")) {
    return content !== null
      ? fileWriteAction(path, content, places, steering)
      : { kind: "write", ...placeOf(path, places), ...marked };
  }
  const from =
    typeof input.oldString === "string"
      ? input.oldString
      : typeof input.old_string === "string"
        ? input.old_string
        : null;
  const to =
    typeof input.newString === "string"
      ? input.newString
      : typeof input.new_string === "string"
        ? input.new_string
        : null;
  if (from !== null || to !== null) {
    const oldVal = from ?? "";
    const newVal = to ?? "";
    const everywhere = input.replaceAll === true || input.replace_all === true;
    return {
      kind: "change",
      ...placeOf(path, places),
      ...marked,
      size: everywhere
        ? { kind: "everywhere", count: 0 }
        : { kind: "changes", count: Math.max(lines(oldVal), lines(newVal)) },
      change: changeOf([{ from: oldVal, to: newVal }]),
    };
  }
  return { kind: "change", ...placeOf(path, places), ...marked };
}

function mcpToolName(name: string, ourServer: string): { server: string; tool: string } | null {
  if (name.startsWith("mcp__")) {
    const rest = name.slice("mcp__".length);
    const at = rest.indexOf("__");
    return at > 0 && at + 2 < rest.length
      ? { server: rest.slice(0, at), tool: rest.slice(at + 2) }
      : null;
  }
  if (BUILTIN_TOOL_NAMES.has(name) || name === "external_directory") return null;
  for (const sep of [":", ".", "_"]) {
    if (name.startsWith(`${ourServer}${sep}`) && name.length > ourServer.length + 1) {
      return { server: ourServer, tool: name.slice(ourServer.length + 1) };
    }
  }
  for (const sep of [":", ".", "_"]) {
    const at = name.indexOf(sep);
    if (at > 0 && at + 1 < name.length) {
      return { server: name.slice(0, at), tool: name.slice(at + 1) };
    }
  }
  return null;
}

const inputEntriesOf = (input: Record<string, unknown>) =>
  Object.entries(input).map(([key, value]) => ({
    name: key,
    value: typeof value === "string" ? value : JSON.stringify(value),
  }));

function hasWriteOrCommandFields(
  toolCall: Record<string, unknown>,
  input: Record<string, unknown>,
): boolean {
  return (
    diffsOf(toolCall).length > 0 ||
    typeof input.content === "string" ||
    typeof input.oldString === "string" ||
    typeof input.old_string === "string" ||
    typeof input.newString === "string" ||
    typeof input.new_string === "string" ||
    typeof input.patchText === "string" ||
    typeof input.patch === "string" ||
    Array.isArray(input.edits) ||
    typeof input.command === "string"
  );
}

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

/**
 * Maps an OpenCode ACP tool call to a `NoteAction` for the conversation step list or card.
 * `forCard`: returns `null` when essential fields are missing so an unreadable card is refused.
 */
export function actionOfOpenCodeTool(
  toolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
  server: string,
  { forCard = false, isQuestion = false }: { forCard?: boolean; isQuestion?: boolean } = {},
): NoteAction | null {
  const name = toolNameOf(toolCall);
  const title = text(toolCall.title);
  const kind = text(toolCall.kind);
  const input = object(toolCall.rawInput);
  const directOwn = directOurOpenCodeTool(toolCall, server);
  const rawMcp = directOwn === null ? mcpToolName(name, server) : null;

  // An identified tool of another MCP server always keeps its server card with the whole input
  // (never misread as a local file card when it takes a `path` parameter).
  if (rawMcp && rawMcp.server !== server) {
    return {
      kind: "tool",
      value: rawMcp.tool,
      server: rawMcp.server,
      input: inputEntriesOf(input),
    };
  }

  if (
    (name === "execute" ||
      title === "execute" ||
      (forCard && directOwn === null && kind === "other")) &&
    typeof input.code === "string"
  ) {
    const code = input.code;
    if (code === "") return null;
    const description = text(input.description).trim();
    return attachCommandDiff(
      {
        kind: "command",
        value: code,
        ...steering.commandMark(code),
        ...(description !== "" && { description }),
      },
      name,
      toolCall,
      places,
      steering,
    );
  }

  const explicitCommand = explicitCommandOf(input);
  if (
    name === "shell" ||
    name === "bash" ||
    kind === "execute" ||
    (forCard && explicitCommand !== "")
  ) {
    if (explicitCommand === "") return null;
    const cwd = text(input.workdir) || text(input.cwd);
    const elsewhere =
      cwd !== "" && !places.folders.some((folder) => resolve(folder) === resolve(cwd));
    const description = text(input.description).trim();
    return attachCommandDiff(
      {
        kind: "command",
        value: explicitCommand,
        ...(elsewhere && { folder: placeOf(cwd, places).value }),
        ...steering.commandMark(explicitCommand),
        ...(description !== "" && { description }),
        ...(input.background === true && { background: true }),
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
  if (forCard && directOwn !== null) {
    return { kind: "tool", value: directOwn, server, input: inputEntriesOf(input) };
  }

  // OpenCode 2.4.2 names an ask by its tool when one is attached; a standalone `external_directory`
  // ask carries no name or input, only kind "other" and its locations (or that title).
  const unattached = name === "" || name === "external_directory";
  const externalDirectory =
    name === "external_directory" ||
    (name === "" &&
      kind === "other" &&
      (title === "external_directory" || locationPathsOf(toolCall).length > 0));
  const filePath = explicitFilePathOf(toolCall, input);
  const hasEdit = hasWriteOrCommandFields(toolCall, input);

  if (
    name === "write" ||
    name === "edit" ||
    name === "patch" ||
    name === "apply_patch" ||
    ((kind === "edit" || kind === "delete" || kind === "move") &&
      (unattached || filePath !== "" || hasEdit)) ||
    (forCard && hasEdit && (diffsOf(toolCall).length > 0 || filePath !== ""))
  ) {
    return fileToolAction(
      name === "external_directory" ? "edit" : name,
      toolCall,
      places,
      steering,
    );
  }

  if (name === "webfetch" || kind === "fetch") {
    const url = text(input.url);
    let host = "";
    try {
      host = new URL(url).host;
    } catch {
      return null;
    }
    return host === "" ? null : { kind: "web", value: url, host };
  }

  if (name === "websearch" || name === "web_search") {
    const query = text(input.query);
    return query === "" ? null : { kind: "search", value: query };
  }

  const readByKind = unattached && !hasEdit;
  if (name === "read" || (kind === "read" && (readByKind || (forCard && filePath !== "")))) {
    return filePath === "" ? null : { kind: "read", ...placeOf(filePath, places) };
  }

  if (
    name === "glob" ||
    name === "grep" ||
    name === "list" ||
    name === "ls" ||
    (kind === "search" && (readByKind || (forCard && filePath !== "")))
  ) {
    const pattern = text(input.pattern) || text(input.query);
    const where = filePath === "" ? { value: "", inFolder: true } : placeOf(filePath, places);
    const value = [where.value, pattern]
      .filter((part) => part !== "")
      .join(where.value === "" ? "" : " ");
    return value === "" ? null : { kind: "read", value, inFolder: where.inFolder };
  }

  if (name === "skill") {
    const skill = text(input.name) || text(input.skill) || text(toolCall.title);
    return skill === "" ? null : { kind: "skill", value: skill };
  }

  if (externalDirectory || (forCard && filePath !== "")) {
    return fileToolAction("edit", toolCall, places, steering);
  }

  if (forCard && rawMcp) {
    return {
      kind: "tool",
      value: rawMcp.tool,
      server: rawMcp.server,
      input: inputEntriesOf(input),
    };
  }

  if (forCard) {
    const question = isQuestion || isQuestionAcpCall(toolCall);
    if (BUILTIN_TOOL_NAMES.has(name) && !question) return null;
    const label = question
      ? title || (QUESTION_TOOL_NAMES.has(name.toLowerCase()) ? "" : name)
      : name || title;
    if (label === "" && !question) return null;
    const content = Object.keys(input).length > 0 ? JSON.stringify(input, null, 2) : undefined;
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

export interface OpenCodeQuestion extends OwnAiAsk {
  answer(answer: NoteAnswer): Record<string, unknown>;
}

function optionIdOf(options: readonly Record<string, unknown>[], kind: string): string | null {
  const found = options.find((each) => each.kind === kind && text(each.optionId) !== "");
  return found ? text(found.optionId) : null;
}

/** OpenCode ACP's refusal payload for a permission request: `reject_once` if offered, else `cancelled`. */
export function refusalOfOpenCode(params: Record<string, unknown>): Record<string, unknown> {
  const options = Array.isArray(params.options) ? params.options.map(object) : [];
  const rejectId = optionIdOf(options, "reject_once");
  return rejectId
    ? { outcome: { outcome: "selected", optionId: rejectId } }
    : { outcome: { outcome: "cancelled" } };
}

/** OpenCode ACP's plain `allow_once` payload for a direct IncarnaMind tool call; null if absent. */
export function allowOnceOfOpenCode(
  params: Record<string, unknown>,
): Record<string, unknown> | null {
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
 * Builds the card question for an OpenCode ACP `session/request_permission` request, passing every
 * option OpenCode offers through verbatim in its own order (#4049). Fails closed when options are
 * invalid, no allow option is offered, or the tool has no identifiable name/title or required fields.
 */
export function questionOfOpenCode(
  params: Record<string, unknown>,
  mergedToolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
  server: string,
): OpenCodeQuestion | null {
  const options = offeredOptionsOfAcp(params);
  if (!options) return null;
  const action = actionOfOpenCodeTool(mergedToolCall, places, steering, server, {
    forCard: true,
    isQuestion: isQuestionAcpCall(mergedToolCall, text(params.kind)),
  });
  if (!action) return null;
  const scoped = withLastingScopes(options, "opencode", action);
  const step = text(mergedToolCall.toolCallId) || null;
  return {
    step,
    action,
    suggested: [],
    options: scoped,
    answer: (given) => answerOfferedOption(scoped, given),
  };
}

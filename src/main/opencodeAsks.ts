/**
 * What the User's own OpenCode does and asks in a Note's conversation (#3653), read from its ACP
 * `session/update` tool calls and `session/request_permission` prompts. Offers Deny and Allow once
 * only (omitting opaque `allow_always`, which sends no pattern or scope), and maps code-mode
 * `execute` asks to the full untruncated `code`.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { OwnAiAsk } from "../core/adapters";
import type { NoteAction, NoteAnswer } from "../core/api";
import { object } from "./agentCommand";
import { type agentSteering, elsewhereOnWindows, leadsTo, type Places, placeOf } from "./ownPlaces";

const text = (value: unknown) => (typeof value === "string" ? value : "");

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
    if (key === "rawInput") {
      const next = nonEmptyObject(value);
      if (next) merged.rawInput = next;
    } else if (key === "content" || key === "locations") {
      if (Array.isArray(value) && value.length > 0) merged[key] = value;
    } else if (typeof value === "string") {
      if (value !== "") merged[key] = value;
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

/** Whether a direct tool name belongs to IncarnaMind's own run server (`incarnamind_note`). */
export function isDirectOurOpenCodeServer(
  toolCall: Record<string, unknown>,
  server: string,
): boolean {
  const name = text(toolCall.name);
  if (name === "") return false;
  return (
    name === server ||
    name.startsWith(`${server}_`) ||
    name.startsWith(`${server}.`) ||
    name.startsWith(`${server}:`) ||
    name.startsWith(`mcp__${server}__`)
  );
}

const DYNAMIC_TOOLS_ACCESS = /\btools\s*\[\s*(?!["'][A-Za-z0-9_-]+["']\s*\])/;
const NON_MCP_SIDE_EFFECT = /\b(?:require|import|fetch|Bun|Deno|process|child_process)\b/;

/**
 * Whether an unasked OpenCode tool call is purely IncarnaMind's own MCP server (either a direct
 * `incarnamind_note` tool or an `execute` code-mode call invoking only `tools.<server>.*`), so
 * IncarnaMind's own step list doesn't duplicate it as a raw `execute` step.
 */
export function isOnlyOurOpenCodeServer(
  toolCall: Record<string, unknown>,
  server: string,
): boolean {
  if (isDirectOurOpenCodeServer(toolCall, server)) return true;
  if (text(toolCall.name) !== "execute") return false;
  const code = text(object(toolCall.rawInput).code);
  if (code === "" || DYNAMIC_TOOLS_ACCESS.test(code) || NON_MCP_SIDE_EFFECT.test(code)) {
    return false;
  }
  const refs = [
    ...code.matchAll(/\btools(?:\.([A-Za-z0-9_-]+)|\[\s*["']([A-Za-z0-9_-]+)["']\s*\])/g),
  ].map((match) => match[1] ?? match[2] ?? "");
  return refs.length > 0 && refs.every((ref) => ref === server);
}

function firstLocationPath(toolCall: Record<string, unknown>): string {
  const locations = Array.isArray(toolCall.locations) ? toolCall.locations : [];
  for (const each of locations) {
    const path = text(object(each).path);
    if (path !== "") return path;
  }
  return "";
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

function fileToolAction(
  name: string,
  toolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
): NoteAction | null {
  const input = object(toolCall.rawInput);
  const diffs = diffsOf(toolCall);
  if (diffs.length === 1 && diffs[0]) {
    return singleDiffAction(diffs[0], places, steering);
  }
  if (diffs.length > 1) {
    const actions = diffs.map((diff) => singleDiffAction(diff, places, steering));
    const steers = actions.find((each) => each.steers)?.steers;
    const body = (action: NoteAction) =>
      action.change ?? (action.content ?? "").replace(/\n$/, "").replace(/^/gm, "+ ");
    return {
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
    };
  }
  const path =
    text(input.path) ||
    text(input.filePath) ||
    text(input.file_path) ||
    firstLocationPath(toolCall);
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

function mcpToolName(name: string): { server: string; tool: string } | null {
  if (!name.startsWith("mcp__")) return null;
  const rest = name.slice("mcp__".length);
  const at = rest.indexOf("__");
  return at > 0 ? { server: rest.slice(0, at), tool: rest.slice(at + 2) } : null;
}

/**
 * Maps an OpenCode ACP tool call to a `NoteAction` for the conversation step list or card.
 * `forCard`: returns `null` when essential fields are missing so an unreadable card is refused.
 */
export function actionOfOpenCodeTool(
  toolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
  server: string,
  { forCard = false }: { forCard?: boolean } = {},
): NoteAction | null {
  const name = text(toolCall.name);
  const kind = text(toolCall.kind);
  const input = object(toolCall.rawInput);

  if (name === "execute") {
    const code = text(input.code);
    if (code === "") return null;
    const description = text(input.description).trim();
    return {
      kind: "command",
      value: code,
      ...steering.commandMark(code),
      ...(description !== "" && { description }),
    };
  }

  if (
    name === "shell" ||
    name === "bash" ||
    (kind === "execute" && typeof input.command === "string")
  ) {
    const command = text(input.command);
    if (command === "") return null;
    const cwd = text(input.workdir) || text(input.cwd);
    const elsewhere =
      cwd !== "" && !places.folders.some((folder) => resolve(folder) === resolve(cwd));
    const description = text(input.description).trim();
    return {
      kind: "command",
      value: command,
      ...(elsewhere && { folder: placeOf(cwd, places).value }),
      ...steering.commandMark(command),
      ...(description !== "" && { description }),
    };
  }

  if (
    name === "write" ||
    name === "edit" ||
    name === "patch" ||
    name === "apply_patch" ||
    kind === "edit"
  ) {
    return fileToolAction(name, toolCall, places, steering);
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

  if (name === "read" || kind === "read") {
    const path =
      text(input.path) ||
      text(input.filePath) ||
      text(input.file_path) ||
      firstLocationPath(toolCall);
    return path === "" ? null : { kind: "read", ...placeOf(path, places) };
  }

  if (name === "glob" || name === "grep" || name === "list" || name === "ls") {
    const path = text(input.path) || firstLocationPath(toolCall);
    const pattern = text(input.pattern) || text(input.query);
    const where = path === "" ? { value: "", inFolder: true } : placeOf(path, places);
    const value = [where.value, pattern]
      .filter((part) => part !== "")
      .join(where.value === "" ? "" : " ");
    return value === "" ? null : { kind: "read", value, inFolder: where.inFolder };
  }

  if (name === "skill") {
    const skill = text(input.name) || text(input.skill) || text(toolCall.title);
    return skill === "" ? null : { kind: "skill", value: skill };
  }

  const mcp = mcpToolName(name);
  if (mcp && mcp.server !== server) {
    return {
      kind: "tool",
      value: mcp.tool,
      server: mcp.server,
      input: Object.entries(input).map(([key, value]) => ({
        name: key,
        value: typeof value === "string" ? value : JSON.stringify(value),
      })),
    };
  }

  if (forCard) return null;
  const fallback = name || text(toolCall.title);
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

/** OpenCode ACP's `allow_once` payload for a direct IncarnaMind tool call; null if absent. */
export function allowOnceOfOpenCode(
  params: Record<string, unknown>,
): Record<string, unknown> | null {
  const options = Array.isArray(params.options) ? params.options.map(object) : [];
  const allowId = optionIdOf(options, "allow_once");
  return allowId ? { outcome: { outcome: "selected", optionId: allowId } } : null;
}

/**
 * Builds the card question for an OpenCode ACP `session/request_permission` request. Omits
 * `allow_always` completely (OpenCode sends no rule pattern or scope and writes a global rule
 * to `opencode.db`), offering Deny and Allow once only.
 */
export function questionOfOpenCode(
  params: Record<string, unknown>,
  mergedToolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
  server: string,
): OpenCodeQuestion | null {
  const options = Array.isArray(params.options) ? params.options.map(object) : [];
  const allowId = optionIdOf(options, "allow_once");
  if (!allowId) return null;
  const rejectId = optionIdOf(options, "reject_once");
  const action = actionOfOpenCodeTool(mergedToolCall, places, steering, server, { forCard: true });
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

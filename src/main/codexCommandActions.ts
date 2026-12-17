/**
 * Maps a Codex `commandExecution` item's parsed `commandActions` to the same file-read / search /
 * list `NoteAction` steps that Claude Code and OpenCode produce on the conversation-files path
 * (#4392). Returns null whenever the command must stay a plain `command` step (mixed actions,
 * unparsed `unknown` actions, pipelines/redirections whose output is not the file, or no actions).
 */
import { statSync } from "node:fs";
import { resolve } from "node:path";
import type { NoteAction } from "../core/api";
import { object } from "./agentCommand";
import { commandOf } from "./codexAsks";
import { leadsTo, type Places, placeOf, within } from "./ownPlaces";
import { expandedPlaces, isConversationRoot, searchPlaceOf } from "./ownSearch";

const text = (value: unknown) => (typeof value === "string" ? value : "");

const PLAIN_READ_COMMANDS = new Set(["cat", "head", "tail", "nl", "wc"]);
const COMMAND_NAME = /^(?:\/(?:usr\/)?bin\/)?([a-z]+)$/;
const SAFE_SED_SCRIPT = /^[0-9,$;pq=\s]+$/;

export interface CodexMappedActions {
  actions: NoteAction[];
  search?: true;
}

/**
 * True when an unwrapped shell command contains a pipe, redirection, command substitution, or
 * background operator outside quotes (meaning its output may not be the raw file read).
 */
export function hasShellTransform(command: string): boolean {
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === "`" || (ch === "$" && command[i + 1] === "(")) return true;
      continue;
    }
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "|" || ch === ">" || ch === "<" || ch === "`") return true;
    if (ch === "$" && command[i + 1] === "(") return true;
    if (ch === "&" && command[i + 1] !== "&" && command[i - 1] !== "&") return true;
  }
  return false;
}

function splitShellSegments(command: string): string[][] | null {
  const segments: string[][] = [];
  let words: string[] = [];
  let current = "";
  let hasWord = false;
  let quote: "'" | '"' | null = null;
  const finishWord = () => {
    if (!hasWord) return;
    words.push(current);
    current = "";
    hasWord = false;
  };
  const finishSegment = () => {
    finishWord();
    if (words.length === 0) return false;
    segments.push(words);
    words = [];
    return true;
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? "";
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") {
        if (i + 1 >= command.length) return null;
        current += command[i + 1] ?? "";
        i += 1;
        continue;
      }
      if (ch === '"') quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasWord = true;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= command.length) return null;
      current += command[i + 1] ?? "";
      hasWord = true;
      i += 1;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "{" || ch === "}" || ch === "\n" || ch === "\r") {
      return null;
    }
    if (ch === ";") {
      if (!finishSegment()) return null;
      continue;
    }
    if ((ch === "&" && command[i + 1] === "&") || (ch === "|" && command[i + 1] === "|")) {
      if (!finishSegment()) return null;
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t") {
      finishWord();
      continue;
    }
    current += ch;
    hasWord = true;
  }
  if (quote !== null) return null;
  if (!finishSegment()) return null;
  return segments;
}

function isReadOnlySed(args: readonly string[]): boolean {
  let quiet = false;
  let endOptions = false;
  const scripts: string[] = [];
  let files = 0;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (!endOptions && arg === "--") {
      endOptions = true;
      continue;
    }
    if (!endOptions && arg.startsWith("-") && arg.length > 1) {
      if (arg === "-n" || arg === "--quiet" || arg === "--silent") {
        quiet = true;
        continue;
      }
      if (arg === "-E" || arg === "-r" || arg === "--regexp-extended") {
        continue;
      }
      if (arg === "-e" || arg === "--expression") {
        const script = args[i + 1];
        if (script === undefined) return false;
        scripts.push(script);
        i += 1;
        continue;
      }
      if (arg.startsWith("--expression=")) {
        scripts.push(arg.slice("--expression=".length));
        continue;
      }
      return false;
    }
    if (scripts.length === 0) scripts.push(arg);
    else files += 1;
  }
  return (
    quiet &&
    files > 0 &&
    scripts.length > 0 &&
    scripts.every((script) => script.trim() !== "" && SAFE_SED_SCRIPT.test(script))
  );
}

function isReadOnlySegment(words: readonly string[]): boolean {
  if (words.length < 2) return false;
  const prog = COMMAND_NAME.exec(words[0] ?? "")?.[1];
  if (!prog) return false;
  if (prog === "sed") return isReadOnlySed(words.slice(1));
  return PLAIN_READ_COMMANDS.has(prog);
}

/** True only when every command segment is in the read-only allowlist (cat, head, tail, nl, wc, sed -n). */
export function isReadOnlyCommand(command: string): boolean {
  if (command.trim() === "" || hasShellTransform(command)) return false;
  const segments = splitShellSegments(command);
  return segments?.every(isReadOnlySegment) ?? false;
}

function resolvedPlace(
  rawPath: string,
  cmdCwd: string,
  places: Places,
): { value: string; inFolder: boolean; real: string | null } {
  const whole = resolve(cmdCwd, rawPath);
  const insideRaw = places.folders.some((folder) => within(folder, whole) !== null);
  const real = leadsTo(whole);
  if (insideRaw) {
    if (real === null) {
      return { value: placeOf(whole, places).value, inFolder: false, real: null };
    }
    // Follow symlinks so a link inside `library/` pointing outside `library/` (even to another
    // file in the same conversation folder) resolves to its real target, never its link name.
    return { ...placeOf(real, places), real };
  }
  return { ...placeOf(whole, places), real };
}

function isFileOnDisk(real: string | null): boolean {
  if (real === null) return false;
  try {
    return statSync(real).isFile();
  } catch {
    return false;
  }
}

/**
 * Returns mapped `NoteAction` steps for a Codex `commandExecution` on the files path, or null when
 * the item must stay a plain `command` step.
 */
export function codexCommandActionsOf(
  item: Record<string, unknown>,
  places: Places,
): CodexMappedActions | null {
  const rawActions = Array.isArray(item.commandActions) ? item.commandActions.map(object) : [];
  if (rawActions.length === 0) return null;

  const command = commandOf(text(item.command));
  if (hasShellTransform(command)) return null;

  const firstType = text(rawActions[0]?.type);
  if (firstType !== "read" && firstType !== "search" && firstType !== "listFiles") return null;
  for (const action of rawActions) {
    if (text(action.type) !== firstType) return null;
    if (hasShellTransform(text(action.command))) return null;
  }

  const expanded = expandedPlaces(places);
  const cmdCwd = text(item.cwd) || expanded.folders[0] || "";
  const actions: NoteAction[] = [];
  const seen = new Set<string>();
  const pushUnique = (action: NoteAction) => {
    const key = `${action.kind}\u0000${action.inFolder ? "1" : "0"}\u0000${action.value}`;
    if (seen.has(key)) return;
    seen.add(key);
    actions.push(action);
  };

  if (firstType === "read") {
    if (!isReadOnlyCommand(command)) return null;
    for (const action of rawActions) {
      const actionCommand = commandOf(text(action.command));
      if (actionCommand !== "" && !isReadOnlyCommand(actionCommand)) return null;
      const rawPath = text(action.path);
      if (rawPath === "") return null;
      const whole = resolve(cmdCwd, rawPath);
      if (isConversationRoot(whole, expanded)) return null;
      const place = resolvedPlace(rawPath, cmdCwd, expanded);
      pushUnique({ kind: "read", value: place.value, inFolder: place.inFolder });
    }
    return actions.length > 0 ? { actions } : null;
  }

  if (firstType === "search") {
    for (const action of rawActions) {
      const rawPath = text(action.path);
      if (rawPath === "" && cmdCwd === "") return null;
      const targetPath = rawPath === "" ? "." : rawPath;
      const query = text(action.query);
      const where = searchPlaceOf(targetPath, expanded, cmdCwd);
      const value = [where.value, query]
        .filter((part) => part !== "")
        .join(where.value === "" ? "" : " ");
      const display = value === "" && where.isRoot ? "." : value;
      if (display === "") return null;
      pushUnique({ kind: "read", value: display, inFolder: where.inFolder });
    }
    return actions.length > 0 ? { actions, search: true } : null;
  }

  for (const action of rawActions) {
    const rawPath = text(action.path);
    if (rawPath === "" && cmdCwd === "") return null;
    const targetPath = rawPath === "" ? "." : rawPath;
    const where = searchPlaceOf(targetPath, expanded, cmdCwd);
    if (where.isRoot) {
      pushUnique({ kind: "read", value: ".", inFolder: true });
      continue;
    }
    if (isFileOnDisk(where.real)) return null;
    pushUnique({ kind: "read", value: where.value, inFolder: where.inFolder });
  }
  return actions.length > 0 ? { actions, search: true } : null;
}

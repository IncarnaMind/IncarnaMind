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
import { leadsTo, type Places, pathKey, placeOf, realOf, within } from "./ownPlaces";

const text = (value: unknown) => (typeof value === "string" ? value : "");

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

function expandedPlaces(places: Places): Places {
  const folders = [
    ...new Set(
      places.folders.flatMap((folder) => {
        const resolved = resolve(folder);
        const real = realOf(resolved);
        return real && real !== resolved ? [resolved, real] : [resolved];
      }),
    ),
  ];
  return { ...places, folders };
}

function isConversationRoot(whole: string, places: Places): boolean {
  const realWhole = leadsTo(whole);
  return places.folders.some((folder) => {
    if (pathKey(folder) === pathKey(whole)) return true;
    return realWhole !== null && pathKey(folder) === pathKey(realWhole);
  });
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
): NoteAction[] | null {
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
    for (const action of rawActions) {
      const rawPath = text(action.path);
      if (rawPath === "") return null;
      const whole = resolve(cmdCwd, rawPath);
      if (isConversationRoot(whole, expanded)) return null;
      const place = resolvedPlace(rawPath, cmdCwd, expanded);
      pushUnique({ kind: "read", value: place.value, inFolder: place.inFolder });
    }
    return actions.length > 0 ? actions : null;
  }

  if (firstType === "search") {
    for (const action of rawActions) {
      const rawPath = text(action.path);
      if (rawPath === "" && cmdCwd === "") return null;
      const targetPath = rawPath === "" ? "." : rawPath;
      const query = text(action.query);
      const where = isConversationRoot(resolve(cmdCwd, targetPath), expanded)
        ? { value: "", inFolder: true, real: null }
        : resolvedPlace(targetPath, cmdCwd, expanded);
      if (query === "" && isFileOnDisk(where.real)) return null;
      const value = [where.value, query]
        .filter((part) => part !== "")
        .join(where.value === "" ? "" : " ");
      if (value === "") return null;
      pushUnique({ kind: "read", value, inFolder: where.inFolder });
    }
    return actions.length > 0 ? actions : null;
  }

  for (const action of rawActions) {
    const rawPath = text(action.path);
    if (rawPath === "" && cmdCwd === "") return null;
    const targetPath = rawPath === "" ? "." : rawPath;
    if (isConversationRoot(resolve(cmdCwd, targetPath), expanded)) {
      pushUnique({ kind: "read", value: ".", inFolder: true });
      continue;
    }
    const where = resolvedPlace(targetPath, cmdCwd, expanded);
    if (isFileOnDisk(where.real)) return null;
    pushUnique({ kind: "read", value: where.value, inFolder: where.inFolder });
  }
  return actions.length > 0 ? actions : null;
}

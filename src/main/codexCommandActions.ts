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
import {
  hasShellTransform,
  isReadOnlyCommand,
  isReadOnlyListCommand,
  isReadOnlySearchCommand,
  searchQueryOf,
} from "./codexReadOnlyCommand";
import { leadsTo, type Places, placeOf, within } from "./ownPlaces";
import { expandedPlaces, isConversationRoot, searchPlaceOf } from "./ownSearch";

export { hasShellTransform, isReadOnlyCommand };

const text = (value: unknown) => (typeof value === "string" ? value : "");

export interface CodexMappedActions {
  actions: NoteAction[];
  search?: true;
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
    if (!isReadOnlySearchCommand(command)) return null;
    for (const action of rawActions) {
      const actionCommand = commandOf(text(action.command));
      if (actionCommand !== "" && !isReadOnlySearchCommand(actionCommand)) return null;
      const rawPath = text(action.path);
      if (rawPath === "" && cmdCwd === "") return null;
      const targetPath = rawPath === "" ? "." : rawPath;
      const rawCmd = actionCommand || command;
      const query = text(action.query) || searchQueryOf(rawCmd, rawPath);
      const where = searchPlaceOf(targetPath, expanded, cmdCwd);
      const value = [where.value, query]
        .filter((part) => part !== "")
        .join(where.value === "" ? "" : " ");
      const display = value === "" && where.isRoot ? "." : value;
      if (display === "") return null;
      const resolvedPath = where.value !== "" ? where.value : where.isRoot ? "." : "";
      pushUnique({
        kind: "find",
        value: display,
        inFolder: where.inFolder,
        ...(where.inFolder && resolvedPath !== "" && { path: resolvedPath }),
        ...(where.inFolder && query !== "" && { query }),
        ...(where.inFolder && rawCmd !== "" && { command: rawCmd }),
      });
    }
    return actions.length > 0 ? { actions, search: true } : null;
  }

  if (!isReadOnlyListCommand(command)) return null;
  for (const action of rawActions) {
    const actionCommand = commandOf(text(action.command));
    if (actionCommand !== "" && !isReadOnlyListCommand(actionCommand)) return null;
    const rawPath = text(action.path);
    if (rawPath === "" && cmdCwd === "") return null;
    const targetPath = rawPath === "" ? "." : rawPath;
    const rawCmd = actionCommand || command;
    const where = searchPlaceOf(targetPath, expanded, cmdCwd);
    if (where.isRoot) {
      pushUnique({
        kind: "list",
        value: ".",
        inFolder: true,
        path: ".",
        ...(rawCmd !== "" && { command: rawCmd }),
      });
      continue;
    }
    if (isFileOnDisk(where.real)) return null;
    pushUnique({
      kind: "list",
      value: where.value,
      inFolder: where.inFolder,
      ...(where.inFolder && where.value !== "" && { path: where.value }),
      ...(where.inFolder && rawCmd !== "" && { command: rawCmd }),
    });
  }
  return actions.length > 0 ? { actions, search: true } : null;
}

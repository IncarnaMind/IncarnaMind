/**
 * Shared path resolution for file search and folder listing tools across Claude Code, OpenCode,
 * ACP CLIs, and Codex (#4392): only the folder or file a search is pointed at names a place,
 * never its pattern, and the conversation root itself stays inside the folder (`inFolder: true`).
 */
import { resolve } from "node:path";
import type { NoteAction } from "../core/api";
import { leadsTo, type Places, pathKey, placeOf, realOf, within } from "./ownPlaces";

export function expandedPlaces(places: Places): Places {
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

export function isConversationRoot(whole: string, places: Places): boolean {
  const realWhole = leadsTo(whole);
  return places.folders.some((folder) => {
    if (pathKey(folder) === pathKey(whole)) return true;
    return realWhole !== null && pathKey(folder) === pathKey(realWhole);
  });
}

/**
 * Resolves the folder or file a search or listing tool is pointed at (never its pattern).
 * An empty path or the conversation root itself stays inside the folder (`inFolder: true`).
 */
export function searchPlaceOf(
  path: string,
  places: Places,
  cwd = places.folders[0] ?? "",
): { value: string; inFolder: boolean; isRoot: boolean; real: string | null } {
  if (path === "") return { value: "", inFolder: true, isRoot: false, real: null };
  const expanded = expandedPlaces(places);
  const whole = resolve(cwd, path);
  const real = leadsTo(whole);
  if (isConversationRoot(whole, expanded)) {
    return { value: "", inFolder: true, isRoot: true, real };
  }
  const insideRaw = expanded.folders.some((folder) => within(folder, whole) !== null);
  if (insideRaw) {
    if (real === null) {
      return { value: placeOf(whole, expanded).value, inFolder: false, isRoot: false, real: null };
    }
    return { ...placeOf(real, expanded), isRoot: false, real };
  }
  return { ...placeOf(whole, expanded), isRoot: false, real };
}

export function searchActionOf(
  path: string,
  pattern: string,
  places: Places,
  cwd?: string,
  kind: "find" | "list" = "find",
): NoteAction | null {
  const where = searchPlaceOf(path, places, cwd);
  const value = [where.value, pattern]
    .filter((part) => part !== "")
    .join(where.value === "" ? "" : " ");
  const display = value === "" && where.isRoot ? "." : value;
  if (display === "") return null;
  const targetPath = where.value !== "" ? where.value : where.isRoot ? "." : "";
  const query = kind === "list" ? "" : pattern.trim();
  return {
    kind,
    value: display,
    inFolder: where.inFolder,
    ...(where.inFolder && targetPath !== "" && { path: targetPath }),
    ...(where.inFolder && query !== "" && { query }),
  };
}

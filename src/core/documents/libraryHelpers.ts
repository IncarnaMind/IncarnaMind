import type { LinkedFolderLayout } from "../api";
import { isInside, parentOf } from "./files";

/** A folder is laid out flat when this share of its folders with files hold exactly one. */
const FLAT_SHARE = 0.9;
/**
 * …and there are at least this many such folders: a big, Zotero-like
 * library. A small one keeps its folders, which the User made on purpose.
 */
const FLAT_MIN_FOLDERS = 20;

/**
 * The layout a Linked folder gets: flat when nearly every folder in it that
 * holds supported files holds exactly one, as in Zotero's storage folder
 * (storage/<KEY>/paper.pdf). Takes the files' paths relative to it.
 */
export function suggestLayout(relatives: Iterable<string>): LinkedFolderLayout {
  const perFolder = new Map<string, number>();
  for (const relative of relatives) {
    const parent = parentOf(relative);
    if (parent !== "") perFolder.set(parent, (perFolder.get(parent) ?? 0) + 1);
  }
  if (perFolder.size < FLAT_MIN_FOLDERS) return "tree";
  const single = [...perFolder.values()].filter((count) => count === 1).length;
  return single / perFolder.size >= FLAT_SHARE ? "flat" : "tree";
}

/** The paths not inside another of them. */
export function topmostPaths(paths: string[]): string[] {
  const sorted = [...new Set(paths)].sort((a, b) => a.length - b.length);
  const kept: string[] = [];
  for (const path of sorted) if (!kept.some((each) => isInside(each, path))) kept.push(path);
  return kept;
}

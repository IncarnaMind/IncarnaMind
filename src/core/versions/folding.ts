import type { ItemVersion } from "./types";

/**
 * One visible row in the version list, optionally carrying older unnamed autosaves that fold
 * directly underneath it (`folded`, newest first).
 */
export interface FoldedVersionRow {
  version: ItemVersion;
  folded: ItemVersion[];
}

/**
 * Groups consecutive unnamed user autosaves (`autosave: true`) in a newest-first list into
 * foldable runs. Never modifies the input array or any stored checkpoint:
 * - Each AI change, assistant change, export save, restore, or named version is its own row.
 * - A run of unnamed autosaves (optionally headed by an unsaved current user-edits version)
 *   shows its newest entry as the top-level row, with the earlier saves in `folded`.
 */
export function foldAutosaves(newestFirst: readonly ItemVersion[]): FoldedVersionRow[] {
  const rows: FoldedVersionRow[] = [];
  let index = 0;
  while (index < newestFirst.length) {
    const head = newestFirst[index];
    if (!head) break;
    const canHostAutosaves =
      head.autosave || (head.current && head.actor.kind === "user" && head.name === null);
    if (!canHostAutosaves) {
      rows.push({ version: head, folded: [] });
      index++;
      continue;
    }
    const folded: ItemVersion[] = [];
    let next = index + 1;
    while (next < newestFirst.length) {
      const candidate = newestFirst[next];
      if (!candidate?.autosave) break;
      folded.push(candidate);
      next++;
    }
    rows.push({ version: head, folded });
    index = next;
  }
  return rows;
}

/**
 * Assigns sequential 1-based numbers to top-level (unfolded) rows of a newest-first list, leaving
 * folded autosaves with `number: null` so they don't inflate the visible version numbers.
 */
export function assignFoldedNumbers(newestFirst: readonly ItemVersion[]): ItemVersion[] {
  const rows = foldAutosaves(newestFirst);
  const total = rows.length;
  const numbered: ItemVersion[] = [];
  rows.forEach((row, index) => {
    const number = total - index;
    numbered.push({ ...row.version, number });
    for (const child of row.folded) {
      numbered.push({ ...child, number: null });
    }
  });
  return numbered;
}

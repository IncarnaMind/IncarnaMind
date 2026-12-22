import type { NodeJSON } from "../../shared/blockJson";
import { type Changes, replaced, wholly } from "./changes";
import { contentKey, LIST_BLOCKS, shellKey, TEXT_BLOCKS } from "./content";
import { alikeness, pairsOf, type Segment, segmentsOf } from "./diffAlign";
import { diffWords } from "./diffWords";

/** A stretch of draft 1 beside what became of it in draft 2, and how the redline shows the two. */
export interface Unit {
  before: NodeJSON[];
  after: NodeJSON[];
  shown: NodeJSON[];
  changed: boolean;
  /** Draft 1 is kept as plain text: only its words can come back, not how they looked. */
  wordsOnly?: true;
}

/** Shows `before` turned into `after`, marked no finer than it can be; null where only the whole can. */
type Fine = (before: NodeJSON, after: NodeJSON, changes: Changes) => NodeJSON | null;

function unitsOf(segments: readonly Segment[], changes: Changes, fine: Fine): Unit[] {
  const units: Unit[] = [];
  for (const segment of segments) {
    if (segment.kind === "equal") {
      units.push({
        before: segment.before,
        after: segment.nodes,
        shown: segment.nodes,
        changed: false,
      });
      continue;
    }
    const { removed, added } = segment;
    let old = 0;
    let now = 0;
    const alone = (oldTo: number, newTo: number) => {
      const gone = removed.slice(old, oldTo);
      const come = added.slice(now, newTo);
      [old, now] = [oldTo, newTo];
      if (gone.length + come.length === 0) return;
      const shown = [...wholly(gone, "delete", changes), ...wholly(come, "insert", changes)];
      units.push({ before: gone, after: come, shown, changed: true });
    };
    for (const [left, right] of pairsOf(removed, added)) {
      alone(left, right);
      const [was, is] = [removed[left] as NodeJSON, added[right] as NodeJSON];
      [old, now] = [left + 1, right + 1];
      const shown = contentKey(was) === contentKey(is) ? is : fine(was, is, changes);
      units.push({
        before: [was],
        after: [is],
        shown: shown ? [shown] : replaced([was], [is], changes),
        changed: shown !== is,
      });
    }
    alone(removed.length, added.length);
  }
  return units;
}

const diffInside = (before: NodeJSON, after: NodeJSON, changes: Changes, fine: Fine): NodeJSON => ({
  ...after,
  content: unitsOf(segmentsOf(before.content ?? [], after.content ?? []), changes, fine).flatMap(
    (unit) => unit.shown,
  ),
});

const fineItem: Fine = (before, after, changes) =>
  shellKey(before) === shellKey(after) ? diffInside(before, after, changes, fineBlock) : null;

const spansOf = (row: NodeJSON): string => JSON.stringify((row.content ?? []).map(shellKey));

const fineRow: Fine = (before, after, changes) => {
  if (shellKey(before) !== shellKey(after) || spansOf(before) !== spansOf(after)) return null;
  const was = before.content ?? [];
  return {
    ...after,
    content: (after.content ?? []).map((cell, at) => {
      const old = was[at];
      return !old || contentKey(old) === contentKey(cell)
        ? cell
        : diffInside(old, cell, changes, fineBlock);
    }),
  };
};

export const span = (cell: NodeJSON, name: "colspan" | "rowspan") =>
  Number(cell.attrs?.[name] ?? 1);

/** Whether its rows can come and go one by one: each as wide as the next, none held to another by a merged cell. */
export function rowsApart(table: NodeJSON): number | null {
  const widths = (table.content ?? []).map((row) => {
    const cells = row.content ?? [];
    return cells.some((cell) => span(cell, "rowspan") > 1)
      ? -1
      : cells.reduce((width, cell) => width + span(cell, "colspan"), 0);
  });
  const width = widths[0] ?? -1;
  return width > 0 && widths.every((each) => each === width) ? width : null;
}

const fineTable: Fine = (before, after, changes) => {
  if (shellKey(before) !== shellKey(after)) return null;
  const width = rowsApart(before);
  if (width !== null && width === rowsApart(after)) {
    return diffInside(before, after, changes, fineRow);
  }
  const [was, is] = [before.content ?? [], after.content ?? []];
  if (was.length !== is.length) return null;
  const rows: NodeJSON[] = [];
  for (const [at, row] of is.entries()) {
    const shown = fineRow(was[at] as NodeJSON, row, changes);
    if (!shown) return null;
    rows.push(shown);
  }
  return { ...after, content: rows };
};

function fineBlock(before: NodeJSON, after: NodeJSON, changes: Changes): NodeJSON | null {
  if (shellKey(before) !== shellKey(after)) return null;
  if (TEXT_BLOCKS.has(after.type)) {
    const alike = alikeness(before, after);
    const content = diffWords(before.content ?? [], after.content ?? [], changes, alike);
    return content && { ...after, content };
  }
  if (LIST_BLOCKS.has(after.type)) return diffInside(before, after, changes, fineItem);
  if (after.type === "table") return fineTable(before, after, changes);
  return null;
}

/**
 * Two drafts' Blocks in stretches, each shown as draft 2 has it with what changed marked: words
 * where only words differ, a list's items and a table's rows where only they do, and otherwise
 * the whole Block taken out and put in.
 */
export const diffBlocks = (
  before: readonly NodeJSON[],
  after: readonly NodeJSON[],
  changes: Changes,
): Unit[] => unitsOf(segmentsOf(before, after), changes, fineBlock);

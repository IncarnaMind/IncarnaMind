import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE } from "../core/api";
import { gridOf, readProposalAttribute } from "./proposals";
import { layoutGrid } from "./tableRows";

const xmlChildren = (el: Y.XmlElement) =>
  el.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);

/**
 * Moves full-width AI-inserted rows that Undo stranded inside a restored vertical merge (`rowspan`)
 * back outside the merge so every row keeps the table's uniform width and rejecting the AI row
 * preserves the merge (#5192).
 */
export function alignRestoredMerges(
  table: Y.XmlElement,
  restored: ReadonlySet<Y.XmlElement>,
): void {
  const rows = xmlChildren(table);
  if (rows.length < 3) return;
  const grid = gridOf(table);
  if (!grid.some((row) => row.cells.some((cell) => (cell.rowspan ?? 1) > 1))) return;
  const { widths } = layoutGrid(grid);
  if (new Set(widths).size <= 1) return;
  const targetWidth =
    widths[
      rows.findIndex(
        (row) => readProposalAttribute(row.getAttribute(PROPOSAL_ATTRIBUTE))?.kind !== "insert",
      )
    ] ?? 0;
  if (targetWidth <= 0) return;

  const active: { remaining: number; cols: number }[] = [];
  const deferred: number[] = [];
  const displaced = new Set<number>();
  const reordered: number[] = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] as Y.XmlElement;
    const rowGrid = grid[r] as (typeof grid)[number];
    const covered = active.reduce((sum, each) => sum + each.cols, 0);
    const own = rowGrid.cells.reduce((sum, cell) => sum + cell.span, 0);
    const isAiInsert =
      !restored.has(row) &&
      readProposalAttribute(row.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert";
    if (covered > 0 && isAiInsert && own === targetWidth) {
      deferred.push(r);
      displaced.add(r);
      continue;
    }
    reordered.push(r);
    for (let i = active.length - 1; i >= 0; i--) {
      const span = active[i] as { remaining: number; cols: number };
      if (--span.remaining <= 0) active.splice(i, 1);
    }
    for (const cell of rowGrid.cells) {
      if ((cell.rowspan ?? 1) > 1) {
        active.push({ remaining: (cell.rowspan ?? 1) - 1, cols: cell.span });
      }
    }
    if (active.length === 0 && deferred.length > 0) {
      reordered.push(...deferred);
      deferred.length = 0;
    }
  }
  if (deferred.length > 0) reordered.push(...deferred);
  if (displaced.size === 0 || reordered.every((idx, pos) => idx === pos)) return;
  const nextWidths = layoutGrid(reordered.map((idx) => grid[idx] as (typeof grid)[number])).widths;
  if (!nextWidths.every((w) => w === targetWidth)) return;

  // Move only the displaced AI-inserted rows so every non-displaced row keeps its Yjs item identity.
  // Clone before deleting: Yjs's `.clone()` on a deleted XmlElement produces an empty element.
  const clones = new Map<number, Y.XmlElement>();
  for (const idx of displaced) clones.set(idx, (rows[idx] as Y.XmlElement).clone());
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!displaced.has(i)) continue;
    const at = table.toArray().indexOf(rows[i] as Y.XmlElement);
    if (at >= 0) table.delete(at, 1);
  }
  for (let pos = 0; pos < reordered.length; pos++) {
    const idx = reordered[pos] as number;
    const cloned = clones.get(idx);
    if (!cloned) continue;
    const next = reordered.slice(pos + 1).find((each) => !displaced.has(each));
    const before = next === undefined ? -1 : table.toArray().indexOf(rows[next] as Y.XmlElement);
    table.insert(before >= 0 ? before : table.length, [cloned]);
  }
}

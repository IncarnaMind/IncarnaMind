import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE, type ProposalAttribute } from "../core/api";
import { gridOf } from "./proposals";
import { layoutGrid } from "./tableRows";

const xmlChildren = (el: Y.XmlElement) =>
  el.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);

const isCellInsert = (
  row: ProposalAttribute | null,
  cell: ProposalAttribute | null,
): cell is ProposalAttribute =>
  cell?.kind === "insert" && !(row?.id === cell.id && row.kind === "insert");

function emptyCell(tag: "tableHeader" | "tableCell", ref?: ProposalAttribute): Y.XmlElement {
  const cell = new Y.XmlElement(tag);
  const attrs = cell as unknown as Y.XmlElement<Record<string, object | number | string | null>>;
  attrs.setAttribute("colspan", 1);
  attrs.setAttribute("rowspan", 1);
  if (ref) attrs.setAttribute(PROPOSAL_ATTRIBUTE, { ...ref });
  cell.insert(0, [new Y.XmlElement("paragraph")]);
  return cell;
}

function insertEmptyAt(
  table: Y.XmlElement,
  r: number,
  rowEl: Y.XmlElement,
  col: number,
  ref?: ProposalAttribute,
) {
  const tag = xmlChildren(rowEl)[0]?.nodeName === "tableHeader" ? "tableHeader" : "tableCell";
  const at = (layoutGrid(gridOf(table)).starts[r] ?? []).findIndex((s) => s >= col);
  const before = at === -1 ? null : xmlChildren(rowEl)[at];
  rowEl.insert(before ? rowEl.toArray().indexOf(before) : rowEl.length, [emptyCell(tag, ref)]);
}

export const isNewUndoItem = (item: Y.Item | null, tr: Y.Transaction): boolean =>
  item !== null && item.id.clock >= (tr.beforeState.get(item.id.client) ?? 0);

/** Live cell indexes added to `row` during `tr`, or empty if any cell was deleted in `row`. */
export function addedCellIndexes(row: Y.XmlElement, tr: Y.Transaction): number[] {
  const added: number[] = [];
  let idx = 0;
  for (let item = row._start; item; item = item.right) {
    if (!(item.content instanceof Y.ContentType)) continue;
    if (item.deleted) {
      if (Y.isDeleted(tr.deleteSet, item.id)) return [];
      continue;
    }
    if (isNewUndoItem(item, tr)) added.push(idx);
    idx++;
  }
  return added;
}

/** Keeps table rows restored by Undo/Redo aligned with open or resolved suggested columns. */
export function alignRestoredRows(
  doc: Y.Doc,
  touched: ReadonlyMap<Y.XmlElement, Set<Y.XmlElement>>,
) {
  const live = [...touched].filter(
    ([table, rows]) => table.doc === doc && !table._item?.deleted && rows.size > 0,
  );
  if (live.length === 0) return;
  doc.transact(() => {
    for (const [table, restored] of live) {
      const rows = xmlChildren(table);
      const base = rows.flatMap((row, r) => (restored.has(row) ? [] : [r]));
      if (base.length === 0) continue;
      const grid = gridOf(table);
      const { starts, widths } = layoutGrid(grid);
      const baseWidth = widths[base[0] as number] ?? 0;
      if (!base.every((r) => widths[r] === baseWidth)) continue;
      const baseIds = new Set<string>();
      const cols = new Map<number, ProposalAttribute>();
      for (const r of base) {
        const row = grid[r];
        row?.cells.forEach((cell, c) => {
          if (cell.ref) baseIds.add(cell.ref.id);
          const col = starts[r]?.[c];
          if (col !== undefined && cell.span === 1 && isCellInsert(row.ref, cell.ref))
            cols.set(col, cols.get(col) ?? cell.ref);
        });
      }
      const open = [...cols.entries()].sort(([a], [b]) => a - b);
      for (const [r, rowEl] of rows.entries()) {
        const rowGrid = grid[r];
        if (!rowGrid || !restored.has(rowEl)) continue;
        const drop = rowGrid.cells.flatMap((cell, c) =>
          !cell.filled &&
          cell.span === 1 &&
          isCellInsert(rowGrid.ref, cell.ref) &&
          !baseIds.has(cell.ref.id)
            ? [c]
            : [],
        );
        const present = new Set(
          rowGrid.cells.flatMap((cell, c) => (!drop.includes(c) && cell.ref ? [cell.ref.id] : [])),
        );
        const missing = open.filter(([, ref]) => !present.has(ref.id));
        if (
          (drop.length === 0 && missing.length === 0) ||
          (widths[r] ?? 0) - drop.length + missing.length !== baseWidth
        )
          continue;
        const cells = xmlChildren(rowEl);
        for (const c of drop.reverse()) {
          const at = cells[c] ? rowEl.toArray().indexOf(cells[c]) : -1;
          if (at >= 0) rowEl.delete(at, 1);
        }
        for (const [col, ref] of missing) insertEmptyAt(table, r, rowEl, col, ref);
      }
    }
  }, "agent");
}

/** Inserts an empty cell at each known restored column in narrower untouched rows (never deletes). */
export function alignRestoredColumns(
  doc: Y.Doc,
  addedByTable: ReadonlyMap<Y.XmlElement, Map<Y.XmlElement, number[]>>,
) {
  doc.transact(() => {
    for (const [table, edited] of addedByTable) {
      if (table.doc !== doc || table._item?.deleted || edited.size === 0) continue;
      const rows = xmlChildren(table);
      const editedIdx = rows.flatMap((row, r) => (edited.has(row) ? [r] : []));
      if (editedIdx.length === 0 || editedIdx.length === rows.length) continue;
      const grid = gridOf(table);
      const { starts, widths } = layoutGrid(grid);
      const baseWidth = widths[editedIdx[0] as number] ?? 0;
      if (baseWidth === 0 || !editedIdx.every((r) => widths[r] === baseWidth)) continue;
      const colsOf = (r: number) =>
        (edited.get(rows[r] as Y.XmlElement) ?? []).flatMap((i) => {
          const s = starts[r]?.[i];
          return s !== undefined && grid[r]?.cells[i]?.span === 1 ? [s] : [];
        });
      const addedCols = colsOf(editedIdx[0] as number);
      if (
        addedCols.length === 0 ||
        !editedIdx.every((r) => colsOf(r).join(",") === addedCols.join(","))
      )
        continue;
      for (const [r, rowEl] of rows.entries()) {
        if (edited.has(rowEl) || (widths[r] ?? 0) + addedCols.length !== baseWidth) continue;
        if (
          addedCols.some((c) =>
            (starts[r] ?? []).some((s, i) => s < c && c < s + (grid[r]?.cells[i]?.span ?? 1)),
          )
        )
          continue;
        for (const col of addedCols) {
          const refs = editedIdx.map((er) => {
            const cell = grid[er]?.cells[(starts[er] ?? []).indexOf(col)];
            return cell?.span === 1 && isCellInsert(grid[er]?.ref ?? null, cell.ref)
              ? cell.ref
              : null;
          });
          insertEmptyAt(
            table,
            r,
            rowEl,
            col,
            refs[0] && refs.every((x) => x?.id === refs[0]?.id) ? refs[0] : undefined,
          );
        }
      }
    }
  }, "agent");
}

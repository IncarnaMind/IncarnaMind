import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE, type ProposalAttribute } from "../core/api";
import { gridOf, readProposalAttribute } from "./proposals";
import { layoutGrid, spanOf } from "./tableRows";

export type PreCell = { cell: Y.XmlElement; col: number; span: number; rowspan: number };
type ColHit = { col: number; span: number; rowspan: number };

export interface ColumnStepPlan {
  kind: "remove" | "restore";
  cols: number[];
  editedRows: Set<Y.XmlElement>;
  preStarts: Map<Y.XmlElement, PreCell[]>;
}

export const xmlChildren = (el: Y.XmlElement) =>
  el.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
export const isInsertRow = (row: Y.XmlElement) =>
  readProposalAttribute(row.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert";
export const isCellInsert = (
  row: ProposalAttribute | null,
  cell: ProposalAttribute | null,
): cell is ProposalAttribute =>
  cell?.kind === "insert" && !(row?.id === cell.id && row.kind === "insert");

export function emptyCellOf(row: Y.XmlElement, proposal?: ProposalAttribute): Y.XmlElement {
  const cell = new Y.XmlElement(
    xmlChildren(row)[0]?.nodeName === "tableHeader" ? "tableHeader" : "tableCell",
  );
  const attrs = cell as unknown as Y.XmlElement<Record<string, object | number>>;
  attrs.setAttribute("colspan", 1);
  attrs.setAttribute("rowspan", 1);
  if (proposal) attrs.setAttribute(PROPOSAL_ATTRIBUTE, { ...proposal });
  cell.insert(0, [new Y.XmlElement("paragraph")]);
  return cell;
}

export function columnInsertProposalAt(
  table: Y.XmlElement,
  editedRows: ReadonlySet<Y.XmlElement>,
  col: number,
): ProposalAttribute | undefined {
  const rows = xmlChildren(table);
  const grid = gridOf(table);
  const { starts } = layoutGrid(grid);
  let found: ProposalAttribute | undefined;
  for (let r = 0; r < rows.length; r++) {
    const rowEl = rows[r] as Y.XmlElement;
    if (!editedRows.has(rowEl)) continue;
    const rowGrid = grid[r];
    const c = (starts[r] ?? []).indexOf(col);
    const ref = c >= 0 ? (rowGrid?.cells[c]?.ref ?? null) : null;
    if (!rowGrid || !isCellInsert(rowGrid.ref, ref)) return undefined;
    if (!found) found = ref;
    else if (found.id !== ref.id) return undefined;
  }
  return found;
}

export function insertCellAtCol(
  table: Y.XmlElement,
  row: Y.XmlElement,
  col: number,
  makeCell: () => Y.XmlElement,
  onExpand?: (rowspan: number) => void,
): Y.XmlElement | null {
  const r = xmlChildren(table).indexOf(row);
  if (r < 0) return null;
  const rowStarts = layoutGrid(gridOf(table)).starts[r] ?? [];
  const cells = xmlChildren(row);
  const at = rowStarts.findIndex((s) => s >= col);
  const prevIdx = at === -1 ? cells.length - 1 : at - 1;
  const prev = prevIdx >= 0 ? cells[prevIdx] : undefined;
  const prevStart = prevIdx >= 0 ? rowStarts[prevIdx] : undefined;
  if (prev && prevStart !== undefined) {
    const span = spanOf(prev.getAttribute("colspan"));
    if (span > 1 && prevStart + span > col) {
      (prev as unknown as Y.XmlElement<Record<string, number>>).setAttribute("colspan", span + 1);
      onExpand?.(spanOf(prev.getAttribute("rowspan")));
      return null;
    }
  }
  const before = at === -1 ? null : cells[at];
  const insertAt = before ? row.toArray().indexOf(before) : row.length;
  const created = makeCell();
  row.insert(insertAt, [created]);
  return created;
}

export function cellVisualCol(table: Y.XmlElement, row: Y.XmlElement, cell: Y.XmlElement): number {
  const r = xmlChildren(table).indexOf(row);
  if (r < 0) return -1;
  const c = xmlChildren(row).indexOf(cell);
  if (c < 0) return -1;
  return layoutGrid(gridOf(table)).starts[r]?.[c] ?? -1;
}

const itemXml = (item: Y.Item): Y.XmlElement | null =>
  item.content instanceof Y.ContentType && item.content.type instanceof Y.XmlElement
    ? item.content.type
    : null;
const existedBefore = (tr: Y.Transaction, item: Y.Item) =>
  item.id.clock < (tr.beforeState.get(item.id.client) ?? 0);
const cellSpan = (el: Y.XmlElement) => ({
  span: spanOf(el.getAttribute("colspan")),
  rowspan: spanOf(el.getAttribute("rowspan")),
});

function touchedTablesOf(tr: Y.Transaction): Set<Y.XmlElement> {
  const tables = new Set<Y.XmlElement>();
  const spanChanged = new Set<Y.XmlElement>();
  for (const [target, keys] of tr.changed) {
    if (!(target instanceof Y.XmlElement) || !(target.parent instanceof Y.XmlElement)) continue;
    const parent = target.parent;
    const grand = parent.parent instanceof Y.XmlElement ? parent.parent : null;
    if (
      (keys.has("colspan") || keys.has("rowspan")) &&
      parent.nodeName === "tableRow" &&
      grand?.nodeName === "table"
    ) {
      spanChanged.add(grand);
    }
    if (
      target.nodeName === "tableRow" &&
      keys.has(null) &&
      !target._item?.deleted &&
      parent.nodeName === "table" &&
      !parent._item?.deleted
    ) {
      tables.add(parent);
    }
  }
  for (const table of spanChanged) tables.delete(table);
  return tables;
}

function recordUniformCols(
  list: readonly ColHit[],
  state: { key: string | null; cols: number[] },
): boolean {
  if (list.some((d) => d.col < 0 || d.span !== 1 || d.rowspan !== 1)) return false;
  const cols = list.map((d) => d.col).sort((a, b) => a - b);
  const key = cols.join(",");
  if (state.key === null) {
    state.key = key;
    state.cols = cols;
    return true;
  }
  return state.key === key;
}

function recordRestorations(
  tr: Y.Transaction,
  table: Y.XmlElement,
  stashedRows: ReadonlySet<Y.XmlElement>,
): ColumnStepPlan | null {
  const rows = xmlChildren(table);
  if (rows.length === 0) return null;
  const { starts } = layoutGrid(gridOf(table));
  const editedRows = new Set<Y.XmlElement>();
  const state = { key: null as string | null, cols: [] as number[] };
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] as Y.XmlElement;
    if (row._item && !existedBefore(tr, row._item)) continue;
    const rowStarts = starts[r] ?? [];
    const inserted: ColHit[] = [];
    let cellIdx = 0;
    for (let cItem = row._start; cItem !== null; cItem = cItem.right) {
      const cellEl = itemXml(cItem);
      if (!cellEl) continue;
      if (cItem.deleted && Y.isDeleted(tr.deleteSet, cItem.id)) return null;
      if (cItem.deleted) continue;
      if (!existedBefore(tr, cItem)) {
        inserted.push({ col: rowStarts[cellIdx] ?? -1, ...cellSpan(cellEl) });
      }
      cellIdx++;
    }
    if (inserted.length === 0) {
      if (!isInsertRow(row) && !stashedRows.has(row)) return null;
      continue;
    }
    if (!recordUniformCols(inserted, state)) return null;
    editedRows.add(row);
  }
  return state.cols.length > 0 && editedRows.size > 0
    ? { kind: "restore", cols: state.cols, editedRows, preStarts: new Map() }
    : null;
}

function recordRemovals(tr: Y.Transaction, table: Y.XmlElement): ColumnStepPlan | null {
  const preRows: {
    row: Y.XmlElement;
    cells: (PreCell & { justDeleted: boolean })[];
    hasInserted: boolean;
  }[] = [];
  for (let rItem = table._start; rItem !== null; rItem = rItem.right) {
    const rowEl = itemXml(rItem);
    if (rowEl?.nodeName !== "tableRow") continue;
    const rJustDeleted = rItem.deleted && Y.isDeleted(tr.deleteSet, rItem.id);
    if (!existedBefore(tr, rItem) || (rItem.deleted && !rJustDeleted)) continue;
    const cells: (PreCell & { justDeleted: boolean })[] = [];
    let hasInserted = false;
    for (let cItem = rowEl._start; cItem !== null; cItem = cItem.right) {
      const cellEl = itemXml(cItem);
      if (!cellEl) continue;
      const existed = existedBefore(tr, cItem);
      const justDeleted = cItem.deleted && Y.isDeleted(tr.deleteSet, cItem.id);
      if (!cItem.deleted && !existed) hasInserted = true;
      else if (existed && (!cItem.deleted || justDeleted))
        cells.push({ cell: cellEl, col: 0, ...cellSpan(cellEl), justDeleted });
    }
    preRows.push({ row: rowEl, cells, hasInserted });
  }
  if (preRows.length === 0) return null;
  const { starts } = layoutGrid(
    preRows.map((each) => ({
      ref: null,
      cells: each.cells.map((c) => ({
        ref: null,
        filled: false,
        span: c.span,
        rowspan: c.rowspan,
      })),
    })),
  );
  const preStarts = new Map<Y.XmlElement, PreCell[]>();
  const editedRows = new Set<Y.XmlElement>();
  const state = { key: null as string | null, cols: [] as number[] };
  for (let r = 0; r < preRows.length; r++) {
    const entry = preRows[r];
    if (!entry || entry.row._item?.deleted) continue;
    const rowStarts = starts[r] ?? [];
    const positioned = entry.cells.map((c, i) => ({ ...c, col: rowStarts[i] ?? i }));
    preStarts.set(entry.row, positioned);
    const deleted = positioned.filter((c) => c.justDeleted);
    if (deleted.length === 0 && !entry.hasInserted) {
      if (!isInsertRow(entry.row)) return null;
      continue;
    }
    if (entry.hasInserted || !recordUniformCols(deleted, state)) return null;
    editedRows.add(entry.row);
  }
  return state.cols.length > 0 && editedRows.size > 0
    ? { kind: "remove", cols: state.cols, editedRows, preStarts }
    : null;
}

/** Detects tables where an Undo/Redo transaction uniformly removed or restored 1-span column(s). */
export function collectColumnStepPlans(
  tr: Y.Transaction,
  stashedRows: ReadonlySet<Y.XmlElement>,
  plans: Map<Y.XmlElement, ColumnStepPlan>,
): void {
  for (const table of touchedTablesOf(tr)) {
    const plan = recordRemovals(tr, table) ?? recordRestorations(tr, table, stashedRows);
    if (plan) plans.set(table, plan);
  }
}

import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE, type ProposalAttribute, WORD_CHANGE_ID } from "../core/api";

/** The outermost enclosing table an element is in; null when it is in none. */
export function enclosingTable(element: Y.XmlElement): Y.XmlElement | null {
  let found: Y.XmlElement | null = null;
  for (let at: unknown = element.parent; at instanceof Y.XmlElement; at = at.parent) {
    if (at.nodeName === "table") found = at;
  }
  return found;
}

/** The top-level table an element is in; null when it is in none. */
export function tableOf(element: Y.XmlElement): Y.XmlElement | null {
  let top: Y.XmlElement = element;
  while (top.parent instanceof Y.XmlElement) top = top.parent;
  return top.nodeName === "table" ? top : null;
}

/** How many columns a cell with this `colspan` spans, or rows one with this `rowspan`. */
export const spanOf = (colspan: unknown): number =>
  typeof colspan === "number" && Number.isInteger(colspan) && colspan > 1 ? colspan : 1;

/** A table as its changes' decisions meet it: each row's and cell's change, content and spans. */
export type TableGrid = readonly {
  ref: ProposalAttribute | null;
  cells: readonly {
    ref: ProposalAttribute | null;
    filled: boolean;
    span: number;
    rowspan?: number;
  }[];
}[];

/** A cell of a row the User added or pasted, in the place of a column a change takes out or puts in. */
export interface ColumnPlace {
  ref: ProposalAttribute;
  row: number;
  cell: number;
  on: "accept" | "reject";
  filled: boolean;
  within: number | null;
}

/** Visual column start of each cell and effective width of each row, accounting for `rowspan`. */
export function layoutGrid(grid: TableGrid): { starts: number[][]; widths: number[] } {
  const taken = grid.map(() => new Set<number>());
  const starts: number[][] = [];
  const widths: number[] = [];
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r] as TableGrid[number];
    const rowStarts: number[] = [];
    let col = 0;
    for (const cell of row.cells) {
      while (taken[r]?.has(col)) col++;
      rowStarts.push(col);
      const down = Math.min(cell.rowspan ?? 1, grid.length - r);
      for (let rr = r; rr < r + down; rr++)
        for (let cc = col; cc < col + cell.span; cc++) taken[rr]?.add(cc);
      col += cell.span;
    }
    while (taken[r]?.has(col)) col++;
    starts.push(rowStarts);
    widths.push(col);
  }
  return { starts, widths };
}

/**
 * Cells of rows added or pasted while a column's change waited that lie in the place of that
 * column's cells, counted in visual columns (#3958, #5192).
 */
export function cellsInColumnsOf(grid: TableGrid): {
  places: ColumnPlace[];
  outOfDate: Set<string>;
} {
  const { starts, widths } = layoutGrid(grid);
  const columns = new Map<
    string,
    {
      ref: ProposalAttribute;
      width: number;
      at: Map<number, "accept" | "reject">;
      rows: Set<number>;
    }
  >();
  let plainRows = 0;
  for (const [r, row] of grid.entries()) {
    if (!row.ref) plainRows++;
    const rowStarts = starts[r] as number[];
    const width = widths[r] ?? 0;
    for (const [c, cell] of row.cells.entries()) {
      if (!cell.ref) continue;
      if (row.ref?.id === cell.ref.id && row.ref.kind === cell.ref.kind) continue;
      const known = columns.get(cell.ref.id) ?? {
        ref: cell.ref,
        width,
        at: new Map<number, "accept" | "reject">(),
        rows: new Set<number>(),
      };
      if (known.width === width && cell.span === 1) {
        known.at.set(rowStarts[c] ?? 0, cell.ref.kind === "delete" ? "accept" : "reject");
        const down = Math.min(cell.rowspan ?? 1, grid.length - r);
        for (let rr = r; rr < r + down; rr++) known.rows.add(rr);
      }
      columns.set(cell.ref.id, known);
    }
  }
  const places: ColumnPlace[] = [];
  const outOfDate = new Set<string>();
  for (const [r, row] of grid.entries()) {
    const rowStarts = starts[r] as number[];
    const width = widths[r] ?? 0;
    for (const [id, { ref, width: expected, at, rows: seenRows }] of columns) {
      if (expected !== width) continue;
      // A single-cell Word tracked change (`w:cellDel`/`w:cellIns` on one row of a multi-row table)
      // stays on its cell rather than expanding to a full column.
      if (id.startsWith(WORD_CHANGE_ID) && plainRows >= 2 && seenRows.size < 2) continue;
      for (const [place, on] of at) {
        if (
          row.ref?.id === id &&
          ((on === "accept" && row.ref.kind === "delete") ||
            (on === "reject" && row.ref.kind === "insert"))
        )
          continue;
        const cellAt = rowStarts.findLastIndex((start) => start <= place);
        const cell = row.cells[cellAt];
        const cellStart = rowStarts[cellAt] ?? 0;
        if (!cell || place >= cellStart + cell.span || cell.ref?.id === id) continue;
        const placeRef = {
          ...ref,
          kind: on === "accept" ? ("delete" as const) : ("insert" as const),
        };
        const within = cell.span > 1 ? place - cellStart : null;
        places.push({ ref: placeRef, row: r, cell: cellAt, on, filled: cell.filled, within });
        if (on === "accept" && cell.filled && within === null) outOfDate.add(id);
      }
    }
  }
  return { places, outOfDate };
}

type Attributes = Y.XmlElement<Record<string, object | number | string | null>>;

interface Placed {
  cell: Y.XmlElement;
  row: number;
  column: number;
  columns: number;
  rows: number;
}

/** Where each cell of the table starts, and how many of its rows it covers. */
function placesOf(rows: readonly Y.XmlElement[]): Placed[] {
  const taken = rows.map(() => new Set<number>());
  const places: Placed[] = [];
  rows.forEach((row, at) => {
    let column = 0;
    for (const cell of row.toArray()) {
      if (!(cell instanceof Y.XmlElement)) continue;
      while (taken[at]?.has(column)) column++;
      const across = spanOf(cell.getAttribute("colspan"));
      const down = Math.min(spanOf(cell.getAttribute("rowspan")), rows.length - at);
      for (let r = at; r < at + down; r++) {
        for (let c = column; c < column + across; c++) taken[r]?.add(c);
      }
      places.push({ cell, row: at, column, columns: across, rows: down });
      column += across;
    }
  });
  return places;
}

/**
 * `cells` of `table` in groups by the columns they cover: two that cover a column in common, as a
 * cell merged across two columns does with each, are in one group.
 */
export function byColumns(table: Y.XmlElement, cells: readonly Y.XmlElement[]): Y.XmlElement[][] {
  const rows = table.toArray().filter((row): row is Y.XmlElement => row instanceof Y.XmlElement);
  const places = new Map(placesOf(rows).map((place) => [place.cell, place]));
  const spans = cells
    .flatMap((cell) => {
      const place = places.get(cell);
      return place ? [{ cell, from: place.column, to: place.column + place.columns }] : [];
    })
    .sort((a, b) => a.from - b.from);
  const groups: Y.XmlElement[][] = [];
  let end = -1;
  for (const { cell, from, to } of spans) {
    const last = groups.at(-1);
    if (last && from < end) last.push(cell);
    else groups.push([cell]);
    end = Math.max(end, to);
  }
  return groups;
}

/**
 * Whether a row inside a Word-tracked `<table>` (`tableId`) is one of the table's own rows rather
 * than a distinct row added after the table (#5192): a row with no Proposal, the same Proposal,
 * or a `delete` Proposal belongs to the table and goes with it; only a row carrying its own
 * distinct `insert` Proposal may outlive it.
 */
export const isWordTableOwnRow = (
  rowProposal: ProposalAttribute | null,
  tableId: string,
): boolean => rowProposal === null || rowProposal.id === tableId || rowProposal.kind !== "insert";

/**
 * Takes out the rows belonging to a Word table-level Proposal (`id`) when other rows carry
 * distinct `insert` Proposals that outlive it, removing `PROPOSAL_ATTRIBUTE` from `table` and
 * returning `true`. Returns `false` when every row belongs to `id` (the caller deletes the whole
 * `table`).
 */
export function dropWordTableOwnRows(
  table: Y.XmlElement,
  id: string,
  readAttribute: (value: unknown) => ProposalAttribute | null,
): boolean {
  if (table.nodeName !== "table" || !id.startsWith(WORD_CHANGE_ID)) return false;
  const rows = table.toArray().filter((row): row is Y.XmlElement => row instanceof Y.XmlElement);
  const dropped = new Set<number>();
  rows.forEach((row, at) => {
    const own = readAttribute(row.getAttribute(PROPOSAL_ATTRIBUTE));
    if (isWordTableOwnRow(own, id)) dropped.add(at);
  });
  if (dropped.size >= rows.length) return false;
  dropRows(table, dropped);
  table.removeAttribute(PROPOSAL_ATTRIBUTE);
  return true;
}

/** Drops child `index` from `parent` (using `dropRows` for tables and removing an empty table). */
export function dropTableRow(
  parent: Y.XmlFragment | Y.XmlElement,
  index: number,
): Y.XmlElement | null {
  if (!(parent instanceof Y.XmlElement) || parent.nodeName !== "table") {
    parent.delete(index, 1);
    if (
      parent instanceof Y.XmlElement &&
      (parent.nodeName === "tableCell" || parent.nodeName === "tableHeader") &&
      parent.length === 0
    ) {
      parent.insert(0, [new Y.XmlElement("paragraph")]);
    }
    return parent instanceof Y.XmlElement ? parent : null;
  }
  dropRows(parent, new Set([index]));
  if (parent.length > 0) return null;
  const outer = parent.parent;
  if (outer instanceof Y.XmlElement || outer instanceof Y.XmlFragment) {
    const at = outer.toArray().indexOf(parent);
    if (at >= 0) outer.delete(at, 1);
  }
  return outer instanceof Y.XmlElement ? outer : null;
}

/**
 * Takes the rows at `dropped` out of `table`, the rest keeping their columns: a merged cell covers
 * only the rows that stay, and one that starts in a row that goes is left, empty, at the start of
 * the first row it covered that stays.
 */
export function dropRows(table: Y.XmlElement, dropped: ReadonlySet<number>): void {
  if (dropped.size === 0) return;
  const children = table.toArray();
  const rows = children.filter((row): row is Y.XmlElement => row instanceof Y.XmlElement);
  const places = placesOf(rows);
  const columnOf = new Map(places.map((place) => [place.cell, place.column]));
  for (const place of places) {
    const staying: number[] = [];
    for (let r = place.row; r < place.row + place.rows; r++) if (!dropped.has(r)) staying.push(r);
    const first = staying[0];
    const attributes = place.cell as unknown as Attributes;
    if (!dropped.has(place.row)) {
      if (staying.length !== spanOf(place.cell.getAttribute("rowspan"))) {
        attributes.setAttribute("rowspan", staying.length);
      }
      continue;
    }
    const row = first === undefined ? undefined : rows[first];
    if (!row) continue;
    const moved = new Y.XmlElement(place.cell.nodeName);
    const movedAttributes = moved as unknown as Attributes;
    for (const [name, value] of Object.entries(attributes.getAttributes())) {
      if (name !== PROPOSAL_ATTRIBUTE && value !== undefined)
        movedAttributes.setAttribute(name, value);
    }
    movedAttributes.setAttribute("rowspan", staying.length);
    moved.insert(0, [new Y.XmlElement("paragraph")]);
    const before = row
      .toArray()
      .filter((cell) => cell instanceof Y.XmlElement && (columnOf.get(cell) ?? 0) < place.column);
    row.insert(before.length, [moved]);
    columnOf.set(moved, place.column);
  }
  for (let index = children.length - 1; index >= 0; index--) {
    const child = children[index];
    if (child instanceof Y.XmlElement && dropped.has(rows.indexOf(child))) table.delete(index, 1);
  }
}

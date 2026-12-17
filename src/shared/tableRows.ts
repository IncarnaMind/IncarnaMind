import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE } from "../core/api";

/** How many columns a cell with this `colspan` spans, or rows one with this `rowspan`. */
export const spanOf = (colspan: unknown): number =>
  typeof colspan === "number" && Number.isInteger(colspan) && colspan > 1 ? colspan : 1;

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

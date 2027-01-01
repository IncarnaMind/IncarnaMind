import * as Y from "yjs";
import type { SourceGrid } from "../shared/charts";
import type { FootingEntry } from "../shared/figureFooting";
import type { FigureOccurrence } from "./answers/checks/figureOccurrences";
import type { checkedSentences } from "./answers/checks/sentences";

// The lookups a Note's Figure schedule makes for each of its figures, each read once for the whole
// Note, so a long Note's schedule grows with the Note (#1741).

type Owner = ReturnType<typeof checkedSentences>[number];
type Role = FootingEntry["role"];

const ownersBy = new WeakMap<
  readonly Owner[],
  { block: Map<unknown, Owner[]>; row: Map<Y.XmlElement, Owner[]> }
>();

function add<K>(map: Map<K, Owner[]>, key: K, owner: Owner) {
  const list = map.get(key);
  if (list) list.push(owner);
  else map.set(key, [owner]);
}

function ownersOf(owners: readonly Owner[]) {
  let found = ownersBy.get(owners);
  if (!found) {
    found = { block: new Map(), row: new Map() };
    for (const owner of owners) {
      add(found.block, owner.element.getAttribute("id"), owner);
      const row = owner.element.parent?.parent;
      if (row instanceof Y.XmlElement) add(found.row, row, owner);
    }
    ownersBy.set(owners, found);
  }
  return found;
}

/** The checked sentence a figure is in, the latest checked where several overlap it. */
export function ownerOf(occurrence: FigureOccurrence, owners: readonly Owner[]): Owner | null {
  const inBlock = (blockId: string) => ownersOf(owners).block.get(blockId) ?? [];
  if (occurrence.locator.kind === "chart") return inBlock(occurrence.locator.blockId)[0] ?? null;
  const { from, to } = occurrence.locator;
  let best: Owner | null = null;
  for (const owner of inBlock(from.blockId)) {
    if (owner.sentences.from < to.offset && owner.sentences.to > from.offset) {
      if (best === null || owner.check.checkedAt.localeCompare(best.check.checkedAt) > 0) {
        best = owner;
      }
    }
  }
  return best;
}

// A verified document's table row is one claim, marked on its first cell and holding the figures
// of every cell in the row (#1368).
export function rowOwnerOf(
  occurrence: FigureOccurrence,
  owners: readonly Owner[],
  places: ReadonlyMap<string, { element: Y.XmlElement }>,
): Owner | null {
  if (occurrence.locator.kind !== "text" || !occurrence.table) return null;
  const row = places.get(occurrence.locator.from.blockId)?.element.parent?.parent;
  if (!(row instanceof Y.XmlElement)) return null;
  return (
    ownersOf(owners)
      .row.get(row)
      ?.find((owner) => owner.check.figures?.some((figure) => figure.id === occurrence.id)) ?? null
  );
}

/** The ids more than one figure has. */
export function repeatedIds(occurrences: readonly FigureOccurrence[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { id } of occurrences) {
    if (seen.has(id)) repeated.add(id);
    else seen.add(id);
  }
  return repeated;
}

const cellsOf = new WeakMap<
  readonly FigureOccurrence[],
  Map<string, Map<string, FigureOccurrence[]>>
>();

/** A table cell's figures, in the order the Note has them. */
export function figuresAt(
  occurrences: readonly FigureOccurrence[],
  tableId: string,
  row: number,
  column: number,
): readonly FigureOccurrence[] {
  let tables = cellsOf.get(occurrences);
  if (!tables) {
    tables = new Map();
    for (const occurrence of occurrences) {
      const { table } = occurrence;
      if (!table) continue;
      const cells = tables.get(table.blockId) ?? new Map<string, FigureOccurrence[]>();
      tables.set(table.blockId, cells);
      const key = `${table.row}:${table.column}`;
      const list = cells.get(key);
      if (list) list.push(occurrence);
      else cells.set(key, [occurrence]);
    }
    cellsOf.set(occurrences, tables);
  }
  return tables.get(tableId)?.get(`${row}:${column}`) ?? [];
}

/** A column's label at a row: the last of its headers above the row, each counted where first seen. */
export function headersAbove(grid: SourceGrid): (row: number, column: number) => string {
  const width = grid[0]?.length ?? 0;
  const seen = Array.from({ length: width }, () => new Set<string>());
  const last: string[] = Array.from({ length: width }, () => "");
  const labels: string[][] = [];
  for (const slots of grid) {
    labels.push([...last]);
    for (let column = 0; column < width; column++) {
      if (!slots[column]?.header) continue;
      const text = slots[column]?.text ?? "";
      const known = seen[column];
      if (known && !known.has(text)) {
        known.add(text);
        last[column] = text;
      }
    }
  }
  return (row, column) => labels[row]?.[column] ?? last[column] ?? "";
}

export const readRole = (value: unknown): Role =>
  value === "total" || value === "detail" ? value : undefined;

/** The role each column takes from the first cell over it, row by row, that says one. */
export function inheritedColumnRoles(
  table: Y.XmlElement | undefined,
  grid: SourceGrid,
): ReadonlyMap<number, Role> {
  const roles = new Map<number, Role>();
  const rows =
    table?.toArray().filter((row): row is Y.XmlElement => row instanceof Y.XmlElement) ?? [];
  for (const [rowIndex, row] of rows.entries()) {
    const cells = row
      .toArray()
      .filter((cell): cell is Y.XmlElement => cell instanceof Y.XmlElement);
    let index = 0;
    for (const [start, slot] of (grid[rowIndex] ?? []).entries()) {
      if (!slot || slot.continued) continue;
      const candidate = cells[index++];
      const role = readRole(candidate?.getAttribute("figureColumnRole"));
      if (!role) continue;
      const span = Number(candidate?.getAttribute("colspan")) || 1;
      for (let column = start; column < start + span; column++) {
        if (!roles.has(column)) roles.set(column, role);
      }
    }
  }
  return roles;
}

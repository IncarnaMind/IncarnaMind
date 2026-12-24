/** A Note's tables as their figures are worked out from one another (#2994, #5150). */
import * as Y from "yjs";
import { figureOf } from "../../../shared/columnFigures";
import { type LastTotal, lastTotalOf } from "../../../shared/lastTotal";
import { perBlockText } from "../../../shared/memo";
import { type Place, type TableWorking, tableWorkings } from "../../../shared/tableWorkings";
import type { TotalRow, TotalSlot, TotalSum } from "../../../shared/totalSum";
import { readRole } from "../../figureScheduleLookups";
import { isLeftOut } from "./checkedWords";
import { leftOut } from "./figureOccurrences";
import { wordsOf } from "./sentences";
import { cellAround } from "./workbookCellTree";

interface Placed extends Place {
  span: number;
}

export interface BillTable {
  rows: readonly TotalRow[];
  cells: Map<Y.XmlElement, Placed>;
  sums: TotalSum[];
  /** Its figures that others work out, by their row. */
  workings: ReadonlyMap<number, TableWorking[]>;
  /** The rows with a figure and two more beside it, where there are too few to show how they belong together. */
  few: readonly number[];
  /** The last total of the table, which an amount in words is of. */
  total: LastTotal | null;
  /**
   * It is, or holds, words the User left out of what a model is sent (ADR-0022): no model is given
   * a figure or a name of it, and what a result kept of it stands.
   */
  isWithheld: boolean;
}

const childrenOf = (element: Y.XmlElement): Y.XmlElement[] =>
  element.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);

const spanOf = (value: unknown): number => Math.max(1, Math.floor(Number(value)) || 1);

function readTable(table: Y.XmlElement): BillTable {
  const cells = new Map<Y.XmlElement, Placed>();
  const grid: (TotalSlot | null)[][] = [];
  const rows = childrenOf(table);
  rows.forEach((row, at) => {
    grid[at] ??= [];
    const slots = grid[at];
    let column = 0;
    for (const cell of childrenOf(row)) {
      while (slots[column]) column++;
      const span = spanOf(cell.getAttribute("colspan"));
      const text = childrenOf(cell)
        .map((block) => wordsOf(block))
        .join("\n")
        .trim();
      cells.set(cell, { row: at, column, span });
      for (let down = 0; down < spanOf(cell.getAttribute("rowspan")); down++) {
        if (at + down >= rows.length) break;
        grid[at + down] ??= [];
        for (let across = 0; across < span; across++)
          (grid[at + down] as (TotalSlot | null)[])[column + across] = {
            text,
            header: cell.nodeName === "tableHeader",
            across: across > 0,
            down: down > 0,
            span,
          };
      }
      column += span;
    }
  });
  const width = Math.max(0, ...grid.map((slots) => slots.length));
  const read = rows.map((row, at): TotalRow => {
    const role = readRole(row.getAttribute("figureRowRole"));
    return {
      slots: Array.from({ length: width }, (_, column) => grid[at]?.[column] ?? null),
      ...((role === "total" || role === "detail") && { role }),
    };
  });
  const { sums, workings } = tableWorkings(read);
  const figured = read.flatMap(({ slots }, at) =>
    slots.filter((slot) => slot && figureOf(slot.text)).length > 2 ? [at] : [],
  );
  return {
    rows: read,
    cells,
    sums,
    workings: Map.groupBy(workings, ({ row }) => row),
    few: figured.length > 2 ? [] : figured,
    total: lastTotalOf(read),
    isWithheld:
      isLeftOut(table) ||
      !table.createTreeWalker((node) => node instanceof Y.XmlElement && leftOut(node)).next().done,
  };
}

const billTable = perBlockText(readTable);

/** The table a paragraph is a line of, read whole, and its cell's place there; null outside one. */
export function billTableOf(
  element: Y.XmlElement,
): { table: BillTable; cell: Y.XmlElement; at: Placed } | null {
  const cell = cellAround(element);
  const table = cell?.parent?.parent;
  if (!cell || !(table instanceof Y.XmlElement) || table.nodeName !== "table") return null;
  const read = billTable(table);
  const at = read.cells.get(cell);
  return at ? { table: read, cell, at } : null;
}

/** The last table with a total before a paragraph that stands in none, as an amount in words has. */
export function tableBefore(element: Y.XmlElement): BillTable | null {
  let block = element;
  while (block.parent instanceof Y.XmlElement) block = block.parent;
  const root = block.parent;
  if (!(root instanceof Y.XmlFragment)) return null;
  const blocks = root.toArray();
  return (
    blocks
      .slice(0, blocks.indexOf(block))
      .flatMap((each) =>
        each instanceof Y.XmlElement && each.nodeName === "table" ? [billTable(each)] : [],
      )
      .findLast((table) => table.total !== null) ?? null
  );
}

/** Every place a figure rests on, through the figures between, and those of them that don't work out. */
export function restsOn(
  table: BillTable,
  from: readonly Place[],
): { places: Place[]; broken: string[] } {
  const places = new Map<string, Place>();
  const broken = new Set<string>();
  const ahead = [...from];
  for (let place = ahead.pop(); place; place = ahead.pop()) {
    const { row, column } = place;
    if (places.has(`${row}:${column}`)) continue;
    places.set(`${row}:${column}`, place);
    for (const working of table.workings.get(row) ?? []) {
      if (working.column !== column) continue;
      if (!working.agrees) broken.add(`${working.says} ≠ ${working.gives}`);
      ahead.push(...working.from);
    }
  }
  return { places: [...places.values()], broken: [...broken] };
}

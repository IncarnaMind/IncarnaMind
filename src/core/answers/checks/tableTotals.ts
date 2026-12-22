import { createHash } from "node:crypto";
import * as Y from "yjs";
import { perBlockText } from "../../../shared/memo";
import { type TotalRow, type TotalSlot, type TotalSum, totalSums } from "../../../shared/totalSum";
import type { Verification } from "../../../shared/verification";
import type { CheckedSum } from "../../api";
import { readRole } from "../../figureScheduleLookups";
import { wordsOf } from "./sentences";
import { cellAround } from "./workbookCellTree";

/** A total that says otherwise than the rows above it add to, as a check asks about it (#2994). */
export interface SumGap {
  id: number;
  /** Its column's heading, where it has one. */
  column?: string;
  total: string;
  /** The rows added, each with its figure, and what they add to. */
  rows: string[];
  addsTo: string;
}

/** The totals a line states, whose rows IncarnaMind added. */
export interface LineSums {
  gaps?: SumGap[];
  /** The totals that agree and the gaps `told` confirms, for the line's result to keep. */
  checked(told?: readonly number[]): KeptSums;
}

export interface KeptSums {
  sums: CheckedSum[];
  /** Of all the line's totals, so its result needs a new check once a row of them changes. */
  read: string;
}

interface Placed {
  row: number;
  column: number;
  span: number;
}

interface TableSums {
  cells: Map<Y.XmlElement, Placed>;
  sums: TotalSum[];
}

const childrenOf = (element: Y.XmlElement): Y.XmlElement[] =>
  element.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);

const spanOf = (value: unknown): number => Math.max(1, Math.floor(Number(value)) || 1);

function readTable(table: Y.XmlElement): TableSums {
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
  return {
    cells,
    sums: totalSums(
      rows.map((row, at): TotalRow => {
        const role = readRole(row.getAttribute("figureRowRole"));
        return {
          slots: Array.from({ length: width }, (_, column) => grid[at]?.[column] ?? null),
          ...((role === "total" || role === "detail") && { role }),
        };
      }),
    ),
  };
}

const tableSums = perBlockText(readTable);

/**
 * How long the rows named on one line may be together: a gap whose rows go past it is left unsaid,
 * as the AI can only be sure of rows it is shown, and the line still has to fit on a page.
 */
const ROWS_NAMED = 3_000;

const rowsNamed = (rows: TotalSum["rows"]): string[] =>
  rows.map(({ label, figure }) => (label ? `${label}: ${figure}` : figure));

/**
 * The totals each line of a Note or a Word file states: a Note's cell its own, a file's row all of
 * its row's, as each is checked. Other files keep their tables' rows less surely.
 */
export function lineSumsReader(
  verification: Verification | null,
): (element: Y.XmlElement) => LineSums | null {
  const isWord =
    verification !== null &&
    !verification.workbook &&
    !verification.sheets &&
    !verification.slides &&
    !verification.canvas &&
    Object.keys(verification.pages).length === 0;
  if (verification !== null && !isWord) return () => null;
  const read = new Map<Y.XmlElement, TableSums>();
  return (element) => {
    const cell = cellAround(element);
    const table = cell?.parent?.parent;
    if (!cell || !(table instanceof Y.XmlElement) || table.nodeName !== "table") return null;
    const known = read.get(table) ?? tableSums(table);
    read.set(table, known);
    const at = known.cells.get(cell);
    const sums = known.sums.filter(
      (sum) =>
        at?.row === sum.row &&
        (isWord || (sum.column >= at.column && sum.column < at.column + at.span)),
    );
    if (sums.length === 0) return null;
    let left = ROWS_NAMED;
    const gaps = sums
      .flatMap((sum) => {
        if (sum.agrees) return [];
        const rows = rowsNamed(sum.rows);
        const size = rows.join().length;
        if (size > left) return [];
        left -= size;
        return [{ sum, rows }];
      })
      .map(({ sum, rows }, index) => ({
        sum,
        gap: {
          id: index + 1,
          ...(sum.heading && { column: sum.heading }),
          total: sum.says,
          rows,
          addsTo: sum.adds,
        },
      }));
    const given = gaps.map(({ gap }) => gap);
    return {
      ...(given.length > 0 && { gaps: given }),
      checked: (told = []) => {
        const kept = sums.filter(
          (sum) =>
            sum.agrees || gaps.some((each) => each.sum === sum && told.includes(each.gap.id)),
        );
        return {
          sums: kept.map(({ heading, says, adds, agrees }) => ({
            column: heading,
            says,
            adds,
            ...(!agrees && { differs: true as const }),
          })),
          read: digestOf(
            JSON.stringify(
              sums.map(({ says, heading, rows }) => [
                says,
                heading,
                ...rows.map(({ label, figure }) => [label, figure]),
              ]),
            ),
          ),
        };
      },
    };
  };
}

const digestOf = (text: string): string =>
  createHash("sha256").update(text.normalize("NFC")).digest("base64url").slice(0, 22);

/** What a line's totals add up now (`KeptSums.read`). */
export function sumsReadNow(verification: Verification | null): (element: Y.XmlElement) => string {
  const sums = lineSumsReader(verification);
  return (element) => sums(element)?.checked().read ?? "";
}

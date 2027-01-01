/** The lists a workbook's cells are chosen from, "Yes" and "No", which take no other words (#5137). */
import type { ClaimChange } from "../core/api";
import { changedSentence } from "./checkChange";
import { isRecord } from "./record";
import { parseCellRef } from "./units";

export interface CellList {
  sheet: string;
  /** The cells it is for, as the workbook names them: "C2:C41 E5". */
  cells: string;
  values: readonly string[];
}

export function cellListsFrom(value: unknown): CellList[] {
  return !Array.isArray(value)
    ? []
    : value.flatMap((each: unknown) =>
        isRecord(each) &&
        typeof each.sheet === "string" &&
        typeof each.cells === "string" &&
        Array.isArray(each.values)
          ? [
              {
                sheet: each.sheet,
                cells: each.cells,
                values: each.values.filter((one) => typeof one === "string"),
              },
            ]
          : [],
      );
}

function holds(cells: string, at: { row: number; column: number }): boolean {
  return cells.split(/\s+/u).some((range) => {
    const [first = "", last = first] = range.split(":");
    const [from, to] = [parseCellRef(first), parseCellRef(last)];
    return (
      from !== null &&
      to !== null &&
      at.row >= from.row &&
      at.row <= to.row &&
      at.column >= from.column &&
      at.column <= to.column
    );
  });
}

/** What the cell at `address` ("Form!C5") takes; null where it has no list. */
export function listAt(
  lists: readonly CellList[] | undefined,
  address: string | undefined,
): readonly string[] | null {
  if (!lists || !address) return null;
  const mark = address.lastIndexOf("!");
  const at = parseCellRef(address.slice(mark + 1));
  const sheet = address.slice(0, mark);
  return (
    (at && lists.find((each) => each.sheet === sheet && holds(each.cells, at))?.values) ?? null
  );
}

/** `listAt` as the AI is given it with a cell's words. */
export function takesOnlyAt(
  lists: readonly CellList[] | undefined,
  address: string | undefined,
): { takesOnly?: readonly string[] } {
  const takesOnly = listAt(lists, address);
  return takesOnly ? { takesOnly } : {};
}

/** Whether a change writes what the cell's list doesn't have. */
export const isOffList = (
  list: readonly string[] | null,
  text: string,
  change: ClaimChange,
): boolean => list !== null && !list.includes((changedSentence(text, change) ?? "").trim());

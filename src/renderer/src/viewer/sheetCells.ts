/** Where a workbook's check marks its cells, and what shows of one (#4972): read by `sheetCheck.tsx`. */
import { cellIndex } from "../../../core/documents/formats/sheetLayout";
import type { FormulaResult } from "../../../shared/formulaResults";
import type { MessageKey } from "../../../shared/i18n";
import { parseCellRef } from "../../../shared/units";
import { sheetNameOfHeader } from "../../../shared/workbookTable";
import type { FileCheckMark, FileCheckView, FileMarkState } from "../fileCheck";
import type { Axis } from "./sheetGeometry";
import type { Merge } from "./sheetModel";

export interface CellMark {
  /** The result whose card it opens. */
  checkId: string;
  state: FileMarkState;
  wash: string | null;
  /** What it says, on hover and to a screen reader. */
  label: string;
}

export interface CellPlace {
  sheet: string;
  row: number;
  column: number;
}

/** A cell by the address its check keeps, `Budget!B7`; a sheet's name can hold a "!" itself. */
export function placeOfAddress(address: string): CellPlace | null {
  const split = address.lastIndexOf("!");
  const ref = parseCellRef(address.slice(split + 1));
  return split < 0 || !ref
    ? null
    : { sheet: address.slice(0, split), row: ref.row, column: ref.column };
}

/** What each cell shows, by sheet and `cellIndex`. */
export type CellMarks = ReadonlyMap<string, ReadonlyMap<number, CellMark>>;

const RANK: Readonly<Record<FileMarkState, number>> = {
  contradicted: 0,
  look: 1,
  checking: 2,
  recheck: 3,
  "not-checked": 4,
  "own-view": 5,
  "works-out": 6,
  supported: 7,
};

/**
 * The marks of `file` on a workbook's cells: one a cell, the one that most needs a look; and every
 * result that has a cell, in the order of the sheets, for Next.
 */
export function cellMarksOf(
  file: FileCheckView,
  everyResult: boolean,
  label: (heading: MessageKey) => string,
  formulas: readonly FormulaResult[],
): {
  marks: CellMarks;
  cells: ReadonlyMap<string, CellPlace>;
  results: readonly ({ checkId: string; state: FileMarkState } & Partial<
    Pick<FileCheckMark, "text" | "row" | "outdatedLook" | "notFoundApart">
  >)[];
} {
  const marks = new Map<string, Map<number, CellMark>>();
  const cells = new Map<string, CellPlace>();
  const workbook = file.verification?.workbook;
  const add = (at: CellPlace, mark: CellMark) => {
    const sheet = marks.get(at.sheet) ?? new Map<number, CellMark>();
    marks.set(at.sheet, sheet);
    const index = cellIndex(at.row, at.column);
    const held = sheet.get(index);
    if (!held || RANK[mark.state] < RANK[held.state]) sheet.set(index, mark);
  };
  for (const mark of file.marks) {
    const address = mark.blockId === null ? undefined : workbook?.cells?.[mark.blockId];
    const at = address === undefined ? null : placeOfAddress(address);
    if (!at) continue;
    cells.set(mark.checkId, at);
    if (mark.quiet && !everyResult) continue;
    add(at, {
      checkId: mark.checkId,
      state: mark.state,
      wash: mark.wash === "worked-out" && !everyResult ? null : mark.wash,
      label: label(mark.heading),
    });
  }
  for (const { checkId, address, state, text } of formulas) {
    const at = placeOfAddress(address);
    if (!at) continue;
    cells.set(checkId, at);
    add(at, {
      checkId,
      state,
      wash: state === "contradicted" ? "contradicted" : "unsupported",
      label: text,
    });
  }
  const lines = file.marks.map(
    ({ checkId, state, page, text, row, outdatedLook, notFoundApart }) => ({
      checkId,
      state,
      page,
      text,
      ...(outdatedLook && { outdatedLook }),
      ...(notFoundApart && { notFoundApart }),
      ...(row && { row }),
    }),
  );
  const results = [
    ...lines,
    ...formulas.map(({ checkId, state, page }) => ({ checkId, state, page })),
  ]
    .flatMap((result) => {
      const at = cells.get(result.checkId);
      return at ? [{ ...result, page: result.page ?? 0, at }] : [];
    })
    .sort((a, b) => a.page - b.page || a.at.row - b.at.row || a.at.column - b.at.column);
  return { marks, cells, results };
}

interface Axes {
  rows: Axis;
  columns: Axis;
}

/** `index`, or the nearest one shown where it is hidden: the next, else the one before. */
function nearestShown(axis: Axis, index: number): number {
  for (let at = index; at <= axis.last; at++) if (axis.size(at) > 0) return at;
  for (let at = index; at >= axis.first; at--) if (axis.size(at) > 0) return at;
  return index;
}

function span(
  axis: Axis,
  from: number,
  to: number,
  frozen: number,
  scroll: { at: number; size: number; header: number },
): { start: number; size: number } | null {
  const held = scroll.at + scroll.header;
  const start = axis.start(from);
  const end = axis.start(Math.min(to, axis.last) + 1);
  // A frozen one stays where it is as the rest scrolls under it.
  if (from < axis.first + frozen) return { start: held + start, size: end - start };
  const first = Math.max(scroll.header + start, held + axis.start(axis.first + frozen));
  const last = Math.min(scroll.header + end, scroll.at + scroll.size);
  return last > first ? { start: first, size: last - first } : null;
}

/** What shows of a cell, in the grid's own pixels; null while it is scrolled away. */
export function cellBox(
  at: { row: number; column: number },
  merge: Merge | undefined,
  { rows, columns }: Axes,
  frozen: { rows: number; columns: number },
  view: { top: number; left: number; width: number; height: number },
  headers: { width: number; height: number },
): { top: number; left: number; width: number; height: number } | null {
  const size = (axis: Axis, from: number, to: number) =>
    axis.start(Math.min(to, axis.last) + 1) - axis.start(from);
  const extent = (axis: Axis, from: number, to: number) => {
    if (size(axis, from, to) > 0) return { from, to };
    const shown = nearestShown(axis, from);
    return { from: shown, to: shown };
  };
  const down = extent(rows, merge?.top ?? at.row, merge?.bottom ?? at.row);
  const across = extent(columns, merge?.left ?? at.column, merge?.right ?? at.column);
  const y = span(rows, down.from, down.to, frozen.rows, {
    at: view.top,
    size: view.height,
    header: headers.height,
  });
  const x = span(columns, across.from, across.to, frozen.columns, {
    at: view.left,
    size: view.width,
    header: headers.width,
  });
  return x && y ? { top: y.start, left: x.start, height: y.size, width: x.size } : null;
}

/** Which sheet a workbook mark stands on, for a non-cell line such as a sheet heading. */
export function sheetOfMark(file: FileCheckView, checkId: string): string | null {
  const mark = file.marks.find((each) => each.checkId === checkId);
  if (!mark) return null;
  const header = file.verification?.sheets?.[String(mark.page)]?.split("\n", 1)[0] ?? "";
  return sheetNameOfHeader(header) ?? (file.verification?.workbook?.sheet || null);
}

/** Where the open result's card anchors: its cell box, or the top-left of the sheet for a non-cell mark. */
export function openCellBox(
  at: CellPlace | null,
  merges: ReadonlyMap<number, Merge>,
  axes: Axes,
  frozen: { rows: number; columns: number },
  view: { top: number; left: number; width: number; height: number },
  headers: { width: number; height: number },
): { top: number; left: number; width: number; height: number } | null {
  if (!at) {
    return { top: view.top + headers.height, left: view.left + headers.width, width: 0, height: 0 };
  }
  return cellBox(at, merges.get(cellIndex(at.row, at.column)), axes, frozen, view, headers);
}

/** What a mark's icon takes of its cell: 11px, and 3px each side. */
const ICON_ROOM = 17;

export interface CellIconPlace {
  side: "left" | "right";
  /** On this corner of the cell, over its neighbours' edges, where its text leaves no room in it. */
  corner?: "top" | "bottom";
}

/**
 * How a marked cell is drawn: washed as a sentence is, its icon at the side its text leaves free.
 * Where that has no room, a result that needs a look has its icon on a corner that shows (#5002),
 * and one with no wash of its own a line along its foot. `under`: its sides beneath a header or a
 * frozen pane.
 */
export function cellCheckLook(
  mark: CellMark,
  cell: {
    filled: boolean;
    textWidth: number;
    width: number;
    align: string;
    under: { left: boolean; top: boolean };
  },
): { className: string; shadow: string | null; icon: CellIconPlace | null } {
  const oneSided = cell.align === "left" || cell.align === "right";
  const room =
    cell.textWidth === 0 || cell.textWidth + (oneSided ? 1 : 2) * ICON_ROOM + 3 <= cell.width;
  const washed = mark.wash === "unsupported" || mark.wash === "contradicted";
  const free = cell.align === "right" ? "left" : "right";
  const corner = !room && washed;
  return {
    className: `viewer-cell--check ${mark.wash ? `claim-wash claim-wash--${mark.wash}` : ""} ${corner ? "viewer-cell--check-corner" : ""}`,
    shadow:
      washed && cell.filled
        ? `inset 0 0 0 9999px var(--check-overlay-${mark.wash})`
        : washed || room
          ? null
          : "inset 0 -2px 0 var(--check-line)",
    icon: room
      ? { side: free }
      : corner
        ? {
            side: cell.under.left ? "right" : free,
            corner: cell.under.top ? "bottom" : "top",
          }
        : null,
  };
}

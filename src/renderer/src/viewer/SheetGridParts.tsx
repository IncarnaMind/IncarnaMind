import { type CSSProperties, useMemo } from "react";
import type {
  ChartReadResult,
  ChartSourceRange,
} from "../../../core/documents/formats/officeChart";
import type { SheetDrawing } from "../../../core/documents/formats/sheetLayout";
import { columnName } from "../../../shared/units";
import type { useT } from "../i18n";
import { SheetChartDrawing } from "./SheetChartDrawing";
import {
  CAPTURE_GAP_WIDTH,
  SHEET_HEADER_HEIGHT,
  SHEET_ROW_HEADER_WIDTH,
  type SheetCapturePlan,
} from "./sheetCaptureSlice";
import type { Axis } from "./sheetGeometry";

const HEADER_HEIGHT = SHEET_HEADER_HEIGHT;
const ROW_HEADER_WIDTH = SHEET_ROW_HEADER_WIDTH;

/** Rows not drawn, above or below the view: one empty row of their height. */
export function Spacer({ height, columns }: { height: number; columns: number }) {
  return height > 0 ? (
    <tr aria-hidden>
      <td colSpan={columns} className="viewer-grid-spacer" style={{ height }} />
    </tr>
  ) : null;
}

/** `<colgroup>` for the sheet grid, including virtual scroll or capture ellipsis gaps. */
export function SheetColGroup({
  columns,
  activeColumns,
  gapIndices,
  gapWidth,
  tailWidth,
  capturePlan,
}: {
  columns: Axis;
  activeColumns: readonly number[];
  gapIndices: ReadonlySet<number>;
  gapWidth: number;
  tailWidth: number;
  capturePlan: SheetCapturePlan | null;
}) {
  return (
    <colgroup>
      <col style={{ width: ROW_HEADER_WIDTH }} />
      {activeColumns.flatMap((column, index) => [
        ...(gapIndices.has(index)
          ? [
              <col
                key={`gap-${column}`}
                style={{ width: capturePlan ? CAPTURE_GAP_WIDTH : gapWidth }}
              />,
            ]
          : []),
        <col
          key={column}
          style={{ width: capturePlan?.columnWidths.get(column) ?? columns.size(column) }}
        />,
      ])}
      {tailWidth > 0 && <col style={{ width: tailWidth }} />}
    </colgroup>
  );
}

/** Column-letter header row (`<thead>`), with `data-quote-skip` so column letters aren't quote text. */
export function SheetTableHead({
  columns,
  activeColumns,
  gapIndices,
  tailWidth,
  frozenColumns,
  capturePlan,
}: {
  columns: Axis;
  activeColumns: readonly number[];
  gapIndices: ReadonlySet<number>;
  tailWidth: number;
  frozenColumns: number;
  capturePlan: SheetCapturePlan | null;
}) {
  return (
    <thead>
      <tr aria-rowindex={1}>
        <td className="viewer-grid-corner" aria-colindex={1} data-quote-skip="" />
        {activeColumns.flatMap((column, index) => [
          ...(gapIndices.has(index)
            ? [
                capturePlan ? (
                  <th
                    key={`gap-${column}`}
                    scope="col"
                    aria-hidden
                    data-quote-skip=""
                    className="viewer-grid-gap"
                  >
                    …
                  </th>
                ) : (
                  <td key={`gap-${column}`} aria-hidden className="viewer-grid-spacer" />
                ),
              ]
            : []),
          <th
            key={column}
            scope="col"
            aria-colindex={column + 2}
            data-quote-skip=""
            style={
              !capturePlan && column < frozenColumns
                ? { left: ROW_HEADER_WIDTH + columns.start(column), zIndex: 9 }
                : undefined
            }
          >
            {columnName(column)}
          </th>,
        ])}
        {tailWidth > 0 && <td aria-hidden className="viewer-grid-spacer" />}
      </tr>
    </thead>
  );
}

/** Thin ellipsis divider between pinned header rows and far-down cited rows during capture. */
export function CaptureRowGap({ columns }: { columns: number }) {
  return (
    <tr data-capture-row-gap="" data-quote-skip="" className="viewer-grid-row-gap">
      <th scope="row" className="viewer-grid-gap" data-quote-skip="">
        …
      </th>
      {Array.from({ length: Math.max(0, columns - 1) }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static per-slot placeholders for row gap
        <td key={index} className="viewer-grid-gap" data-quote-skip="">
          {index === 0 ? "…" : null}
        </td>
      ))}
    </tr>
  );
}

const DRAWING_OVERSCAN = 240;

/** Renders only drawings intersecting the scrolled viewport (plus frozen-pane drawings), for 60 fps scrolling (#2079). */
export function SheetDrawingsLayer({
  drawings,
  charts,
  rows,
  columns,
  frozen,
  view,
  label,
  onSelectSource,
}: {
  drawings: readonly SheetDrawing[] | undefined;
  charts: ReadonlyMap<string, ChartReadResult>;
  rows: Axis;
  columns: Axis;
  frozen: { rows: number; columns: number };
  view: { left: number; top: number; width: number; height: number };
  label: ReturnType<typeof useT>;
  onSelectSource: (source: ChartSourceRange) => void;
}) {
  if (!drawings || drawings.length === 0) return null;
  const minX = view.left - DRAWING_OVERSCAN;
  const maxX = view.left + view.width + DRAWING_OVERSCAN;
  const minY = view.top - DRAWING_OVERSCAN;
  const maxY = view.top + view.height + DRAWING_OVERSCAN;
  return (
    <>
      {drawings.map((drawing, index) => {
        const left = ROW_HEADER_WIDTH + columns.start(drawing.from.column) + drawing.from.x;
        const top = HEADER_HEIGHT + rows.start(drawing.from.row) + drawing.from.y;
        const right = drawing.to
          ? ROW_HEADER_WIDTH + columns.start(drawing.to.column) + drawing.to.x
          : left + (drawing.size?.width ?? 0);
        const bottom = drawing.to
          ? HEADER_HEIGHT + rows.start(drawing.to.row) + drawing.to.y
          : top + (drawing.size?.height ?? 0);
        const raised = drawing.from.row <= frozen.rows || drawing.from.column < frozen.columns;
        if (
          !raised &&
          view.width > 0 &&
          view.height > 0 &&
          (right < minX || left > maxX || bottom < minY || top > maxY)
        ) {
          return null;
        }
        return (
          <Drawing
            // biome-ignore lint/suspicious/noArrayIndexKey: the drawings never reorder
            key={index}
            drawing={drawing}
            chartResult={drawing.chartPart ? charts.get(drawing.chartPart) : undefined}
            left={left}
            top={top}
            width={Math.max(1, right - left)}
            height={Math.max(1, bottom - top)}
            label={label}
            raised={raised}
            onSelectSource={onSelectSource}
          />
        );
      })}
    </>
  );
}

/** A picture, chart or shape over the cells, or a placeholder when a drawing can't be shown. */
export function Drawing({
  drawing,
  chartResult,
  left,
  top,
  width,
  height,
  label,
  raised,
  onSelectSource,
}: {
  drawing: SheetDrawing;
  chartResult?: ChartReadResult;
  left: number;
  top: number;
  width: number;
  height: number;
  label: ReturnType<typeof useT>;
  raised: boolean;
  onSelectSource?: (source: ChartSourceRange) => void;
}) {
  const box = useMemo<CSSProperties>(
    () => ({ left, top, width, height, ...(raised ? { zIndex: 5 } : {}) }),
    [left, top, width, height, raised],
  );
  if (drawing.kind === "chart") {
    return (
      <SheetChartDrawing
        drawing={drawing}
        result={chartResult}
        box={box}
        width={width}
        height={height}
        t={label}
        onSelectSource={onSelectSource}
      />
    );
  }
  if (drawing.kind === "picture" && drawing.src) {
    return (
      <img
        src={drawing.src}
        alt={drawing.text ?? ""}
        data-testid="viewer-sheet-picture"
        className="viewer-sheet-drawing"
        style={box}
      />
    );
  }
  if (drawing.kind === "shape") {
    return (
      <div
        data-testid="viewer-sheet-shape"
        className="viewer-sheet-drawing viewer-sheet-shape"
        style={{ ...box, ...(drawing.fill ? { background: drawing.fill } : {}) }}
      >
        {drawing.text}
      </div>
    );
  }
  return (
    <div
      data-testid="viewer-sheet-placeholder"
      data-kind={drawing.kind}
      className="viewer-sheet-drawing viewer-sheet-placeholder"
      style={box}
    >
      <span className="viewer-sheet-placeholder-kind">{label("viewer.sheet.picture")}</span>
      {drawing.text && <span className="viewer-sheet-placeholder-title">{drawing.text}</span>}
    </div>
  );
}

/** Maps each child cell of `row` to its visual `[start, end]` slots, advancing `rowSpan` carry. */
function mapRowSlots(
  row: Element,
  carry: number[],
): { cell: Element; start: number; end: number }[] {
  const mapped: { cell: Element; start: number; end: number }[] = [];
  let slot = 0;
  for (const cell of row.children) {
    while ((carry[slot] ?? 0) > 0) slot++;
    const colSpan = Math.max(
      1,
      Number(cell.getAttribute("colspan") ?? cell.getAttribute("colSpan")) || 1,
    );
    const rowSpan = Math.max(
      1,
      Number(cell.getAttribute("rowspan") ?? cell.getAttribute("rowSpan")) || 1,
    );
    mapped.push({ cell, start: slot, end: slot + colSpan - 1 });
    if (rowSpan > 1) {
      for (let at = slot; at < slot + colSpan; at++) carry[at] = Math.max(carry[at] ?? 0, rowSpan);
    }
    slot += colSpan;
  }
  for (let at = 0; at < carry.length; at++) {
    if ((carry[at] ?? 0) > 0) carry[at] = (carry[at] ?? 0) - 1;
  }
  return mapped;
}

/** Width in visual grid slots (counting `colSpan` and `rowSpan`) up to the rightmost non-empty cell. */
function usedSlots(rows: readonly Element[]): number {
  let used = 0;
  const carry: number[] = [];
  for (const row of rows) {
    for (const { cell, end } of mapRowSlots(row, carry)) {
      if (cell.textContent?.trim()) used = Math.max(used, end);
    }
  }
  return used;
}

/** Cells across `rows` covering visual slots `0 .. maxSlot` (tracking `colSpan` and `rowSpan`). */
function sectionCellsUpToSlot(rows: readonly Element[], maxSlot: number): Element[] {
  const kept: Element[] = [];
  const carry: number[] = [];
  for (const row of rows) {
    for (const { cell, start } of mapRowSlots(row, carry)) {
      if (start <= maxSlot) kept.push(cell);
    }
  }
  return kept;
}

/**
 * Selects the rendered table cells to capture for a cited page: cited rows only when unsliced
 * (matching existing captures), or column headers + pinned header rows + cited rows when sliced.
 */
export function citedAreaCells(
  root: Element | null,
  first: number,
  last: number,
  sliced: boolean,
): Element[] | null {
  if (!root) return null;
  const bodyRows = [...root.querySelectorAll("th[data-row-header]")]
    .filter((header) => {
      const row = Number(header.getAttribute("data-row-header"));
      return !header.closest("tr[data-capture-header]") && row >= first && row <= last;
    })
    .flatMap((header) => header.closest("tr") ?? []);
  if (bodyRows.length === 0) return null;
  const maxSlot = usedSlots(bodyRows);
  if (!sliced) {
    const cells = sectionCellsUpToSlot(bodyRows, maxSlot);
    return cells.length > 0 ? cells : null;
  }
  const head = root.querySelector("thead tr");
  const headers = [...root.querySelectorAll("tbody tr[data-capture-header]")];
  const gap = root.querySelector("tbody tr[data-capture-row-gap]");
  const cells = [
    ...sectionCellsUpToSlot(head ? [head] : [], maxSlot),
    ...sectionCellsUpToSlot(headers, maxSlot),
    ...sectionCellsUpToSlot(gap ? [gap] : [], maxSlot),
    ...sectionCellsUpToSlot(bodyRows, maxSlot),
  ];
  return cells.length > 0 ? cells : null;
}

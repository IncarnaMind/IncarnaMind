import type { Editor } from "@tiptap/core";
import { formatLength, roundPx } from "../../../shared/lengthUnits";
import { clampRowHeight, resizeColumnBorder, resizeTableCorner } from "./tableResizeCalc";
import { commitTableColumnWidths, commitTableRowHeight } from "./tableResizeCommit";
import {
  editorLengthUnit,
  measureMaxTableWidth,
  measureMinColWidth,
  measureMinRowHeight,
  notifyTableLayout,
  readCurrentColumnWidths,
  tableScale,
} from "./tableResizeDom";
import { applyTableWidthsToDom, tableNodeColumnWidths } from "./tableView";

export { type EdgeHit, findTableForDom, hitTableEdge } from "./tableResizeHit";

/** Movement before a press on a border counts as a drag rather than a click or double-click. */
const MOVE_DRAG_PX = 4;

export interface TableResizeGuide {
  kind: "col" | "row" | "corner";
  dragging: boolean;
  x: number;
  y: number;
  length: number;
  label: string | null;
  origin?: { left: number; top: number };
}

export interface DragCallbacks {
  setDragging(active: boolean): void;
  setCursor(kind: "col" | "row" | ""): void;
  emitGuide(guide: TableResizeGuide | null): void;
  setCleanup(cleanup: (() => void) | null): void;
}

export function startColumnOrCornerDrag(
  editor: Editor,
  mode: "col" | "corner",
  tableEl: HTMLTableElement,
  tablePos: number,
  colIndex: number,
  event: PointerEvent,
  cb: DragCallbacks,
): void {
  const tableNode = editor.state.doc.nodeAt(tablePos);
  if (tableNode?.type.name !== "table") return;
  const colgroup = tableEl.querySelector<HTMLElement>(":scope > colgroup");
  if (!colgroup) return;

  const scale = tableScale(tableEl);
  const storedWidths = tableNodeColumnWidths(tableNode);
  const startWidths = readCurrentColumnWidths(editor, tableNode, tableEl, scale, storedWidths);
  const hadStoredWidths = storedWidths !== null;
  const minColW = measureMinColWidth(tableEl, scale);
  const minColWidths = new Array<number>(startWidths.length).fill(minColW);
  const maxTableW = measureMaxTableWidth(editor, tableEl, scale);
  const unit = editorLengthUnit(tableEl);
  const frameEl = tableEl.closest<HTMLElement>(".mind-editor-frame");
  const startX = event.clientX;
  let latestWidths: number[] | null = null;
  let lastClientX: number | null = null;
  let frame = 0;
  let dragStarted = false;

  cb.setDragging(true);
  tableEl.dataset.tableDragging = "true";

  const paint = (clientX: number) => {
    const deltaPx = (clientX - startX) / scale;
    const next =
      mode === "col"
        ? resizeColumnBorder(startWidths, colIndex, deltaPx, minColWidths, maxTableW)
        : resizeTableCorner(startWidths, deltaPx, minColWidths, maxTableW);
    latestWidths = next;
    // Measure clean pre-write layout before mutating col widths so drag frames avoid a forced reflow.
    const box = tableEl.getBoundingClientRect();
    const origin = frameEl?.getBoundingClientRect();
    const nextTotalPx = next.reduce((s, w) => s + w, 0);
    const nextTotal = nextTotalPx * scale;
    const align = tableEl.dataset.tableAlign;
    const nextLeft =
      align === "center"
        ? box.left + (box.width - nextTotal) / 2
        : align === "right"
          ? box.right - nextTotal
          : box.left;
    const colRight =
      mode === "col"
        ? nextLeft + next.slice(0, colIndex + 1).reduce((s, w) => s + w, 0) * scale
        : nextLeft + nextTotal;
    const readout =
      mode === "col" ? formatLength(next[colIndex] ?? 0, unit) : formatLength(nextTotalPx, unit);
    applyTableWidthsToDom(tableEl, colgroup, next.length, next);
    cb.emitGuide({
      kind: mode,
      dragging: true,
      x: colRight,
      y: box.top,
      length: box.height,
      label: readout,
      ...(origin && { origin: { left: origin.left, top: origin.top } }),
    });
    notifyTableLayout(editor);
  };

  const onMove = (move: PointerEvent) => {
    if (!dragStarted) {
      if (Math.abs(move.clientX - startX) < MOVE_DRAG_PX) return;
      dragStarted = true;
      // Mount the fixed cursor shield only past the drag threshold so clicks and jittered
      // double-clicks still deliver mousedown/mouseup/dblclick to the table edge (#1741).
      document.body.dataset.tableResizing = mode;
    }
    lastClientX = move.clientX;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (lastClientX !== null) paint(lastClientX);
    });
  };
  const finish = (commit: boolean) => {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
      if (commit && lastClientX !== null) paint(lastClientX);
    }
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, true);
    cb.setCleanup(null);
    cb.setDragging(false);
    delete tableEl.dataset.tableDragging;
    delete document.body.dataset.tableResizing;
    cb.setCursor("");
    cb.emitGuide(null);
    if (commit && latestWidths?.some((w, i) => w !== startWidths[i])) {
      commitTableColumnWidths(editor, tablePos, latestWidths);
      return;
    }
    if (!dragStarted) return;
    applyTableWidthsToDom(
      tableEl,
      colgroup,
      startWidths.length,
      hadStoredWidths ? startWidths : null,
    );
    notifyTableLayout(editor);
  };
  const onUp = () => finish(true);
  const onCancel = () => finish(false);
  const onKey = (key: KeyboardEvent) => {
    if (key.key !== "Escape") return;
    key.preventDefault();
    key.stopPropagation();
    finish(false);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey, true);
  cb.setCleanup(() => finish(false));
}

export function startRowDrag(
  editor: Editor,
  tableEl: HTMLTableElement,
  tablePos: number,
  rowIndex: number,
  event: PointerEvent,
  cb: DragCallbacks,
): void {
  const tableNode = editor.state.doc.nodeAt(tablePos);
  const trEl = tableEl.rows[rowIndex];
  if (!tableNode || !trEl) return;

  const scale = tableScale(tableEl);
  const startHeight = roundPx(trEl.getBoundingClientRect().height / scale);
  const prevStyleHeight = trEl.style.height;
  const minRowH = measureMinRowHeight(tableEl, scale);
  const unit = editorLengthUnit(tableEl);
  const frameEl = tableEl.closest<HTMLElement>(".mind-editor-frame");
  const startY = event.clientY;
  let latestHeight: number | null = null;
  let lastClientY: number | null = null;
  let frame = 0;
  let dragStarted = false;

  cb.setDragging(true);
  tableEl.dataset.tableDragging = "true";

  const paint = (clientY: number) => {
    const deltaPx = (clientY - startY) / scale;
    const next = clampRowHeight(startHeight + deltaPx, minRowH);
    latestHeight = next;
    const tableBox = tableEl.getBoundingClientRect();
    const rowBox = trEl.getBoundingClientRect();
    const origin = frameEl?.getBoundingClientRect();
    trEl.style.height = `calc(${next} * var(--table-px, 1px))`;
    cb.emitGuide({
      kind: "row",
      dragging: true,
      x: tableBox.left,
      y: rowBox.top + next * scale,
      length: tableBox.width,
      label: formatLength(next, unit),
      ...(origin && { origin: { left: origin.left, top: origin.top } }),
    });
    notifyTableLayout(editor);
  };
  const onMove = (move: PointerEvent) => {
    if (!dragStarted) {
      if (Math.abs(move.clientY - startY) < MOVE_DRAG_PX) return;
      dragStarted = true;
      document.body.dataset.tableResizing = "row";
    }
    lastClientY = move.clientY;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (lastClientY !== null) paint(lastClientY);
    });
  };
  const finish = (commit: boolean) => {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
      if (commit && lastClientY !== null) paint(lastClientY);
    }
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, true);
    cb.setCleanup(null);
    cb.setDragging(false);
    delete tableEl.dataset.tableDragging;
    delete document.body.dataset.tableResizing;
    cb.setCursor("");
    cb.emitGuide(null);
    if (commit && latestHeight !== null && latestHeight !== startHeight) {
      commitTableRowHeight(editor, tablePos, rowIndex, latestHeight);
      return;
    }
    if (!dragStarted) return;
    trEl.style.height = prevStyleHeight;
    notifyTableLayout(editor);
  };
  const onUp = () => finish(true);
  const onCancel = () => finish(false);
  const onKey = (key: KeyboardEvent) => {
    if (key.key !== "Escape") return;
    key.preventDefault();
    key.stopPropagation();
    finish(false);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey, true);
  cb.setCleanup(() => finish(false));
}

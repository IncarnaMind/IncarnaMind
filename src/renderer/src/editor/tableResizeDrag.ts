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

interface DragSession {
  mode: "col" | "row" | "corner";
  tableEl: HTMLTableElement;
  event: PointerEvent;
  cb: DragCallbacks;
  axis(event: PointerEvent): number;
  paint(coord: number): void;
  commit(): boolean;
  revert(): void;
}

function isOtherPointer(activeId: number | undefined, event: Event): boolean {
  if (activeId === undefined) return false;
  const id = (event as Partial<PointerEvent>).pointerId;
  return id !== undefined && id !== activeId;
}

function attachDrag({ mode, tableEl, event, cb, axis, paint, commit, revert }: DragSession): void {
  const activePointerId = event.pointerId;
  const startCoord = axis(event);
  let lastCoord: number | null = null;
  let frame = 0;
  let dragStarted = false;
  let captured = false;
  let finished = false;

  const finish = (shouldCommit: boolean) => {
    if (finished) return;
    finished = true;
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
      if (shouldCommit && lastCoord !== null) paint(lastCoord);
    }
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("lostpointercapture", onLostCapture, true);
    tableEl.removeEventListener("lostpointercapture", onLostCapture);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("keydown", onKey, true);
    if (captured && activePointerId !== undefined) {
      captured = false;
      try {
        if (tableEl.hasPointerCapture?.(activePointerId)) {
          tableEl.releasePointerCapture(activePointerId);
        }
      } catch {
        // Element detached or pointer capture already released.
      }
    }
    cb.setCleanup(null);
    cb.setDragging(false);
    delete tableEl.dataset.tableDragging;
    delete document.body.dataset.tableResizing;
    // Keep the hover guide across a sub-threshold click so click 2 of a double-click stays on it.
    if (dragStarted || !shouldCommit || mode === "corner") {
      cb.setCursor("");
      cb.emitGuide(null);
    }
    if (shouldCommit && commit()) return;
    if (!dragStarted) return;
    revert();
  };

  const onMove = (move: PointerEvent) => {
    if (isOtherPointer(activePointerId, move)) return;
    const coord = axis(move);
    if (!dragStarted) {
      if (Math.abs(coord - startCoord) < MOVE_DRAG_PX) return;
      dragStarted = true;
      // Mount the fixed cursor shield only past the drag threshold so clicks and jittered
      // double-clicks still deliver mousedown/mouseup/dblclick to the table edge (#1741).
      document.body.dataset.tableResizing = mode;
      if (activePointerId !== undefined && typeof tableEl.setPointerCapture === "function") {
        try {
          tableEl.setPointerCapture(activePointerId);
          captured = true;
        } catch {
          // Synthetic or non-capturable pointers still track via window listeners.
        }
      }
    }
    lastCoord = coord;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!finished && lastCoord !== null) paint(lastCoord);
    });
  };
  const onUp = (up: PointerEvent) => {
    if (isOtherPointer(activePointerId, up)) return;
    finish(true);
  };
  const onCancel = (cancel: PointerEvent) => {
    if (isOtherPointer(activePointerId, cancel)) return;
    finish(false);
  };
  const onLostCapture = (lost: Event) => {
    if (isOtherPointer(activePointerId, lost)) return;
    const target = lost.target;
    if (target instanceof Element && target.closest(".table-handles")) return;
    if (captured && target instanceof Element && target !== tableEl) return;
    finish(false);
  };
  const onBlur = () => finish(false);
  const onPointerDown = (down: PointerEvent) => {
    if (down === event) return;
    if (isOtherPointer(activePointerId, down) || activePointerId === undefined) {
      down.preventDefault();
      down.stopPropagation();
    }
    finish(false);
  };
  const onKey = (key: KeyboardEvent) => {
    if (key.key !== "Escape") return;
    key.preventDefault();
    key.stopPropagation();
    finish(false);
  };

  cb.setCleanup(() => finish(false));
  cb.setDragging(true);
  tableEl.dataset.tableDragging = "true";
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("lostpointercapture", onLostCapture, true);
  tableEl.addEventListener("lostpointercapture", onLostCapture);
  window.addEventListener("blur", onBlur);
  window.addEventListener("keydown", onKey, true);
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

  attachDrag({
    mode,
    tableEl,
    event,
    cb,
    axis: (e) => e.clientX,
    paint: (clientX) => {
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
    },
    commit: () => {
      if (!latestWidths?.some((w, i) => w !== startWidths[i])) return false;
      commitTableColumnWidths(editor, tablePos, latestWidths);
      return true;
    },
    revert: () => {
      applyTableWidthsToDom(
        tableEl,
        colgroup,
        startWidths.length,
        hadStoredWidths ? startWidths : null,
      );
      notifyTableLayout(editor);
    },
  });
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

  attachDrag({
    mode: "row",
    tableEl,
    event,
    cb,
    axis: (e) => e.clientY,
    paint: (clientY) => {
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
    },
    commit: () => {
      if (latestHeight === null || latestHeight === startHeight) return false;
      commitTableRowHeight(editor, tablePos, rowIndex, latestHeight);
      return true;
    },
    revert: () => {
      trEl.style.height = prevStyleHeight;
      notifyTableLayout(editor);
    },
  });
}

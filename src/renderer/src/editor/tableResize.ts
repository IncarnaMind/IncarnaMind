import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { fitColumnToContent } from "./tableResizeCalc";
import { commitTableColumnWidths, commitTableRowHeight } from "./tableResizeCommit";
import {
  measureColumnContentWidths,
  measureMaxTableWidth,
  measureMinColWidth,
  readCurrentColumnWidths,
  tableScale,
} from "./tableResizeDom";
import {
  type DragCallbacks,
  type EdgeHit,
  findTableForDom,
  hitTableEdge,
  startColumnOrCornerDrag,
  startRowDrag,
  type TableResizeGuide,
} from "./tableResizeDrag";

export type { TableResizeGuide };

export interface TableResizeStorage {
  onGuide: ((guide: TableResizeGuide | null) => void) | null;
  onDragging: ((active: boolean) => void) | null;
  startCornerDrag: ((tableEl: HTMLTableElement, event: PointerEvent) => void) | null;
  startHoverDrag: ((event: PointerEvent) => void) | null;
  autoFitHover: ((event: MouseEvent) => void) | null;
  leaveHover: (() => void) | null;
  openSizePopover: (() => void) | null;
}

declare module "@tiptap/core" {
  interface Storage {
    tableResize: TableResizeStorage;
  }
}

const TABLE_RESIZE_KEY = new PluginKey("tableResize");

/**
 * Hand-resizing for Note tables (#4045): column edges, outer right edge, row lower edges,
 * double-click column auto-fit, and the lower-right corner handle.
 */
export const TableResize = Extension.create<Record<string, never>, TableResizeStorage>({
  name: "tableResize",

  addStorage() {
    return {
      onGuide: null,
      onDragging: null,
      startCornerDrag: null,
      startHoverDrag: null,
      autoFitHover: null,
      leaveHover: null,
      openSizePopover: null,
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const storage = this.storage;
    let activeCleanup: (() => void) | null = null;
    let dragging = false;
    let hoverHit: EdgeHit | null = null;

    const cb: DragCallbacks = {
      setDragging: (active) => {
        dragging = active;
        storage.onDragging?.(active);
      },
      setCursor: (kind) => {
        if (!kind) hoverHit = null;
        if (editor.isDestroyed) return;
        if (kind) editor.view.dom.dataset.tableResizeCursor = kind;
        else delete editor.view.dom.dataset.tableResizeCursor;
      },
      emitGuide: (guide) => storage.onGuide?.(guide),
      setCleanup: (cleanup) => {
        const previous = activeCleanup;
        activeCleanup = null;
        if (cleanup !== null) previous?.();
        activeCleanup = cleanup;
      },
    };

    const startEdgeDrag = (hit: EdgeHit, event: PointerEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (hit.kind === "col") {
        startColumnOrCornerDrag(editor, "col", hit.tableEl, hit.tablePos, hit.index, event, cb);
      } else {
        startRowDrag(editor, hit.tableEl, hit.tablePos, hit.index, event, cb);
      }
    };

    const autoFitEdge = (hit: EdgeHit, event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (hit.kind === "col") {
        const tableNode = editor.state.doc.nodeAt(hit.tablePos);
        if (!tableNode) return;
        const scale = tableScale(hit.tableEl);
        const current = readCurrentColumnWidths(editor, tableNode, hit.tableEl, scale);
        const minW = measureMinColWidth(hit.tableEl, scale);
        const maxW = measureMaxTableWidth(editor, hit.tableEl, scale);
        const content = measureColumnContentWidths(tableNode, hit.tableEl, scale, [hit.index]);
        const next = fitColumnToContent(
          current,
          hit.index,
          content[hit.index] ?? minW,
          new Array<number>(current.length).fill(minW),
          maxW,
        );
        commitTableColumnWidths(editor, hit.tablePos, next);
      } else {
        commitTableRowHeight(editor, hit.tablePos, hit.index, null);
      }
      cb.setCursor("");
      cb.emitGuide(null);
    };

    const startHoverDrag = (event: PointerEvent) => {
      if (!editor.isEditable) return;
      if (dragging) {
        event.preventDefault();
        event.stopPropagation();
        activeCleanup?.();
        return;
      }
      if (event.button !== 0) return;
      const hit = hoverHit?.tableEl.isConnected ? hoverHit : hitTableEdge(editor, event);
      if (!hit) return;
      startEdgeDrag(hit, event);
    };

    const autoFitHover = (event: MouseEvent) => {
      if (!editor.isEditable) return;
      const hit = hoverHit?.tableEl.isConnected ? hoverHit : hitTableEdge(editor, event);
      if (!hit) return;
      autoFitEdge(hit, event);
    };

    const leaveHover = () => {
      if (dragging) return;
      cb.setCursor("");
      cb.emitGuide(null);
    };

    const startCorner = (tableEl: HTMLTableElement, event: PointerEvent) => {
      if (!editor.isEditable) return;
      if (dragging) {
        event.preventDefault();
        event.stopPropagation();
        activeCleanup?.();
        return;
      }
      if (event.button !== 0) return;
      const found = findTableForDom(editor, tableEl);
      if (!found) return;
      event.preventDefault();
      event.stopPropagation();
      startColumnOrCornerDrag(editor, "corner", tableEl, found.tablePos, 0, event, cb);
    };

    return [
      new Plugin({
        key: TABLE_RESIZE_KEY,
        view() {
          storage.startCornerDrag = startCorner;
          storage.startHoverDrag = startHoverDrag;
          storage.autoFitHover = autoFitHover;
          storage.leaveHover = leaveHover;
          return {
            destroy() {
              activeCleanup?.();
              cb.setCursor("");
              if (storage.startCornerDrag === startCorner) {
                storage.startCornerDrag = null;
              }
              if (storage.startHoverDrag === startHoverDrag) {
                storage.startHoverDrag = null;
              }
              if (storage.autoFitHover === autoFitHover) {
                storage.autoFitHover = null;
              }
              if (storage.leaveHover === leaveHover) {
                storage.leaveHover = null;
              }
            },
          };
        },
        props: {
          handleDOMEvents: {
            pointermove(_view, event) {
              if (dragging) return false;
              const hit = hitTableEdge(editor, event);
              if (!hit) {
                cb.setCursor("");
                cb.emitGuide(null);
                return false;
              }
              hoverHit = hit;
              cb.setCursor(hit.kind);
              cb.emitGuide({
                kind: hit.kind,
                dragging: false,
                x: hit.x,
                y: hit.y,
                length: hit.length,
                label: null,
              });
              return false;
            },
            pointerleave(_view, event) {
              if (dragging) return false;
              if (
                event.relatedTarget instanceof Element &&
                event.relatedTarget.closest(".table-resize-guide")
              ) {
                return false;
              }
              cb.setCursor("");
              cb.emitGuide(null);
              return false;
            },
            pointerdown(_view, event) {
              if (!editor.isEditable) return false;
              if (dragging) {
                event.preventDefault();
                event.stopPropagation();
                activeCleanup?.();
                return true;
              }
              if (event.button !== 0) return false;
              const hit = hitTableEdge(editor, event);
              if (!hit) return false;
              hoverHit = hit;
              startEdgeDrag(hit, event);
              return true;
            },
            dblclick(_view, event) {
              if (!editor.isEditable) return false;
              const hit = hitTableEdge(editor, event);
              if (!hit) return false;
              autoFitEdge(hit, event);
              return true;
            },
          },
        },
      }),
    ];
  },
});

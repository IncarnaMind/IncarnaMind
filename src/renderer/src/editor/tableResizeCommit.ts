import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { CellSelection, cellAround, TableMap } from "@tiptap/pm/tables";
import { roundPx } from "../../../shared/lengthUnits";
import { asOneStep } from "./editorUndo";
import type {} from "./tableResize";
import {
  equalizeColumns,
  fitTableToContent,
  fitTableToPage,
  widthsAfterColumnInsert,
} from "./tableResizeCalc";
import {
  measureColumnContentWidths,
  measureMaxTableWidth,
  measureMinColWidth,
  notifyTableLayout,
  readCurrentColumnWidths,
  tableScale,
} from "./tableResizeDom";
import { tableNodeColumnWidths } from "./tableView";

export const TABLE_SIZE_ACTIONS = [
  {
    id: "fitToContent",
    command: "table.fitToContent",
    label: "editor.table.fitToContent",
    run: runFitTableToContent,
  },
  {
    id: "fitToPage",
    command: "table.fitToPage",
    label: "editor.table.fitToPage",
    run: runFitTableToPage,
  },
  {
    id: "equalColumns",
    command: "table.equalColumns",
    label: "editor.table.equalColumns",
    run: runEqualizeColumns,
  },
  {
    id: "size",
    command: "table.size",
    label: "editor.table.sizeMenu",
    run: (editor: Editor) => {
      editor.storage.tableResize.openSizePopover?.();
      return true;
    },
  },
] as const;

/** Finds the table node and DOM element holding the editor's current selection. */
export function activeTableTarget(editor: Editor): {
  tablePos: number;
  tableNode: ProseMirrorNode;
  tableEl: HTMLTableElement;
  colIndex: number;
  colRight: number;
  rowIndex: number;
} | null {
  const { selection } = editor.state;
  const $cell =
    selection instanceof CellSelection ? selection.$headCell : cellAround(selection.$head);
  if (!$cell) return null;
  let tableDepth = -1;
  for (let d = $cell.depth; d > 0; d--) {
    if ($cell.node(d).type.name === "table") {
      tableDepth = d;
      break;
    }
  }
  if (tableDepth < 0 || editor.isDestroyed) return null;
  const tablePos = $cell.before(tableDepth);
  const tableNode = $cell.node(tableDepth);
  let dom: globalThis.Node | null;
  try {
    dom = editor.view.nodeDOM(tablePos);
  } catch {
    return null;
  }
  const domEl = dom && dom.nodeType === 1 ? (dom as Element) : null;
  const tableEl =
    domEl?.tagName === "TABLE"
      ? (domEl as HTMLTableElement)
      : (domEl?.querySelector<HTMLTableElement>("table") ?? null);
  if (!tableEl) return null;
  const map = TableMap.get(tableNode);
  const rect = map.findCell($cell.pos - $cell.start(tableDepth));
  return {
    tablePos,
    tableNode,
    tableEl,
    colIndex: rect.left,
    colRight: rect.right,
    rowIndex: rect.top,
  };
}

/** Commits column widths onto every cell of `tablePos` in ONE undo step. */
export function commitTableColumnWidths(
  editor: Editor,
  tablePos: number,
  widths: readonly number[],
): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  const tableNode = editor.state.doc.nodeAt(tablePos);
  if (tableNode?.type.name !== "table") return false;
  const map = TableMap.get(tableNode);
  if (widths.length !== map.width) return false;
  const tableStart = tablePos + 1;
  const rounded = widths.map((w) => roundPx(w));

  let changed = false;
  asOneStep(editor, () => {
    const tr = editor.state.tr;
    const visited = new Set<number>();
    for (let r = 0; r < map.height; r++) {
      for (let c = 0; c < map.width; c++) {
        const offset = map.map[r * map.width + c];
        if (offset === undefined || visited.has(offset)) continue;
        visited.add(offset);
        const cell = tableNode.nodeAt(offset);
        if (!cell) continue;
        const span = Math.max(1, Number(cell.attrs.colspan) || 1);
        const slice = rounded.slice(c, c + span);
        const prev: unknown = cell.attrs.colwidth;
        const same =
          Array.isArray(prev) &&
          prev.length === slice.length &&
          prev.every((v, idx) => v === slice[idx]);
        if (!same) {
          tr.setNodeMarkup(tableStart + offset, undefined, { ...cell.attrs, colwidth: slice });
          changed = true;
        }
      }
    }
    if (changed) editor.view.dispatch(tr);
  });
  if (changed) notifyTableLayout(editor);
  return changed;
}

/** Commits a row's minimum height (or `null` for auto) in ONE undo step. */
export function commitTableRowHeight(
  editor: Editor,
  tablePos: number,
  rowIndex: number,
  height: number | null,
): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  const tableNode = editor.state.doc.nodeAt(tablePos);
  if (tableNode?.type.name !== "table" || rowIndex < 0 || rowIndex >= tableNode.childCount) {
    return false;
  }
  let rowPos = tablePos + 1;
  for (let i = 0; i < rowIndex; i++) rowPos += tableNode.child(i).nodeSize;
  const rowNode = tableNode.child(rowIndex);
  const nextHeight = height === null ? null : roundPx(height);
  if ((rowNode.attrs.height ?? null) === nextHeight && (rowNode.attrs.heightRule ?? null) === null)
    return false;
  asOneStep(editor, () => {
    const tr = editor.state.tr.setNodeMarkup(rowPos, undefined, {
      ...rowNode.attrs,
      height: nextHeight,
      heightRule: null,
    });
    editor.view.dispatch(tr);
  });
  notifyTableLayout(editor);
  return true;
}

/** Commits column widths and optional row height in ONE undo step (for exact-size typing). */
export function commitTableDimensions(
  editor: Editor,
  tablePos: number,
  widths: readonly number[] | null,
  rowHeight: { rowIndex: number; height: number | null } | null,
): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  const tableNode = editor.state.doc.nodeAt(tablePos);
  if (tableNode?.type.name !== "table") return false;
  let changed = false;
  asOneStep(editor, () => {
    const tr = editor.state.tr;
    if (widths) {
      const map = TableMap.get(tableNode);
      if (widths.length === map.width) {
        const tableStart = tablePos + 1;
        const rounded = widths.map((w) => roundPx(w));
        const visited = new Set<number>();
        for (let r = 0; r < map.height; r++) {
          for (let c = 0; c < map.width; c++) {
            const offset = map.map[r * map.width + c];
            if (offset === undefined || visited.has(offset)) continue;
            visited.add(offset);
            const cell = tableNode.nodeAt(offset);
            if (!cell) continue;
            const span = Math.max(1, Number(cell.attrs.colspan) || 1);
            const slice = rounded.slice(c, c + span);
            const prev: unknown = cell.attrs.colwidth;
            const same =
              Array.isArray(prev) &&
              prev.length === slice.length &&
              prev.every((v, idx) => v === slice[idx]);
            if (!same) {
              tr.setNodeMarkup(tableStart + offset, undefined, { ...cell.attrs, colwidth: slice });
              changed = true;
            }
          }
        }
      }
    }
    if (rowHeight && rowHeight.rowIndex >= 0 && rowHeight.rowIndex < tableNode.childCount) {
      let rowPos = tablePos + 1;
      for (let i = 0; i < rowHeight.rowIndex; i++) rowPos += tableNode.child(i).nodeSize;
      const rowNode = tableNode.child(rowHeight.rowIndex);
      const nextHeight = rowHeight.height === null ? null : roundPx(rowHeight.height);
      if ((rowNode.attrs.height ?? null) !== nextHeight) {
        tr.setNodeMarkup(rowPos, undefined, {
          ...rowNode.attrs,
          height: nextHeight,
          heightRule: null,
        });
        changed = true;
      }
    }
    if (changed) editor.view.dispatch(tr);
  });
  if (changed) notifyTableLayout(editor);
  return changed;
}

export function runFitTableToContent(editor: Editor): boolean {
  const target = activeTableTarget(editor);
  if (!target) return false;
  const scale = tableScale(target.tableEl);
  const minW = measureMinColWidth(target.tableEl, scale);
  const maxW = measureMaxTableWidth(editor, target.tableEl, scale);
  const content = measureColumnContentWidths(target.tableNode, target.tableEl, scale);
  const mins = new Array<number>(content.length).fill(minW);
  return commitTableColumnWidths(editor, target.tablePos, fitTableToContent(content, mins, maxW));
}

export function runFitTableToPage(editor: Editor): boolean {
  const target = activeTableTarget(editor);
  if (!target) return false;
  const scale = tableScale(target.tableEl);
  const minW = measureMinColWidth(target.tableEl, scale);
  const wrapper = target.tableEl.closest<HTMLElement>(".tableWrapper");
  const visiblePage = wrapper && wrapper.clientWidth > 0 ? roundPx(wrapper.clientWidth / scale) : 0;
  const maxW = measureMaxTableWidth(editor, target.tableEl, scale);
  const pageW = visiblePage > 0 ? Math.min(visiblePage, maxW) : maxW;
  const current = readCurrentColumnWidths(editor, target.tableNode, target.tableEl, scale);
  const mins = new Array<number>(current.length).fill(minW);
  return commitTableColumnWidths(editor, target.tablePos, fitTableToPage(current, mins, pageW));
}

export function runEqualizeColumns(editor: Editor): boolean {
  const target = activeTableTarget(editor);
  if (!target) return false;
  const scale = tableScale(target.tableEl);
  const minW = measureMinColWidth(target.tableEl, scale);
  const current = readCurrentColumnWidths(editor, target.tableNode, target.tableEl, scale);
  const mins = new Array<number>(current.length).fill(minW);
  return commitTableColumnWidths(editor, target.tablePos, equalizeColumns(current, mins));
}

/** Preserves hand-set column widths when the User inserts a column before or after the cursor. */
export function runAddColumnPreservingWidths(editor: Editor, side: "before" | "after"): boolean {
  const target = activeTableTarget(editor);
  const hadWidths = target ? tableNodeColumnWidths(target.tableNode) : null;
  const scale = target && hadWidths ? tableScale(target.tableEl) : 1;
  const minW = target && hadWidths ? measureMinColWidth(target.tableEl, scale) : 40;
  const maxW = target && hadWidths ? measureMaxTableWidth(editor, target.tableEl, scale) : 680;
  const insertAt = target ? (side === "before" ? target.colIndex : target.colRight) : 0;

  const ok =
    side === "before" ? editor.commands.addColumnBefore() : editor.commands.addColumnAfter();
  if (!ok || !hadWidths || !target) return ok;

  const after = activeTableTarget(editor);
  if (!after) return ok;
  const updated = widthsAfterColumnInsert(hadWidths, insertAt, maxW, minW);
  if (updated.length === TableMap.get(after.tableNode).width) {
    const tableStart = after.tablePos + 1;
    const map = TableMap.get(after.tableNode);
    const tr = editor.state.tr;
    const visited = new Set<number>();
    for (let r = 0; r < map.height; r++) {
      for (let c = 0; c < map.width; c++) {
        const offset = map.map[r * map.width + c];
        if (offset === undefined || visited.has(offset)) continue;
        visited.add(offset);
        const cell = after.tableNode.nodeAt(offset);
        if (!cell) continue;
        const span = Math.max(1, Number(cell.attrs.colspan) || 1);
        tr.setNodeMarkup(tableStart + offset, undefined, {
          ...cell.attrs,
          colwidth: updated.slice(c, c + span),
        });
      }
    }
    editor.view.dispatch(tr);
  }
  return ok;
}

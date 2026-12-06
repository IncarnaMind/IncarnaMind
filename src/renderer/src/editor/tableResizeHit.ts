import type { Editor } from "@tiptap/core";
import { cellAround, TableMap } from "@tiptap/pm/tables";

const COL_HIT_PX = 5;
const ROW_HIT_PX = 4;

export interface EdgeHit {
  kind: "col" | "row";
  tableEl: HTMLTableElement;
  tablePos: number;
  index: number;
  x: number;
  y: number;
  length: number;
}

export function findTableForDom(
  editor: Editor,
  tableEl: HTMLTableElement,
): { tablePos: number; tableNode: NonNullable<ReturnType<typeof editor.state.doc.nodeAt>> } | null {
  if (editor.isDestroyed || !editor.view.dom.contains(tableEl)) return null;
  const wrapper = tableEl.closest(".tableWrapper");
  if (!wrapper || !editor.view.dom.contains(wrapper)) return null;
  const firstCell = tableEl.querySelector<HTMLElement>("td, th");
  if (!firstCell) return null;
  try {
    const $cell = cellAround(editor.state.doc.resolve(editor.view.posAtDOM(firstCell, 0)));
    if (!$cell) return null;
    for (let d = $cell.depth; d > 0; d--) {
      if ($cell.node(d).type.name === "table") {
        const tablePos = $cell.before(d);
        const tableNode = editor.state.doc.nodeAt(tablePos);
        if (tableNode?.type.name === "table") return { tablePos, tableNode };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function hitTableEdge(editor: Editor, event: MouseEvent | PointerEvent): EdgeHit | null {
  if (!editor.isEditable || editor.isDestroyed) return null;
  const target = event.target instanceof Element ? event.target : null;
  if (!target || target.closest(".table-handles, .table-menu-anchor")) return null;
  let cellEl = target.closest<HTMLTableCellElement>("td, th");
  let tableEl = cellEl?.closest<HTMLTableElement>(".tableWrapper > table") ?? null;
  if (!cellEl) {
    const wrapper = target.closest(".tableWrapper");
    const candidate = wrapper?.querySelector<HTMLTableElement>(":scope > table") ?? null;
    if (candidate && editor.view.dom.contains(candidate)) {
      const box = candidate.getBoundingClientRect();
      if (
        event.clientX >= box.left - COL_HIT_PX &&
        event.clientX <= box.right + COL_HIT_PX &&
        event.clientY >= box.top - ROW_HIT_PX &&
        event.clientY <= box.bottom + ROW_HIT_PX
      ) {
        const clampedX = Math.min(box.right - 2, Math.max(box.left + 2, event.clientX));
        const clampedY = Math.min(box.bottom - 2, Math.max(box.top + 2, event.clientY));
        const under = document
          .elementFromPoint(clampedX, clampedY)
          ?.closest<HTMLTableCellElement>("td, th");
        if (under && candidate.contains(under)) {
          cellEl = under;
          tableEl = candidate;
        }
      }
    }
  }
  if (!cellEl || !tableEl || !editor.view.dom.contains(tableEl)) return null;

  const cellBox = cellEl.getBoundingClientRect();
  const nearRight = Math.abs(event.clientX - cellBox.right) <= COL_HIT_PX;
  const nearLeft = Math.abs(event.clientX - cellBox.left) <= COL_HIT_PX;
  const nearBottom = Math.abs(event.clientY - cellBox.bottom) <= ROW_HIT_PX;
  const nearTop = Math.abs(event.clientY - cellBox.top) <= ROW_HIT_PX;
  if (!nearRight && !nearLeft && !nearBottom && !nearTop) return null;

  let $cell: ReturnType<typeof cellAround> = null;
  try {
    $cell = cellAround(editor.state.doc.resolve(editor.view.posAtDOM(cellEl, 0)));
  } catch {
    return null;
  }
  if (!$cell) return null;
  let tableDepth = -1;
  for (let d = $cell.depth; d > 0; d--) {
    if ($cell.node(d).type.name === "table") {
      tableDepth = d;
      break;
    }
  }
  if (tableDepth < 0) return null;
  const tablePos = $cell.before(tableDepth);
  const tableNode = $cell.node(tableDepth);
  const map = TableMap.get(tableNode);
  const rect = map.findCell($cell.pos - $cell.start(tableDepth));
  const tableBox = tableEl.getBoundingClientRect();

  if (nearRight) {
    return {
      kind: "col",
      tableEl,
      tablePos,
      index: rect.right - 1,
      x: cellBox.right,
      y: tableBox.top,
      length: tableBox.height,
    };
  }
  if (nearLeft && rect.left > 0) {
    return {
      kind: "col",
      tableEl,
      tablePos,
      index: rect.left - 1,
      x: cellBox.left,
      y: tableBox.top,
      length: tableBox.height,
    };
  }
  if (nearBottom) {
    return {
      kind: "row",
      tableEl,
      tablePos,
      index: rect.bottom - 1,
      x: tableBox.left,
      y: cellBox.bottom,
      length: tableBox.width,
    };
  }
  if (nearTop && rect.top > 0) {
    return {
      kind: "row",
      tableEl,
      tablePos,
      index: rect.top - 1,
      x: tableBox.left,
      y: cellBox.top,
      length: tableBox.width,
    };
  }
  return null;
}

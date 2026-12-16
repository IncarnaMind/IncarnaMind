import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TableMap } from "@tiptap/pm/tables";
import { WORD_LOOK_ATTRIBUTE } from "../../../core/api";
import { type LengthUnit, lengthUnitFor, roundPx } from "../../../shared/lengthUnits";
import { wordLookOf } from "../../../shared/wordLook";
import { EXPORT_PICTURE_MAX_WIDTH } from "./pictureResize";
import { editorDoc } from "./proposalReview";
import { tableNodeColumnWidths } from "./tableView";

/** Dispatched on `editor.view.dom` during live table drags so margin marks and comments follow cells. */
export const TABLE_LAYOUT_EVENT = "incarnamind:table-layout";

/** Style attribute writes inside a table mid-drag; MarginChecks re-measures once the drag commits. */
export function isLiveTableResizeMutation(record: MutationRecord): boolean {
  return (
    record.type === "attributes" &&
    record.attributeName === "style" &&
    record.target instanceof Element &&
    record.target.closest('table[data-table-dragging="true"]') !== null
  );
}

export function notifyTableLayout(editor: Editor): void {
  if (!editor.isDestroyed) {
    const EventCtor = editor.view.dom.ownerDocument.defaultView?.CustomEvent ?? CustomEvent;
    editor.view.dom.dispatchEvent(new EventCtor(TABLE_LAYOUT_EVENT));
  }
}

export function observeEditorLayout(editor: Editor, onChange: () => void): () => void {
  const dom = editor.view.dom;
  editor.on("update", onChange);
  dom.addEventListener(TABLE_LAYOUT_EVENT, onChange);
  window.addEventListener("resize", onChange);
  return () => {
    dom.removeEventListener(TABLE_LAYOUT_EVENT, onChange);
    if (!editor.isDestroyed) editor.off("update", onChange);
    window.removeEventListener("resize", onChange);
  };
}

/** Reads the User's region length unit from the enclosing editor frame, falling back to `navigator.language`. */
export function editorLengthUnit(element: Element | null): LengthUnit {
  const unit = element?.closest<HTMLElement>("[data-length-unit]")?.dataset.lengthUnit;
  if (unit === "in" || unit === "cm") return unit;
  return lengthUnitFor(typeof navigator !== "undefined" ? navigator.language : "en-GB");
}

/** Returns rendered screen pixels per canonical 96-DPI pixel (1 outside Word look; tracks zoom in Word look). */
export function tableScale(tableEl: HTMLTableElement): number {
  const wordFrame = tableEl.closest(".mind-editor-frame--word");
  if (!wordFrame) return 1;
  const editorDom = tableEl.closest<HTMLElement>(".mind-editor") ?? tableEl;
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:absolute;visibility:hidden;pointer-events:none;width:calc(100 * var(--table-px, 1px));height:0;";
  editorDom.appendChild(probe);
  const measured = probe.getBoundingClientRect().width;
  probe.remove();
  return measured > 0 ? measured / 100 : 1;
}

/** Minimum column width in canonical px: one character (1em) plus the cell's horizontal padding and borders. */
export function measureMinColWidth(tableEl: HTMLTableElement, scale: number): number {
  const cell = tableEl.querySelector<HTMLElement>("td, th");
  if (!cell) return 40;
  const cs = getComputedStyle(cell);
  const pad =
    (Number.parseFloat(cs.paddingLeft) || 0) +
    (Number.parseFloat(cs.paddingRight) || 0) +
    (Number.parseFloat(cs.borderLeftWidth) || 0) +
    (Number.parseFloat(cs.borderRightWidth) || 0);
  const charWidth = Number.parseFloat(cs.fontSize) || 16;
  return Math.max(24, roundPx((pad + charWidth) / scale));
}

/** Minimum row height in canonical px: one line of text plus cell vertical padding and borders. */
export function measureMinRowHeight(tableEl: HTMLTableElement, scale: number): number {
  const cell = tableEl.querySelector<HTMLElement>("td") ?? tableEl.querySelector<HTMLElement>("th");
  if (!cell) return 28;
  const cs = getComputedStyle(cell);
  const pad =
    (Number.parseFloat(cs.paddingTop) || 0) +
    (Number.parseFloat(cs.paddingBottom) || 0) +
    (Number.parseFloat(cs.borderTopWidth) || 0) +
    (Number.parseFloat(cs.borderBottomWidth) || 0);
  const line = Number.parseFloat(cs.lineHeight) || (Number.parseFloat(cs.fontSize) || 16) * 1.4;
  return Math.max(20, roundPx((pad + line) / scale));
}

function contentWidthOf(el: HTMLElement | null): number {
  if (!el) return 0;
  const cs = getComputedStyle(el);
  return Math.max(
    0,
    el.clientWidth -
      (Number.parseFloat(cs.paddingLeft) || 0) -
      (Number.parseFloat(cs.paddingRight) || 0),
  );
}

/**
 * The page's text width in canonical px available to `tableEl`, accounting for Word-look page width,
 * list item indents, and narrow windows.
 */
export function measureMaxTableWidth(
  editor: Editor,
  tableEl: HTMLTableElement,
  scale: number,
): number {
  const editorDom = tableEl.closest<HTMLElement>(".ProseMirror");
  const container = tableEl.closest<HTMLElement>("li") ?? editorDom;
  const containerPx = contentWidthOf(container) / scale;
  const editorPx = contentWidthOf(editorDom) / scale;
  const listIndent = container && container !== editorDom ? Math.max(0, editorPx - containerPx) : 0;

  if (tableEl.closest(".mind-editor-frame--word")) {
    const doc = editorDoc(editor);
    const look = doc ? wordLookOf(doc) : null;
    if (look?.width && look.width > 0) {
      return Math.max(64, roundPx((look.width * 4) / 3 - listIndent));
    }
  }
  const frame = tableEl.closest<HTMLElement>("[data-export-width]");
  const exportWidth = Number(frame?.dataset.exportWidth) || EXPORT_PICTURE_MAX_WIDTH;
  return Math.max(64, roundPx(exportWidth - listIndent));
}

/** Reads the table's current column widths in canonical px (from `colwidth`, Word look, or measured DOM). */
export function readCurrentColumnWidths(
  editor: Editor,
  tableNode: ProseMirrorNode,
  tableEl: HTMLTableElement,
  scale: number,
  storedWidths?: number[] | null,
): number[] {
  const stored = storedWidths === undefined ? tableNodeColumnWidths(tableNode) : storedWidths;
  if (stored) return stored;

  const map = TableMap.get(tableNode);
  if (tableEl.closest(".mind-editor-frame--word")) {
    const lookKey = tableNode.attrs[WORD_LOOK_ATTRIBUTE];
    const doc = editorDoc(editor);
    const lookCols =
      typeof lookKey === "string" && doc ? wordLookOf(doc)?.tables[lookKey]?.columns : undefined;
    if (lookCols && lookCols.length === map.width && lookCols.every((w) => w > 0)) {
      return lookCols.map((pt) => roundPx((pt * 4) / 3));
    }
  }

  const widths = new Array<number>(map.width).fill(0);
  const rows = tableEl.rows;
  for (let r = 0; r < map.height && widths.some((w) => w === 0); r++) {
    const tr = rows[r];
    if (!tr || r >= tableNode.childCount) continue;
    const row = tableNode.child(r);
    let domCellIdx = 0;
    for (let c = 0; c < map.width; c++) {
      const pos = map.map[r * map.width + c];
      if (pos === undefined) continue;
      if (c > 0 && map.map[r * map.width + c - 1] === pos) continue;
      if (r > 0 && map.map[(r - 1) * map.width + c] === pos) continue;
      const cell = domCellIdx < row.childCount ? row.child(domCellIdx) : null;
      const cellEl = tr.cells[domCellIdx++];
      if (!cell || !cellEl) continue;
      const span = Math.max(1, Number(cell.attrs.colspan) || 1);
      if (span === 1 && widths[c] === 0) {
        const w = cellEl.getBoundingClientRect().width / scale;
        if (w > 0) widths[c] = roundPx(w);
      }
    }
  }
  if (widths.some((w) => w === 0)) {
    const cols = tableEl.querySelectorAll<HTMLElement>("colgroup > col");
    const tableW = tableEl.getBoundingClientRect().width / scale || 600;
    const knownSum = widths.reduce((s, w) => s + w, 0);
    const missing = widths.filter((w) => w === 0).length;
    const fallback = Math.max(32, roundPx((tableW - knownSum) / Math.max(1, missing)));
    for (let c = 0; c < map.width; c++) {
      if (widths[c] === 0) {
        const colW = (cols[c]?.getBoundingClientRect().width ?? 0) / scale;
        widths[c] = colW > 0 ? roundPx(colW) : fallback;
      }
    }
  }
  return widths;
}

/** Measures the ideal unwrapped content width (in canonical px) for each requested column. */
export function measureColumnContentWidths(
  tableNode: ProseMirrorNode,
  tableEl: HTMLTableElement,
  scale: number,
  targetCols?: readonly number[],
): number[] {
  const map = TableMap.get(tableNode);
  const wanted = targetCols ? new Set(targetCols) : null;
  const maxWidths = new Array<number>(map.width).fill(0);
  const rows = tableEl.rows;

  const sampledRows = new Set<number>();
  if (map.height <= 60) {
    for (let r = 0; r < map.height; r++) sampledRows.add(r);
  } else {
    for (let r = 0; r < Math.min(30, map.height); r++) sampledRows.add(r);
    const lengths: { r: number; len: number }[] = [];
    for (let r = 30; r < map.height; r++) {
      lengths.push({ r, len: rows[r]?.textContent?.length ?? 0 });
    }
    lengths.sort((a, b) => b.len - a.len);
    for (const item of lengths.slice(0, 30)) sampledRows.add(item.r);
  }

  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;left:-99999px;top:0;visibility:hidden;pointer-events:none;white-space:nowrap;width:max-content;box-sizing:border-box;";
  document.body.appendChild(probe);

  try {
    for (const r of sampledRows) {
      const tr = rows[r];
      if (!tr) continue;
      let domCellIdx = 0;
      for (let c = 0; c < map.width; c++) {
        const pos = map.map[r * map.width + c];
        if (pos === undefined) continue;
        if (c > 0 && map.map[r * map.width + c - 1] === pos) continue;
        if (r > 0 && map.map[(r - 1) * map.width + c] === pos) continue;
        const cell = tableNode.nodeAt(pos);
        const cellEl = tr.cells[domCellIdx++];
        if (!cell || !cellEl) continue;
        const span = Math.max(1, Number(cell.attrs.colspan) || 1);
        if (span > 1 || (wanted && !wanted.has(c))) continue;

        const cs = getComputedStyle(cellEl);
        const pad =
          (Number.parseFloat(cs.paddingLeft) || 0) +
          (Number.parseFloat(cs.paddingRight) || 0) +
          (Number.parseFloat(cs.borderLeftWidth) || 0) +
          (Number.parseFloat(cs.borderRightWidth) || 0);
        probe.style.font = cs.font;
        probe.style.letterSpacing = cs.letterSpacing;
        let widest = 0;
        for (const child of Array.from(cellEl.children)) {
          const clone = child.cloneNode(true) as HTMLElement;
          clone.style.display = "inline-block";
          clone.style.whiteSpace = "nowrap";
          clone.style.margin = "0";
          probe.replaceChildren(clone);
          const w = probe.getBoundingClientRect().width;
          if (w > widest) widest = w;
        }
        const total = roundPx((widest + pad + 4) / scale);
        if (total > (maxWidths[c] as number)) maxWidths[c] = total;
      }
    }
  } finally {
    probe.remove();
  }
  return maxWidths;
}

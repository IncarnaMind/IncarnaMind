import { mergeAttributes } from "@tiptap/core";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { CellSelection, mergeCells, splitCell, TableMap } from "@tiptap/pm/tables";
import type { EditorView, NodeView, ViewMutationRecord } from "@tiptap/pm/view";
import { PROPOSAL_ATTRIBUTE, WORD_LOOK_ATTRIBUTE } from "../../../core/api";
import type { MessageKey } from "../../../shared/i18n";
import { roundPx } from "../../../shared/lengthUnits";
import { readProposalAttribute } from "../../../shared/proposals";

function parseFloatColwidth(element: HTMLElement): number[] | null {
  const attr = element.getAttribute("colwidth");
  if (attr) {
    const parsed = attr.split(",").map((part) => Number.parseFloat(part));
    return parsed.every((n) => Number.isFinite(n) && n > 0) ? parsed : null;
  }
  const row = element.parentElement;
  const table = element.closest("table");
  if (!row || !table) return null;
  const index = Array.from(row.children).indexOf(element);
  const col = table.querySelectorAll("colgroup > col")[index];
  const widthAttr = col?.getAttribute("width");
  if (!widthAttr) return null;
  const parsed = Number.parseFloat(widthAttr);
  return Number.isFinite(parsed) && parsed > 0 ? [parsed] : null;
}

function parseRowHeight(element: HTMLElement): number | null {
  const data = element.getAttribute("data-row-height");
  if (data) {
    const value = Number.parseFloat(data);
    if (Number.isFinite(value) && value > 0) return roundPx(value);
  }
  const styleHeight = element.style.height;
  if (styleHeight?.endsWith("px")) {
    const value = Number.parseFloat(styleHeight);
    if (Number.isFinite(value) && value > 0) return roundPx(value);
  }
  return null;
}

/** Extracts canonical 96-DPI column widths from a table node, or null if not all columns are sized. */
export function tableNodeColumnWidths(node: ProseMirrorNode): number[] | null {
  if (node.childCount === 0) return null;
  const map = TableMap.get(node);
  if (map.width === 0) return null;
  const widths = new Array<number | null>(map.width).fill(null);
  let remaining = map.width;
  for (let r = 0; r < map.height && remaining > 0; r++) {
    const row = node.child(r);
    let cellIdx = 0;
    for (let c = 0; c < map.width && remaining > 0; c++) {
      const pos = map.map[r * map.width + c];
      if (pos === undefined) continue;
      if (c > 0 && map.map[r * map.width + c - 1] === pos) continue;
      if (r > 0 && map.map[(r - 1) * map.width + c] === pos) continue;
      if (cellIdx >= row.childCount) continue;
      const cell = row.child(cellIdx++);
      const cw: unknown = cell.attrs.colwidth;
      if (!Array.isArray(cw)) continue;
      const span = Math.max(1, Number(cell.attrs.colspan) || 1);
      for (let j = 0; j < span && c + j < map.width; j++) {
        const w = cw[j];
        if (widths[c + j] === null && typeof w === "number" && Number.isFinite(w) && w > 0) {
          widths[c + j] = w;
          remaining--;
        }
      }
    }
  }
  if (remaining > 0) return null;
  return widths as number[];
}

/** Applies canonical px column widths onto `<colgroup>` and `<table>` using `--table-px` for Word-look zoom. */
export function applyTableWidthsToDom(
  table: HTMLTableElement,
  colgroup: HTMLTableColElement | HTMLElement,
  colCount: number,
  widths: readonly number[] | null,
): void {
  let next = colgroup.firstChild;
  for (let i = 0; i < colCount; i++) {
    let col: HTMLElement;
    if (next && next.nodeType === 1 && (next as HTMLElement).tagName === "COL") {
      col = next as HTMLElement;
      next = next.nextSibling;
    } else {
      col = colgroup.ownerDocument.createElement("col");
      colgroup.appendChild(col);
    }
    const w = widths?.[i];
    if (w !== undefined && w > 0) {
      const target = `calc(${roundPx(w)} * var(--table-px, 1px))`;
      if (col.style.width !== target) col.style.width = target;
      if (col.style.minWidth) col.style.minWidth = "";
    } else {
      if (col.style.width) col.style.width = "";
      if (col.style.minWidth) col.style.minWidth = "";
    }
  }
  while (next) {
    const after = next.nextSibling;
    next.parentNode?.removeChild(next);
    next = after;
  }
  if (widths && widths.length === colCount) {
    const total = roundPx(widths.reduce((sum, w) => sum + w, 0));
    table.dataset.colWidths = "true";
    const target = `calc(${total} * var(--table-px, 1px))`;
    if (table.style.width !== target) table.style.width = target;
    if (table.style.minWidth) table.style.minWidth = "";
  } else {
    delete table.dataset.colWidths;
    if (table.style.width) table.style.width = "";
    if (table.style.minWidth) table.style.minWidth = "";
  }
}

function syncTableAlign(table: HTMLTableElement, align: unknown): void {
  if (align === "center" || align === "right") {
    table.dataset.tableAlign = align;
  } else {
    delete table.dataset.tableAlign;
  }
}

/**
 * Draws a Note table with support for Word-look zoom, explicit hand-set column widths,
 * table alignment (`center`/`right`), and fast live-drag DOM updates without rebuilding nodes.
 */
export class ResizableTableView implements NodeView {
  node: ProseMirrorNode;
  readonly dom: HTMLDivElement;
  readonly table: HTMLTableElement;
  readonly colgroup: HTMLElement;
  readonly contentDOM: HTMLTableSectionElement;

  constructor(
    node: ProseMirrorNode,
    _cellMinWidth: number,
    _view?: EditorView,
    HTMLAttributes: Record<string, unknown> = {},
  ) {
    this.node = node;
    this.dom = document.createElement("div");
    this.dom.className = "tableWrapper";
    this.table = this.dom.appendChild(document.createElement("table"));
    for (const [key, value] of Object.entries(HTMLAttributes)) {
      if (value !== undefined && value !== null) {
        if (key === "style") this.table.style.cssText = String(value);
        else this.table.setAttribute(key, String(value));
      }
    }
    this.colgroup = this.table.appendChild(document.createElement("colgroup"));
    this.sync();
    this.contentDOM = this.table.appendChild(document.createElement("tbody"));
  }

  private sync(): void {
    const colCount = this.node.childCount > 0 ? TableMap.get(this.node).width : 0;
    const widths = tableNodeColumnWidths(this.node);
    applyTableWidthsToDom(this.table, this.colgroup, colCount, widths);
    syncTableAlign(this.table, this.node.attrs.align);
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false;
    if (node.attrs[WORD_LOOK_ATTRIBUTE] !== this.node.attrs[WORD_LOOK_ATTRIBUTE]) return false;
    this.node = node;
    if (this.table.dataset.tableDragging !== "true") this.sync();
    return true;
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    const target = mutation.target;
    if (this.dom.contains(target) && !this.contentDOM.contains(target)) {
      return (
        mutation.type === "attributes" ||
        mutation.type === "childList" ||
        mutation.type === "characterData"
      );
    }
    if (
      this.table.dataset.tableDragging === "true" &&
      mutation.type === "attributes" &&
      mutation.attributeName === "style" &&
      target.nodeType === 1 &&
      (target as Element).tagName === "TR"
    ) {
      return true;
    }
    return false;
  }
}

/**
 * Reason Merge cells is unavailable for the current selection, or null when allowed: every
 * selected cell must be of one kind (all the User's, or all of the same pending suggestion).
 */
const proposalKey = (node: ProseMirrorNode) => {
  const ref = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
  return ref ? `${ref.id}:${ref.kind}` : "";
};

export function mergeCellsReason(state: EditorState): MessageKey | null {
  const { selection } = state;
  if (!(selection instanceof CellSelection)) return null;
  const $cell = selection.$anchorCell;
  let depth = $cell.depth;
  while (depth > 0 && $cell.node(depth).type.name !== "table") depth--;
  const table = depth > 0 ? $cell.node(depth) : null;
  const map = table ? TableMap.get(table) : null;
  const start = table ? $cell.start(depth) : 0;
  const colRef = new Map<number, string>();
  if (table && map) {
    for (const pos of new Set(map.map)) {
      const cell = table.nodeAt(pos);
      const key = cell && Number(cell.attrs.colspan ?? 1) === 1 ? proposalKey(cell) : "";
      if (key) colRef.set(map.findCell(pos).left, key);
    }
  }
  const kinds = new Set<string>();
  selection.forEachCell((cell, pos) => {
    const colKey =
      proposalKey(cell) || (map ? (colRef.get(map.findCell(pos - start).left) ?? "") : "");
    kinds.add(`${colKey}|${proposalKey(state.doc.resolve(pos).parent)}`);
  });
  return kinds.size > 1 ? "edit.problem.has-proposals" : null;
}

export const ResizableTable = Table.extend({
  addCommands() {
    return {
      ...this.parent?.(),
      mergeCells:
        () =>
        ({ state, dispatch }) =>
          mergeCellsReason(state) === null && mergeCells(state, dispatch),
      mergeOrSplit:
        () =>
        ({ state, dispatch }) =>
          (mergeCellsReason(state) === null && mergeCells(state, dispatch)) ||
          splitCell(state, dispatch),
    };
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      align: {
        default: null,
        parseHTML: (element: HTMLElement) => {
          const val = element.getAttribute("data-table-align");
          return val === "center" || val === "right" ? val : null;
        },
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes.align === "center" || attributes.align === "right"
            ? { "data-table-align": attributes.align }
            : {},
      },
    };
  },
});

export const ResizableTableRow = TableRow.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      height: {
        default: null,
        parseHTML: (element: HTMLElement) => parseRowHeight(element),
        renderHTML: (attributes: Record<string, unknown>) => {
          const h = attributes.height;
          if (typeof h === "number" && Number.isFinite(h) && h > 0) {
            return {
              "data-row-height": String(roundPx(h)),
              style: `height: calc(${roundPx(h)} * var(--table-px, 1px))`,
            };
          }
          return {};
        },
      },
      heightRule: {
        default: null,
        parseHTML: (element: HTMLElement) =>
          element.getAttribute("data-row-height-rule") === "exact" ? "exact" : null,
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes.heightRule === "exact" ? { "data-row-height-rule": "exact" } : {},
      },
    };
  },
  renderHTML({ HTMLAttributes }) {
    return ["tr", mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0];
  },
});

const floatColwidthAttr = () => ({
  default: null,
  parseHTML: (element: HTMLElement) => parseFloatColwidth(element),
  renderHTML: (attributes: Record<string, unknown>) => {
    const cw = attributes.colwidth;
    if (!Array.isArray(cw) || cw.length === 0) return {};
    return { colwidth: cw.join(",") };
  },
});

export const ResizableTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      colwidth: floatColwidthAttr(),
    };
  },
});

export const ResizableTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      colwidth: floatColwidthAttr(),
    };
  },
});

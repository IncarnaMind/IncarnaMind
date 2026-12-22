import type { Editor } from "@tiptap/core";
import { FOOTNOTE_NODE } from "../../../core/api";
import { resolveDocPos } from "./docPos";

/**
 * Where the check marks in the margin stand (DESIGN.md, Check marks, at 760px
 * and wider): each level with the line its sentence starts on, the first 8px
 * after the measure. Sentences that start on one line put their marks side by
 * side, in reading order, 4px apart; a mark that would end within 8px of the
 * pane's edge goes under the line's first mark, 4px below, and a mark below it
 * that it would overlap moves down. A sentence not checked yet takes no room
 * (#1941). Under 760px the marks stand in the text instead, and none of this
 * applies. See `MarginChecks`.
 */
export const MARK_HEIGHT = 18;
/** Between two marks, side by side or stacked. */
export const MARK_GAP = 4;
/** A mark that would end nearer than this to the pane's edge goes under the line's first. */
export const EDGE_GAP = 8;
/** Furthest a margin check mark may reach when Change Cards stand in the same margin (#3655). */
export const MARGIN_CARDS_EDGE = 56;
/** Right edge for margin check marks: stays clear of Change Cards when they sit beside the Note. */
export function marginCheckEdge(
  column: HTMLElement,
  paneRight: number | undefined,
  rect: DOMRect,
): number {
  const natural = (paneRight ?? rect.right) - rect.left - EDGE_GAP;
  return column.parentElement?.hasAttribute("data-margin-cards")
    ? Math.min(natural, MARGIN_CARDS_EDGE)
    : natural;
}
/** A plain ✓'s width before it has rendered: 3px padding, its 11px icon and 5px padding. */
export const PLAIN_MARK_WIDTH = 19;

/** A mark's sentence, as the margin sees it. */
export interface MarkLine {
  /** The sentence's first line, from the top of the check column. */
  top: number;
  bottom: number;
  /** That line's vertical middle. */
  middle: number;
  /** Where the sentence starts, from the left of the text: its reading order on the line. */
  left: number;
  /** The mark's rendered width. */
  width: number;
  /** A sentence not checked yet: its hidden button takes no room. */
  silent: boolean;
}

/** The room the marks stand in, from the measure's right edge. */
export interface MarginRoom {
  /** The first mark's left edge. */
  gap: number;
  /** The furthest a mark's right edge may reach: the pane's edge less `EDGE_GAP`. */
  edge: number;
}

export interface MarkSpot {
  top: number;
  left: number;
}

/** Whether a sentence's first line is the line's: they overlap by more than half the shorter. */
function onOneLine(
  line: { top: number; bottom: number },
  mark: { top: number; bottom: number },
): boolean {
  return (
    Math.min(line.bottom, mark.bottom) - Math.max(line.top, mark.top) >
    Math.min(line.bottom - line.top, mark.bottom - mark.top) / 2
  );
}

/**
 * The top and left of each mark, in the order given. Lines run top to bottom;
 * a line's marks keep its own top unless a stack above reaches into it, and
 * then they all move down together, staying level with their sentence.
 */
export function placeMarginMarks(marks: readonly MarkLine[], room: MarginRoom): MarkSpot[] {
  const spots: MarkSpot[] = marks.map(() => ({ top: 0, left: room.gap }));
  const order = marks
    .map((mark, index) => ({ mark, index }))
    .sort((a, b) => a.mark.middle - b.mark.middle);
  const lines: { of: { mark: MarkLine; index: number }[]; top: number; bottom: number }[] = [];
  for (const each of order) {
    const line = lines.at(-1);
    if (line && onOneLine(line, each.mark)) {
      line.of.push(each);
      line.top = Math.min(line.top, each.mark.top);
      line.bottom = Math.max(line.bottom, each.mark.bottom);
    } else {
      lines.push({ of: [each], top: each.mark.top, bottom: each.mark.bottom });
    }
  }
  let bottom = Number.NEGATIVE_INFINITY;
  for (const line of lines) {
    const top = Math.max(
      Math.round(Math.min(...line.of.map(({ mark }) => mark.middle)) - MARK_HEIGHT / 2),
      bottom + MARK_GAP,
    );
    const reading = [...line.of].sort((a, b) => a.mark.left - b.mark.left);
    const wrapped: { mark: MarkLine; index: number }[] = [];
    let x = room.gap;
    let placed = 0;
    for (const each of reading) {
      const { mark, index } = each;
      if (mark.silent) {
        spots[index] = { top, left: room.gap };
        continue;
      }
      if (wrapped.length === 0 && (placed === 0 || x + mark.width <= room.edge)) {
        spots[index] = { top, left: x };
        x += mark.width + MARK_GAP;
        placed++;
        bottom = Math.max(bottom, top + MARK_HEIGHT);
      } else wrapped.push(each);
    }
    // A mark that didn't fit goes under the line's first mark, 4px below it, and every later mark
    // under the one before, so the line's own marks stay in reading order.
    wrapped.forEach(({ index }, at) => {
      const wrappedTop = top + (at + 1) * (MARK_HEIGHT + MARK_GAP);
      spots[index] = { top: wrappedTop, left: room.gap };
      bottom = Math.max(bottom, wrappedTop + MARK_HEIGHT);
    });
  }
  return spots;
}

/** Marks in the text that end at one place, as a footnote's do at its number, side by side in the order given. */
export function placeInlineMarks(
  marks: readonly { top: number; left: number; width: number; silent: boolean }[],
): MarkSpot[] {
  const taken = new Map<string, number>();
  return marks.map(({ top, left, width, silent }) => {
    const place = `${top}:${left}`;
    const before = taken.get(place) ?? 0;
    if (!silent) taken.set(place, before + width + MARK_GAP);
    return { top, left: left + before };
  });
}

/** Finds a rendered margin mark button by its `data-mark-key` without CSS escaping. */
export function markButtonFor(layer: HTMLElement | null, key: string): HTMLButtonElement | null {
  if (!layer) return null;
  for (const child of layer.children) {
    if (child instanceof HTMLButtonElement && child.dataset.markKey === key) return child;
  }
  return null;
}

/**
 * Places file-check margin marks left of their block, staggering horizontally by `room` whenever
 * another placed mark overlaps vertically (`|a.top - b.top| < MARK_HEIGHT`) and horizontally. A
 * mark with no room before `leftEdge`, where the view ends, goes over the block's own margin.
 */
export function layoutFileMarks<T>(
  entries: readonly { item: T; top: number; blockLeft: number }[],
  room: number,
  leftEdge: number,
): { item: T; top: number; left: number }[] {
  const placed: { item: T; top: number; left: number }[] = [];
  for (const entry of entries) {
    let left = Math.round(entry.blockLeft - room);
    let step = -room;
    while (
      placed.some(
        (other) =>
          Math.abs(other.top - entry.top) < MARK_HEIGHT && Math.abs(other.left - left) < room,
      )
    ) {
      left += step;
      if (step < 0 && left < leftEdge) {
        left = Math.round(entry.blockLeft);
        step = room;
      }
    }
    placed.push({ item: entry.item, top: entry.top, left });
  }
  return placed;
}

export interface TableCellTarget {
  kind: "tableCell";
  cellAt: number;
  cellDom: HTMLElement;
  rowAt: number;
  rowDom: HTMLElement;
  tableAt: number;
  tableDom: HTMLElement;
}

export interface BlockTarget {
  kind: "block";
  at: number;
  dom: HTMLElement;
}

export type TouchedTarget = TableCellTarget | BlockTarget;

/** The text block or table cell (with its row and table) a position belongs to, or null if out of range (#1741). */
export function marginTargetAt(
  editor: Pick<Editor, "state" | "view">,
  pos: number,
): TouchedTarget | null {
  const { doc } = editor.state;
  const $pos = resolveDocPos(doc, pos);
  if (!$pos) return null;
  const inside = footnoteMarkerAt(editor, pos)?.at ?? pos;
  const $inside = doc.resolve(inside);
  const text =
    $inside.depth > 0 && $inside.parent.isTextblock
      ? $inside.before()
      : $pos.nodeAfter?.isTextblock
        ? pos
        : null;
  if (text === null) return null;
  const $text = resolveDocPos(doc, text);
  if (!$text) return null;
  let tableAt: number | null = null;
  let rowAt: number | null = null;
  let cellAt: number | null = null;
  for (let depth = 1; depth <= $text.depth; depth++) {
    const role = $text.node(depth).type.spec.tableRole;
    if (role === "table" && tableAt === null) tableAt = $text.before(depth);
    else if (role === "row") rowAt = $text.before(depth);
    else if (role === "cell" || role === "header_cell") cellAt = $text.before(depth);
  }
  if (tableAt !== null) {
    const tableDom = editor.view.nodeDOM(tableAt);
    if (!(tableDom instanceof HTMLElement)) return null;
    if (rowAt !== null && cellAt !== null) {
      const rowDom = editor.view.nodeDOM(rowAt);
      const cellDom = editor.view.nodeDOM(cellAt);
      if (rowDom instanceof HTMLElement && cellDom instanceof HTMLElement) {
        return { kind: "tableCell", cellAt, cellDom, rowAt, rowDom, tableAt, tableDom };
      }
    }
    return { kind: "block", at: tableAt, dom: tableDom };
  }
  const dom = editor.view.nodeDOM(text);
  return dom instanceof HTMLElement ? { kind: "block", at: text, dom } : null;
}

/** A sentence's box on the page; null when its text isn't drawn. */
export interface SentenceBox {
  top: number;
  bottom: number;
  at: number;
}

function drawnBox(top: number, bottom: number, at: number): SentenceBox | null {
  return bottom > top ? { top, bottom, at } : null;
}

/** The marker of the footnote whose text a position is in; null elsewhere. */
export function footnoteMarkerAt(
  { state }: Pick<Editor, "state">,
  pos: number,
): { at: number; to: number } | null {
  const $pos = resolveDocPos(state.doc, pos);
  if ($pos?.parent.type.name !== FOOTNOTE_NODE || $pos.depth === 0) return null;
  return { at: $pos.before(), to: $pos.after() };
}

/** A footnote's marker on the line of the words it stands after: raised, it would lift the line's marks. */
function markerBox(editor: Editor, at: number): SentenceBox | null {
  const dom = editor.view.nodeDOM(at);
  if (!(dom instanceof Element)) return null;
  const rect = dom.getBoundingClientRect();
  const words = editor.view.coordsAtPos(at, -1);
  const line = words.top < rect.bottom && rect.top < words.bottom ? words : rect;
  return drawnBox(line.top, line.bottom, rect.left);
}

/** The first line's box at a position, from the editor's DOM; null when the sentence isn't drawn. */
export function startOfSentence(editor: Editor, from: number, to: number): SentenceBox | null {
  const marker = footnoteMarkerAt(editor, from);
  if (marker) return markerBox(editor, marker.at);
  const coords = editor.view.coordsAtPos(from, 1);
  const drawn = drawnBox(coords.top, coords.bottom, coords.left);
  if (drawn) return drawn;
  // The words a waiting change replaces are drawn as none: the sentence's first drawn box is the
  // line its new words stand on, where the mark stands as it does in a folded margin (#2313).
  const start = editor.view.domAtPos(from);
  const end = editor.view.domAtPos(to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const [first] = [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 1);
  return first ? { top: first.top, bottom: first.bottom, at: first.left } : null;
}

/** The last character's own box, after which a folded Mind's mark stands (its reserved room follows it). */
export function endOfSentence(editor: Editor, sentenceEnd: number): SentenceBox | null {
  const to = footnoteMarkerAt(editor, sentenceEnd)?.to ?? sentenceEnd;
  // A Citation or another inline node is a composite: its inner box can end inside its own pill,
  // so the mark measures the node's outer box, less the room the sentence keeps after it.
  const atom = editor.state.doc.resolve(to).nodeBefore;
  if (atom && !atom.isText) {
    const at = to - atom.nodeSize;
    const dom = editor.view.nodeDOM(at);
    if (dom instanceof Element) {
      const rect = dom.getBoundingClientRect();
      const right = rect.right - (Number.parseFloat(getComputedStyle(dom).paddingRight) || 0);
      const line = atom.type.name === FOOTNOTE_NODE ? (markerBox(editor, at) ?? rect) : rect;
      return drawnBox(line.top, line.bottom, right);
    }
  }
  const start = editor.view.domAtPos(to - 1);
  const end = editor.view.domAtPos(to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const [rect] = [...range.getClientRects()].slice(-1);
  if (!rect) {
    const coords = editor.view.coordsAtPos(to, -1);
    return drawnBox(coords.top, coords.bottom, coords.left);
  }
  return drawnBox(rect.top, rect.bottom, rect.right);
}

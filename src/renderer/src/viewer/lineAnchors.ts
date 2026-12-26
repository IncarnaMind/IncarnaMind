import { type RefObject, useLayoutEffect, useMemo, useRef } from "react";

/**
 * Whatever holds a place inside a Transcript line's text points at the line's DOM nodes: Find's
 * highlights, a Citation's quote mark, the person's selection. A line whose DOM changes form (one
 * text run while its Meeting is in progress, an element a word after, #4351) leaves all of them
 * pointing at nodes that are gone.
 *
 * Each of them registers here how to put itself back. `form` names how the lines are made; when
 * it changes, the hook's layout effect runs once the new nodes are in, in the same commit and so
 * the same frame, and puts every registered place back, then the selection. A new thing that
 * anchors in a line's text registers with `useLineAnchor` and cannot miss the change.
 */
export type AnchorPhase = "marks" | "ranges";

/** Marks change the DOM, so they go first: what points at nodes after them is made over them. */
const PHASES: readonly AnchorPhase[] = ["marks", "ranges"];

export interface LineAnchors {
  /** Calls `put` when the lines change form, after the phases before it; returns how to stop. */
  register(phase: AnchorPhase, put: () => void): () => void;
}

interface Spot {
  line: string | null;
  at: number;
  node: Node;
  offset: number;
}

interface HeldSelection {
  anchor: Spot;
  focus: Spot;
}

/** A boundary of the selection: by its line and its offset in the line's text, else by its node. */
function spotAt(root: HTMLElement, node: Node, offset: number): Spot {
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  const line = element?.closest<HTMLElement>("[data-line]");
  if (!line || !root.contains(line)) return { line: null, at: 0, node, offset };
  const before = line.ownerDocument.createRange();
  before.setStart(line, 0);
  before.setEnd(node, offset);
  return { line: line.dataset.line ?? null, at: before.toString().length, node, offset };
}

function holdSelection(root: HTMLElement | null): HeldSelection | null {
  const selection = globalThis.getSelection?.();
  if (!root || !selection || selection.rangeCount === 0) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!anchorNode || !focusNode || !root.contains(anchorNode) || !root.contains(focusNode)) {
    return null;
  }
  return {
    anchor: spotAt(root, anchorNode, anchorOffset),
    focus: spotAt(root, focusNode, focusOffset),
  };
}

function sizeOf(node: Node): number {
  return node.nodeType === 3 ? (node as Text).data.length : node.childNodes.length;
}

function pointOf(root: HTMLElement, spot: Spot): [Node, number] | null {
  if (spot.line === null) {
    return spot.node.isConnected ? [spot.node, Math.min(spot.offset, sizeOf(spot.node))] : null;
  }
  const line = root.querySelector<HTMLElement>(`[data-line="${CSS.escape(spot.line)}"]`);
  if (!line) return null;
  const walker = line.ownerDocument.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let before = 0;
  let last: Text | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    last = text;
    if (before + text.data.length >= spot.at) return [text, spot.at - before];
    before += text.data.length;
  }
  return last ? [last, last.data.length] : [line, 0];
}

/** Puts the selection back where it was, or collapses it to the end of it that is still there. */
function restoreSelection(root: HTMLElement | null, held: HeldSelection | null): void {
  const selection = globalThis.getSelection?.();
  if (!root || !held || !selection) return;
  const anchor = pointOf(root, held.anchor);
  const focus = pointOf(root, held.focus);
  const from = anchor ?? focus;
  const to = focus ?? anchor;
  if (!from || !to) return;
  selection.setBaseAndExtent(from[0], from[1], to[0], to[1]);
}

/**
 * The registry of what is anchored in the lines under `list`, and the one place that puts it back
 * when `form` changes. The selection is read in the render that changes `form`, while the old
 * nodes are still there, and restored after the others.
 */
export function useLineAnchors(list: RefObject<HTMLElement | null>, form: string): LineAnchors {
  const entries = useRef(new Set<{ phase: AnchorPhase; put: () => void }>());
  const anchors = useMemo<LineAnchors>(
    () => ({
      register(phase, put) {
        const entry = { phase, put };
        entries.current.add(entry);
        return () => {
          entries.current.delete(entry);
        };
      },
    }),
    [],
  );
  const shown = useRef(form);
  const held = useRef<HeldSelection | null>(null);
  if (shown.current !== form) held.current = holdSelection(list.current);
  useLayoutEffect(() => {
    if (shown.current === form) {
      held.current = null;
      return;
    }
    shown.current = form;
    for (const phase of PHASES) {
      for (const entry of entries.current) if (entry.phase === phase) entry.put();
    }
    restoreSelection(list.current, held.current);
    held.current = null;
  }, [form, list]);
  return anchors;
}

/** Registers `put` with the lines' anchors for as long as the caller is mounted. */
export function useLineAnchor(anchors: LineAnchors, phase: AnchorPhase, put: () => void): void {
  const latest = useRef(put);
  latest.current = put;
  useLayoutEffect(() => anchors.register(phase, () => latest.current()), [anchors, phase]);
}

/**
 * Scrolls `scroller` so `target` sits a third down the viewport, even when `element` lives in an
 * off-screen `content-visibility: auto` turn whose inner range rect is zero before scrolling.
 */
export function scrollTranscriptTo(
  scroller: HTMLElement,
  target: { getBoundingClientRect(): DOMRect },
  element: Element,
  onlyIfOutside = false,
): void {
  const view = scroller.getBoundingClientRect();
  let rect = target.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    const container =
      element.closest("[data-turn-group]") ?? element.closest("[data-turn]") ?? element;
    const box = container.getBoundingClientRect();
    scroller.scrollTop = Math.max(0, scroller.scrollTop + box.top - view.top - view.height / 3);
    rect = target.getBoundingClientRect();
  }
  if (rect.width === 0 && rect.height === 0) return;
  if (onlyIfOutside && rect.top >= view.top + 48 && rect.bottom <= view.bottom - 48) return;
  scroller.scrollTop = Math.max(0, scroller.scrollTop + rect.top - view.top - view.height / 3);
}

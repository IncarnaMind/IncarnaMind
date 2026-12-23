import { flip, type Middleware, offset, shift, size, type VirtualElement } from "@floating-ui/dom";
import { clearOfTheSource } from "./fileCardPlace";

/** The room a card keeps from the window's edge, the check badge, and the Note's input. */
const GAP = 8;

type Rect = { left: number; top: number; right: number; bottom: number };

/** Direct element child of `parent` carrying `className`, avoiding deep scans of the Note text (#3943). */
function directChildWithClass(parent: Element, className: string): HTMLElement | null {
  for (const child of parent.children) {
    if (child instanceof HTMLElement && child.classList.contains(className)) return child;
  }
  return null;
}

/**
 * The Note's input box at the foot of the page that holds `anchor`, when it floats over the Note
 * (not when docked in the window's left conversation column). Cards hanging from the Note's text
 * keep clear of it so it stays clickable (#3919).
 */
export function noteAskBoxOf(anchor: Element | VirtualElement): HTMLElement | null {
  const context = anchor instanceof Element ? anchor : anchor.contextElement;
  const page = context?.closest(".mind-tab-page");
  if (!page) return null;
  const askFoot = directChildWithClass(page, "note-ask-foot");
  if (askFoot) {
    return askFoot.querySelector<HTMLElement>(
      '[data-testid="note-ask"] > [data-testid="note-ask-box"]',
    );
  }
  return page.querySelector<HTMLElement>('[data-testid="note-ask"] > [data-testid="note-ask-box"]');
}

/** Bottom edge of the tab strip above `anchor`, when inside a tab group and not a dialog (#4309). */
function tabStripBottomOf(anchor: Element | VirtualElement): number {
  const context = anchor instanceof Element ? anchor : anchor.contextElement;
  if (!context || context.closest("dialog[open]")) return 0;
  const strip = context
    .closest('[data-testid="tab-group"]')
    ?.querySelector<HTMLElement>('[data-testid="tab-strip"]');
  const rect = strip?.getBoundingClientRect();
  return rect && rect.bottom > rect.top ? Math.ceil(rect.bottom) : 0;
}

function paddingForBox(
  box: Rect | null | undefined,
  topEdge = GAP,
): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  const bottom =
    box && box.bottom - box.top > 0 && typeof window !== "undefined"
      ? Math.max(GAP, Math.ceil(window.innerHeight - box.top) + GAP)
      : GAP;
  return { top: Math.max(GAP, topEdge), right: GAP, bottom, left: GAP };
}

/**
 * Viewport padding for cards anchored inside a Note: leaves `GAP` below the tab strip (#4309) and
 * above the floating Note input box at the bottom so `flip`, `size` and `shift` stay clear (#3919).
 */
export function noteCardPadding(anchor: Element | VirtualElement): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  const topEdge = Math.max(GAP, tabStripBottomOf(anchor) + GAP);
  return paddingForBox(noteAskBoxOf(anchor)?.getBoundingClientRect(), topEdge);
}

/**
 * Keeps a card sideways inside `column` (`.mind-measure`) when it fits there, else inside `page`
 * (`.mind-tab-page`) with `GAP` on each side when it fits; otherwise leaves `x` for `shift` (#4309).
 */
export function clampedToColumn(
  x: number,
  width: number,
  column: Rect | null | undefined,
  page: Rect | null | undefined,
): number | null {
  if (column && column.right - column.left >= width) {
    const clamped = Math.min(Math.max(x, column.left), column.right - width);
    return clamped !== x ? clamped : null;
  }
  if (page && page.right - page.left >= width + GAP * 2) {
    const clamped = Math.min(Math.max(x, page.left + GAP), page.right - GAP - width);
    return clamped !== x ? clamped : null;
  }
  return null;
}

function stayInColumn(anchor: Element | VirtualElement): Middleware {
  return {
    name: "stayInColumn",
    fn({ x, rects }) {
      const context = anchor instanceof Element ? anchor : anchor.contextElement;
      if (!context || context.closest("dialog[open]") || context.closest(".margin-checks")) {
        return {};
      }
      const next = clampedToColumn(
        x,
        rects.floating.width,
        context.closest(".mind-measure")?.getBoundingClientRect(),
        context.closest(".mind-tab-page")?.getBoundingClientRect(),
      );
      return next !== null ? { x: next } : {};
    },
  };
}

/**
 * Where a sentence's check card or Citation card goes: under its anchor, flipped above when the
 * window or the Note's input leaves no room below, no taller than the room on that side (below the
 * tab strip), inside the Note's column where it fits, and clear of the check badge (#1686) and Note
 * input (#3919, #4309).
 */
export function claimCardPlace(anchor: Element | VirtualElement): Middleware[] {
  const box = noteAskBoxOf(anchor)?.getBoundingClientRect() ?? null;
  const topEdge = Math.max(GAP, tabStripBottomOf(anchor) + GAP);
  const padding = paddingForBox(box, topEdge);
  return [
    ...clearOfTheSource(anchor),
    offset(4),
    flip({ padding }),
    size({
      padding,
      apply({ availableHeight, elements }) {
        const next = `${Math.max(0, Math.round(availableHeight))}px`;
        if (elements.floating.style.getPropertyValue("--card-room") !== next) {
          elements.floating.style.setProperty("--card-room", next);
        }
      },
    }),
    stayInColumn(anchor),
    shift({ padding }),
    clearOfBadge(anchor, topEdge),
    clearOfNoteAsk(anchor, box, topEdge),
  ];
}

/**
 * Where a card at `card` goes so it doesn't cover `badge`, all in viewport
 * pixels, with `markTop` where its mark starts: above the mark or the badge,
 * else left of the badge, else up clear of it. Null when the card is already
 * clear, or there is nowhere to go.
 */
export function movedClearOfBadge(
  card: { x: number; y: number; width: number; height: number },
  markTop: number,
  badge: Rect,
  topEdge = GAP,
): { x?: number; y?: number } | null {
  const { x, y, width, height } = card;
  const apart =
    x + width <= badge.left || x >= badge.right || y + height <= badge.top || y >= badge.bottom;
  if (apart) return null;
  const above = Math.min(markTop, badge.top) - GAP - height;
  if (above >= topEdge) return { y: above };
  const aside = badge.left - GAP - width;
  if (aside >= GAP) return { x: aside };
  const lower = badge.top - GAP - height;
  return lower >= topEdge ? { y: lower } : null;
}

/**
 * Where a card at `card` goes so it doesn't cover the Note's input box `box`, all in viewport
 * pixels, with `markTop` where its mark starts: above its mark (and `box`), else immediately above
 * `box`, clamped to `topEdge` from the top edge. Null when already clear.
 */
export function movedClearOfNoteAsk(
  card: { x: number; y: number; width: number; height: number },
  markTop: number,
  box: Rect,
  topEdge = GAP,
): { y: number } | null {
  const { x, y, width, height } = card;
  const apart = x + width <= box.left || x >= box.right || y + height <= box.top || y >= box.bottom;
  if (apart) return null;
  const above = Math.min(markTop, box.top) - GAP - height;
  if (above >= topEdge) return { y: above };
  return { y: Math.max(topEdge, box.top - GAP - height) };
}

/**
 * Where the Note's Check stands, which a card keeps clear of: with the Note's own controls in its
 * tab strip (#3765, #3794), or at the page's foot.
 */
export function badgeCorner(anchor: Element | VirtualElement): Element | null | undefined {
  const context = anchor instanceof Element ? anchor : anchor.contextElement;
  const page = context?.closest(".mind-tab-page");
  if (!page) return undefined;
  const sheet = directChildWithClass(page, "mind-tab-sheet");
  if (sheet) {
    const slot = directChildWithClass(sheet, "mind-foot-slot");
    const footBadge = slot ? directChildWithClass(slot, "mind-foot-badge") : null;
    if (footBadge?.querySelector(".note-check")) return footBadge;
  } else {
    const footCheck = page.querySelector(".mind-foot-badge .note-check");
    const footBadge = footCheck?.closest(".mind-foot-badge");
    if (footBadge) return footBadge;
  }
  const controls = page
    .closest('[data-testid="tab-group"]')
    ?.querySelector('[data-testid="note-controls"]');
  const headCheck = controls?.querySelector(".note-head-badge .note-check");
  return headCheck?.closest(".note-head-badge") ?? undefined;
}

/** Moves a card off the Note's Check, as `movedClearOfBadge` says. */
export function clearOfBadge(anchor: Element | VirtualElement, topEdge = GAP): Middleware {
  return {
    name: "clearOfBadge",
    fn({ x, y, rects }) {
      const badge = badgeCorner(anchor)?.querySelector(".note-check")?.getBoundingClientRect();
      if (!badge) return {};
      const { width, height } = rects.floating;
      return movedClearOfBadge({ x, y, width, height }, rects.reference.y, badge, topEdge) ?? {};
    },
  };
}

/** Moves a card off the floating Note input box, as `movedClearOfNoteAsk` says (#3919). */
export function clearOfNoteAsk(
  anchor: Element | VirtualElement,
  measuredBox?: DOMRect | null,
  topEdge = GAP,
): Middleware {
  return {
    name: "clearOfNoteAsk",
    fn({ x, y, rects }) {
      const box =
        measuredBox !== undefined ? measuredBox : noteAskBoxOf(anchor)?.getBoundingClientRect();
      if (!box || box.height === 0) return {};
      const { width, height } = rects.floating;
      return movedClearOfNoteAsk({ x, y, width, height }, rects.reference.y, box, topEdge) ?? {};
    },
  };
}

function makeRect(x: number, y: number, width: number, height: number): DOMRect {
  if (typeof DOMRect === "function") return new DOMRect(x, y, width, height);
  const rect = { x, y, left: x, top: y, right: x + width, bottom: y + height, width, height };
  return { ...rect, toJSON: () => rect };
}

function expandToLineHeight(top: number, bottom: number, lineHeight: number): [number, number] {
  const height = bottom - top;
  const pad = Number.isFinite(lineHeight) && lineHeight > height ? (lineHeight - height) / 2 : 0;
  return [top - pad, bottom + pad];
}

/**
 * The vertical box of the text line holding `marker`, expanded symmetrically to the enclosing text
 * block's line height so a card opens clear above or below the whole line (#4302, #4309).
 */
function lineBoxOf(marker: Element): DOMRect {
  const markerRect = marker.getBoundingClientRect();
  const block = marker.closest("p, h1, h2, h3, h4, h5, h6, td, th, li, blockquote");
  if (!block) return markerRect;
  const mid = (markerRect.top + markerRect.bottom) / 2;
  let textTop = Number.POSITIVE_INFINITY;
  let textBottom = Number.NEGATIVE_INFINITY;
  const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (
      node.parentElement?.closest(
        '[contenteditable="false"], .citation-lead-space, .citation-gap-space',
      )
    ) {
      continue;
    }
    const range = block.ownerDocument.createRange();
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (mid >= rect.top - 4 && mid <= rect.bottom + 4) {
        if (rect.top < textTop) textTop = rect.top;
        if (rect.bottom > textBottom) textBottom = rect.bottom;
      }
    }
  }
  const lineHeight = Number.parseFloat(getComputedStyle(block).lineHeight);
  if (Number.isFinite(textTop) && Number.isFinite(textBottom)) {
    const [top, bottom] = expandToLineHeight(textTop, textBottom, lineHeight);
    return makeRect(markerRect.left, top, markerRect.width, bottom - top);
  }
  if (Number.isFinite(lineHeight) && lineHeight > 0) {
    return makeRect(
      markerRect.left,
      markerRect.top - lineHeight * 0.75,
      markerRect.width,
      lineHeight,
    );
  }
  return markerRect;
}

/**
 * Anchors a Citation card to the full vertical span of its underlined words (every wrapped line)
 * plus the Citation's own line and visible chip, centered horizontally on the marker (#4309).
 */
export function citedRangeAnchor(
  marker: Element,
  wordRects: () => readonly Rect[] | null,
): VirtualElement {
  return {
    contextElement: marker,
    getBoundingClientRect() {
      const markerRect = marker.getBoundingClientRect();
      const block = marker.closest("p, h1, h2, h3, h4, h5, h6, td, th, li, blockquote");
      const lineHeight = block ? Number.parseFloat(getComputedStyle(block).lineHeight) : Number.NaN;
      const line = lineBoxOf(marker);
      let top = line.top;
      let bottom = line.bottom;
      if (markerRect.height > 1 && markerRect.width > 0) {
        top = Math.min(top, markerRect.top);
        bottom = Math.max(bottom, markerRect.bottom);
      }
      for (const rect of wordRects() ?? []) {
        if (rect.right - rect.left <= 0 || rect.bottom - rect.top <= 0) continue;
        const [expandedTop, expandedBottom] = expandToLineHeight(rect.top, rect.bottom, lineHeight);
        top = Math.min(top, expandedTop);
        bottom = Math.max(bottom, expandedBottom);
      }
      return makeRect(markerRect.left, top, markerRect.width, Math.max(0, bottom - top));
    },
  };
}

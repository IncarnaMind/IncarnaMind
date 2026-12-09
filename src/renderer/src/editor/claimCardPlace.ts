import { flip, type Middleware, offset, shift, size, type VirtualElement } from "@floating-ui/dom";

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

function paddingForBox(box: Rect | null | undefined): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  const bottom =
    box && box.bottom - box.top > 0 && typeof window !== "undefined"
      ? Math.max(GAP, Math.ceil(window.innerHeight - box.top) + GAP)
      : GAP;
  return { top: GAP, right: GAP, bottom, left: GAP };
}

/**
 * Viewport padding for cards anchored inside a Note: leaves `GAP` above the floating Note input
 * box at the bottom so `flip`, `size` and `shift` stay clear of it (#3919).
 */
export function noteCardPadding(anchor: Element | VirtualElement): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  return paddingForBox(noteAskBoxOf(anchor)?.getBoundingClientRect());
}

/**
 * Where a sentence's check card goes: under its mark, flipped above when the
 * window or the Note's input leaves no room below, no taller than the room on
 * that side (a card of many rows scrolls within it, so its actions stay in the
 * window), and moved clear of the page's check badge (#1686) and Note input (#3919).
 */
export function claimCardPlace(anchor: Element | VirtualElement): Middleware[] {
  const box = noteAskBoxOf(anchor)?.getBoundingClientRect() ?? null;
  const padding = paddingForBox(box);
  return [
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
    shift({ padding }),
    clearOfBadge(anchor),
    clearOfNoteAsk(anchor, box),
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
): { x?: number; y?: number } | null {
  const { x, y, width, height } = card;
  const apart =
    x + width <= badge.left || x >= badge.right || y + height <= badge.top || y >= badge.bottom;
  if (apart) return null;
  const above = Math.min(markTop, badge.top) - GAP - height;
  if (above >= GAP) return { y: above };
  const aside = badge.left - GAP - width;
  if (aside >= GAP) return { x: aside };
  const lower = badge.top - GAP - height;
  return lower >= GAP ? { y: lower } : null;
}

/**
 * Where a card at `card` goes so it doesn't cover the Note's input box `box`, all in viewport
 * pixels, with `markTop` where its mark starts: above its mark (and `box`), else immediately above
 * `box`, clamped to `GAP` from the top edge. Null when already clear.
 */
export function movedClearOfNoteAsk(
  card: { x: number; y: number; width: number; height: number },
  markTop: number,
  box: Rect,
): { y: number } | null {
  const { x, y, width, height } = card;
  const apart = x + width <= box.left || x >= box.right || y + height <= box.top || y >= box.bottom;
  if (apart) return null;
  const above = Math.min(markTop, box.top) - GAP - height;
  if (above >= GAP) return { y: above };
  return { y: Math.max(GAP, box.top - GAP - height) };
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
export function clearOfBadge(anchor: Element | VirtualElement): Middleware {
  return {
    name: "clearOfBadge",
    fn({ x, y, rects }) {
      const badge = badgeCorner(anchor)?.querySelector(".note-check")?.getBoundingClientRect();
      if (!badge) return {};
      const { width, height } = rects.floating;
      return movedClearOfBadge({ x, y, width, height }, rects.reference.y, badge) ?? {};
    },
  };
}

/** Moves a card off the floating Note input box, as `movedClearOfNoteAsk` says (#3919). */
export function clearOfNoteAsk(
  anchor: Element | VirtualElement,
  measuredBox?: DOMRect | null,
): Middleware {
  return {
    name: "clearOfNoteAsk",
    fn({ x, y, rects }) {
      const box =
        measuredBox !== undefined ? measuredBox : noteAskBoxOf(anchor)?.getBoundingClientRect();
      if (!box || box.height === 0) return {};
      const { width, height } = rects.floating;
      return movedClearOfNoteAsk({ x, y, width, height }, rects.reference.y, box) ?? {};
    },
  };
}

/**
 * The vertical box of the text line holding `marker`, for a hidden Citation whose chip is a 0×1
 * point on the baseline (#4302): measures the rendered text rects on that line inside the
 * enclosing text block and expands symmetrically to the block's computed line height so `Popover`
 * places the card clear above or below the whole line.
 */
function lineBoxOf(marker: Element): DOMRect {
  const markerRect = marker.getBoundingClientRect();
  const block = marker.closest("p, h1, h2, h3, h4, h5, h6, td, th, li, blockquote");
  if (!block) return markerRect;
  const baseline = markerRect.top;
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
      if (baseline >= rect.top - 4 && baseline <= rect.bottom + 4) {
        if (rect.top < textTop) textTop = rect.top;
        if (rect.bottom > textBottom) textBottom = rect.bottom;
      }
    }
  }
  const lineHeight = Number.parseFloat(getComputedStyle(block).lineHeight);
  if (Number.isFinite(textTop) && Number.isFinite(textBottom)) {
    const height = textBottom - textTop;
    const pad = Number.isFinite(lineHeight) && lineHeight > height ? (lineHeight - height) / 2 : 0;
    return new DOMRect(markerRect.left, textTop - pad, markerRect.width, height + pad * 2);
  }
  if (Number.isFinite(lineHeight) && lineHeight > 0) {
    return new DOMRect(markerRect.left, baseline - lineHeight * 0.75, markerRect.width, lineHeight);
  }
  return markerRect;
}

/** Anchors a hidden Citation's card to the line box it sits on rather than its 0×1 marker (#4302). */
export function lineBoxAnchor(marker: Element): VirtualElement {
  return {
    contextElement: marker,
    getBoundingClientRect: () => lineBoxOf(marker),
  };
}

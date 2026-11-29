import { flip, type Middleware, offset, shift, size, type VirtualElement } from "@floating-ui/dom";

/** The room a card keeps from the window's edge, the check badge, and the Note's input. */
const GAP = 8;

type Rect = { left: number; top: number; right: number; bottom: number };

/**
 * The Note's input box at the foot of the page that holds `anchor`, when it floats over the Note
 * (not when docked in the window's left conversation column). Cards hanging from the Note's text
 * keep clear of it so it stays clickable (#3919).
 */
export function noteAskBoxOf(anchor: Element | VirtualElement): HTMLElement | null {
  const context = anchor instanceof Element ? anchor : anchor.contextElement;
  const page = context?.closest(".mind-tab-page");
  if (!page) return null;
  return page.querySelector<HTMLElement>('[data-testid="note-ask"] > [data-testid="note-ask-box"]');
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
  const box = noteAskBoxOf(anchor)?.getBoundingClientRect();
  const bottom =
    box && box.height > 0 && typeof window !== "undefined"
      ? Math.max(GAP, Math.ceil(window.innerHeight - box.top) + GAP)
      : GAP;
  return { top: GAP, right: GAP, bottom, left: GAP };
}

/**
 * Where a sentence's check card goes: under its mark, flipped above when the
 * window or the Note's input leaves no room below, no taller than the room on
 * that side (a card of many rows scrolls within it, so its actions stay in the
 * window), and moved clear of the page's check badge (#1686) and Note input (#3919).
 */
export function claimCardPlace(anchor: Element | VirtualElement): Middleware[] {
  const padding = noteCardPadding(anchor);
  return [
    offset(4),
    flip({ padding }),
    size({
      padding,
      apply({ availableHeight, elements }) {
        elements.floating.style.setProperty("--card-room", `${Math.max(0, availableHeight)}px`);
      },
    }),
    shift({ padding }),
    clearOfBadge(anchor),
    clearOfNoteAsk(anchor),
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
  return (
    page?.querySelector(".mind-foot-badge:has(.note-check)") ??
    page
      ?.closest('[data-testid="tab-group"]')
      ?.querySelector('[data-testid="note-controls"] .note-head-badge:has(.note-check)')
  );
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
export function clearOfNoteAsk(anchor: Element | VirtualElement): Middleware {
  return {
    name: "clearOfNoteAsk",
    fn({ x, y, rects }) {
      const box = noteAskBoxOf(anchor)?.getBoundingClientRect();
      if (!box || box.height === 0) return {};
      const { width, height } = rects.floating;
      return movedClearOfNoteAsk({ x, y, width, height }, rects.reference.y, box) ?? {};
    },
  };
}

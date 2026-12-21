import { BODY_FADE } from "./ownAskBodyLayout";

function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/**
 * True when an unread command has more text or clipped lines to reveal, so "Show the rest"
 * should stand in Allow's place rather than flashing on a short one-line command (#3942).
 */
export function commandNeedsMore(
  card: HTMLElement | null,
  body: HTMLElement | null,
  shownBox: HTMLElement | null,
  cutBelow: boolean,
  seenShown: boolean,
): boolean {
  if (!shownBox) return false;
  if (cutBelow || !seenShown) return true;
  if (shownBox.scrollHeight > shownBox.clientHeight + 1) return true;
  const sRect = shownBox.getBoundingClientRect();
  if (sRect.height < 1) return false;
  if (body && body.scrollHeight > body.clientHeight + 1) {
    const bRect = body.getBoundingClientRect();
    const bTop = bRect.top + body.clientTop + (body.scrollTop > 1 ? BODY_FADE : 0);
    const bBottom =
      bRect.top +
      body.clientTop +
      body.clientHeight -
      (body.scrollTop + body.clientHeight < body.scrollHeight - 1 ? BODY_FADE : 0);
    if (sRect.top < bTop - 1 || sRect.bottom > bBottom + 1) return true;
  }
  const outer = card ? scrollerOf(card) : null;
  if (!outer) return false;
  const oRect = outer.getBoundingClientRect();
  const topClear =
    Math.max(oRect.top + outer.clientTop, 0) +
    (getComputedStyle(outer).maskImage !== "none" ? 20 : 0);
  const bottomClear = Math.min(
    oRect.top + outer.clientTop + outer.clientHeight,
    window.innerHeight,
  );
  return sRect.top < topClear - 1 || sRect.bottom > bottomClear + 1;
}

/**
 * Scrolls the command box to its end, and the card's body and outer scroll box so the command's
 * end and the answers show together without bypassing the painted-read check (#3942).
 */
export function scrollCommandToEnd(
  card: HTMLElement | null,
  body: HTMLElement | null,
  shownBox: HTMLElement | null,
  actions: HTMLElement | null,
  afterScroll: () => void,
) {
  if (shownBox && shownBox.scrollHeight > shownBox.clientHeight + 1) {
    shownBox.scrollTop = shownBox.scrollHeight;
  }
  if (body && shownBox && body.scrollHeight > body.clientHeight + 1) {
    const bRect = body.getBoundingClientRect();
    const sRect = shownBox.getBoundingClientRect();
    const bodyTop = bRect.top + body.clientTop;
    const bodyBottom = bodyTop + body.clientHeight;
    const maxScroll = Math.max(0, body.scrollHeight - body.clientHeight);
    const clearTop = bodyTop + (body.scrollTop > 1 ? BODY_FADE : 0);
    const clearBottom = bodyBottom - (body.scrollTop < maxScroll - 1 ? BODY_FADE : 0);
    if (sRect.bottom > clearBottom) {
      const toEdge = body.scrollTop + Math.ceil(sRect.bottom - bodyBottom);
      body.scrollTop =
        toEdge >= maxScroll - 1
          ? maxScroll
          : Math.min(maxScroll, body.scrollTop + Math.ceil(sRect.bottom - clearBottom));
    } else if (sRect.top < clearTop) {
      body.scrollTop = Math.max(0, body.scrollTop - Math.ceil(clearTop - sRect.top));
    }
    body.dispatchEvent(new Event("scroll", { bubbles: false }));
  }
  const outer = card ? scrollerOf(card) : null;
  if (outer && shownBox && outer.scrollHeight > outer.clientHeight + 1) {
    const oRect = outer.getBoundingClientRect();
    const foot = Number.parseFloat(getComputedStyle(outer).paddingBottom) || 0;
    const topClear =
      Math.max(oRect.top + outer.clientTop, 0) +
      (getComputedStyle(outer).maskImage !== "none" ? 20 : 0);
    const edge = Math.min(oRect.top + outer.clientTop + outer.clientHeight, window.innerHeight);
    const bottom = Math.min(edge, oRect.top + outer.clientTop + outer.clientHeight - foot);
    const fade = card?.hasAttribute("data-more-below")
      ? Math.max(0, Math.min(BODY_FADE, Math.floor(bottom - topClear - 48)))
      : 0;
    const bottomClear = bottom - fade;
    const sRect = shownBox.getBoundingClientRect();
    if (sRect.bottom > bottomClear + 0.5) {
      const room = bottomClear - topClear;
      const delta =
        sRect.height <= room
          ? sRect.bottom - bottomClear
          : Math.min(sRect.bottom - bottomClear, Math.max(0, sRect.top - topClear));
      outer.scrollTop += Math.ceil(delta);
    } else if (sRect.top < topClear - 0.5) {
      outer.scrollTop -= Math.ceil(topClear - sRect.top);
    }
    if (actions) {
      const aRect = actions.getBoundingClientRect();
      const sAfter = shownBox.getBoundingClientRect();
      if (aRect.bottom > bottom + 0.5) {
        const want = Math.ceil(aRect.bottom - bottom);
        const slack = Math.max(0, Math.floor(sAfter.top - topClear));
        if (slack > 0) outer.scrollTop += Math.min(want, slack);
      }
    }
    outer.dispatchEvent(new Event("scroll", { bubbles: false }));
  }
  if (shownBox) shownBox.dispatchEvent(new Event("scroll", { bubbles: false }));
  afterScroll();
}

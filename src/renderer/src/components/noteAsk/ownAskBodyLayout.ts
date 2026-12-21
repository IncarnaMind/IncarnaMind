/**
 * Scroll-independent body-layout measurement and capping for `OwnAsk` cards (#3942): measures text
 * lines at `scrollTop = 0` so a resize while scrolled plans the exact same height and landing
 * scroll as one at the top, and fractional-zoom scroll positions never jitter `bodyMax`.
 */

/** Height of the top and bottom fades on `.own-ask-body-frame` (styles.css). */
export const BODY_FADE = 24;

/** Sets a style property on `element` only when it changes: it is set again on every scroll. */
export function setStyle(element: HTMLElement, name: string, value: string) {
  if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
}

/** Floors a CSS pixel measure with tolerance for fractional-zoom float noise (e.g. 110.999999). */
export const floorPx = (value: number): number => Math.floor(value + 1e-3);

/**
 * Total vertical border width of `element`, read from computed styles so it stays constant across
 * height changes at fractional zoom (where `offsetHeight - clientHeight` fluctuates by 1 px).
 */
export function verticalBorderOf(element: HTMLElement): number {
  const style = getComputedStyle(element);
  const css =
    (Number.parseFloat(style.borderTopWidth) || 0) +
    (Number.parseFloat(style.borderBottomWidth) || 0);
  return css > 0 ? css : (element.offsetHeight || 0) - (element.clientHeight || 0);
}

/**
 * Vertical room an upward-opening ask scroller can grow into above its fixed bottom edge, measured
 * from `scroller.bottom` and `drawn`'s top border so it does not shift by a subpixel as `scroller`
 * changes height at fractional zoom (#3942).
 */
export function upwardRoomOf(note: HTMLElement, drawn: HTMLElement, scroller: HTMLElement): number {
  const drawnBorderTop = Number.parseFloat(getComputedStyle(drawn).borderTopWidth) || 0;
  const scrollerRect = scroller.getBoundingClientRect();
  const drawnRect = drawn.getBoundingClientRect();
  const noteRect = note.getBoundingClientRect();
  const gap = scrollerRect.top - drawnRect.top;
  const topInset = gap > drawnBorderTop + 1 ? gap : drawnBorderTop;
  return scrollerRect.bottom - topInset - noteRect.top;
}

/** Vertical span of drawn text, in viewport or scroll-content coordinates. */
export interface Drawn {
  top: number;
  bottom: number;
}

/**
 * Runs `measure` with each scrollable element temporarily at `scrollTop = 0`, restoring its prior
 * scroll position synchronously before returning so fractional-zoom scroll offsets never perturb
 * `getBoundingClientRect()` / `getClientRects()` layout calculations.
 */
export function withoutScrollOffset<T>(
  elements: readonly (HTMLElement | null | undefined)[],
  measure: () => T,
): T {
  const saved: { el: HTMLElement; top: number }[] = [];
  for (const el of elements) {
    if (el && el.scrollTop !== 0) {
      saved.push({ el, top: el.scrollTop });
      el.scrollTop = 0;
    }
  }
  try {
    return measure();
  } finally {
    for (const { el, top } of saved) el.scrollTop = top;
  }
}

/**
 * A command's first two lines with anything to see, as drawn; none where no line has anything
 * (#3988). Blank lines before or between them have nothing to read.
 */
export function linesToSee(text: HTMLElement): Drawn[] {
  const at = text.getBoundingClientRect();
  const lines: Drawn[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && lines.length < 3; node = walker.nextNode()) {
    for (const run of (node.textContent ?? "").matchAll(/\S+/g)) {
      range.setStart(node, run.index);
      range.setEnd(node, run.index + run[0].length);
      for (const rect of range.getClientRects()) {
        const [top, bottom] = [rect.top - at.top, rect.bottom - at.top];
        const last = lines.at(-1);
        if (last && top < last.bottom - 1) last.bottom = Math.max(last.bottom, bottom);
        else lines.push({ top, bottom });
      }
      if (lines.length > 2) break;
    }
  }
  return lines.slice(0, 2);
}

/** Every visible text line of `element`, in viewport coordinates (falls back to its box in jsdom). */
export function allLinesOf(element: HTMLElement): Drawn[] {
  const lines: Drawn[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const run of (node.textContent ?? "").matchAll(/\S+/g)) {
      range.setStart(node, run.index);
      range.setEnd(node, run.index + run[0].length);
      for (const rect of range.getClientRects()) {
        if (rect.height < 1) continue;
        const last = lines.at(-1);
        if (last && rect.top < last.bottom - 1) last.bottom = Math.max(last.bottom, rect.bottom);
        else lines.push({ top: rect.top, bottom: rect.bottom });
      }
    }
  }
  if (lines.length > 0) return lines;
  const rect = element.getBoundingClientRect();
  return rect.height >= 1 ? [{ top: rect.top, bottom: rect.bottom }] : [];
}

/**
 * Visible text lines inside `body`, in `body`'s unscrolled content coordinates (0 = content top),
 * skipping `.sr-only` nodes and lines clipped outside an inner clipping box (`.own-ask-shown`,
 * clamped `.own-ask-purpose`).
 */
export function bodyTextLines(body: HTMLElement): Drawn[] {
  return withoutScrollOffset([body], () => {
    const bRect = body.getBoundingClientRect();
    const origin = bRect.top + body.clientTop;
    const clipRectOf = (el: HTMLElement): Drawn | null => {
      let top = Number.NEGATIVE_INFINITY;
      let bottom = Number.POSITIVE_INFINITY;
      for (let at: HTMLElement | null = el; at && at !== body; at = at.parentElement) {
        if (getComputedStyle(at).overflowY === "visible") continue;
        const box = at.getBoundingClientRect();
        top = Math.max(top, box.top + at.clientTop);
        bottom = Math.min(bottom, box.top + at.clientTop + at.clientHeight);
      }
      return Number.isFinite(top) || Number.isFinite(bottom) ? { top, bottom } : null;
    };
    const raw: Drawn[] = [];
    const range = document.createRange();
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || parent.closest(".sr-only")) continue;
      const clip = clipRectOf(parent);
      for (const run of (node.textContent ?? "").matchAll(/\S+/g)) {
        range.setStart(node, run.index);
        range.setEnd(node, run.index + run[0].length);
        for (const rect of range.getClientRects()) {
          if (rect.height < 1) continue;
          if (clip && (rect.bottom <= clip.top + 0.5 || rect.top >= clip.bottom - 0.5)) continue;
          raw.push({ top: rect.top - origin, bottom: rect.bottom - origin });
        }
      }
    }
    raw.sort((a, b) => a.top - b.top);
    const merged: Drawn[] = [];
    for (const line of raw) {
      const last = merged.at(-1);
      if (last && line.top < last.bottom - 1) {
        last.bottom = Math.max(last.bottom, line.bottom);
      } else {
        merged.push({ ...line });
      }
    }
    return merged;
  });
}

/** Total vertical padding of `.own-ask-value` inside `.own-ask-shown`. */
export function valuePadY(valueText: HTMLElement | null): number {
  if (!valueText) return 12;
  const style = getComputedStyle(valueText);
  const top = Number.parseFloat(style.paddingTop);
  const bottom = Number.parseFloat(style.paddingBottom);
  return (Number.isFinite(top) ? top : 6) + (Number.isFinite(bottom) ? bottom : 6);
}

/**
 * Span in `body`'s unscrolled content coordinates of a command box to keep clear of body fades
 * (#3942): for a short command that does not scroll, all rendered text lines (falling back to the
 * first two lines only when `twoLinesOnly` is set after the command has already been read); for an
 * overflowing command box, its three rendered rows of text so no body fade overlaps any row of the
 * three-row box.
 */
export function targetSpanInBody(
  body: HTMLElement,
  shown: HTMLElement | null,
  valueText: HTMLElement | null,
  twoLinesOnly = false,
): Drawn | null {
  if (!shown) return null;
  return withoutScrollOffset([body, shown], () => {
    const bRect = body.getBoundingClientRect();
    const origin = bRect.top + body.clientTop;
    const sRect = shown.getBoundingClientRect();
    const sTop = sRect.top + shown.clientTop;
    const sBottom = sTop + shown.clientHeight;
    const overflows = shown.scrollHeight > shown.clientHeight + 1;
    if (!overflows && valueText) {
      if (twoLinesOnly) {
        const vTop0 = valueText.getBoundingClientRect().top;
        const lines = linesToSee(valueText);
        const first = lines[0];
        const last = lines.at(-1);
        if (first && last && vTop0 + first.top >= sTop - 1 && vTop0 + last.bottom <= sBottom + 1) {
          return { top: vTop0 + first.top - origin, bottom: vTop0 + last.bottom - origin };
        }
      } else {
        const lines = allLinesOf(valueText);
        const first = lines[0];
        const last = lines.at(-1);
        if (first && last && first.top >= sTop - 1 && last.bottom <= sBottom + 1) {
          return { top: first.top - origin, bottom: last.bottom - origin };
        }
      }
    }
    const style = valueText ? getComputedStyle(valueText) : null;
    const padTop = style ? Number.parseFloat(style.paddingTop) || 6 : 6;
    const padBottom = style ? Number.parseFloat(style.paddingBottom) || 6 : 6;
    const line = Number.parseFloat(getComputedStyle(valueText ?? shown).lineHeight) || 18;
    const textTop = sTop + padTop;
    const textBottom = Math.max(textTop, Math.min(sBottom - padBottom, textTop + 3 * line));
    return {
      top: textTop - origin,
      bottom: textBottom - origin,
    };
  });
}

/** Every line of a non-command card's whole sentence (title + facts), in `body` unscrolled coordinates. */
export function sentenceLinesInBody(body: HTMLElement, named: HTMLElement | null): Drawn[] {
  return withoutScrollOffset([body], () => {
    const bRect = body.getBoundingClientRect();
    const origin = bRect.top + body.clientTop;
    const title = body.querySelector<HTMLElement>(".approval-title");
    return [title, named]
      .filter((el): el is HTMLElement => el !== null)
      .flatMap((el) => allLinesOf(el))
      .map(({ top, bottom }) => ({ top: top - origin, bottom: bottom - origin }));
  });
}

/**
 * Chooses the capped height and landing scroll of `.own-ask-body` so the pinned answers foot and
 * the part to read show with no sub-half-line slivers at either cut (#3942). For non-command cards,
 * landing always stays at the top (`landingScroll = 0`) and never scrolls past the title. Returns
 * `bodyMax: null` when the box is too short and either lasting answers must drop or the whole card
 * must scroll.
 */
export function planBodyLayout(
  body: HTMLElement,
  maxBody: number,
  command: boolean,
  target: Drawn | null,
  sentenceLines: Drawn[],
  lines: Drawn[],
): { bodyMax: number | null; landingScroll: number } {
  if (maxBody <= 0) return { bodyMax: null, landingScroll: 0 };
  const scrollH = body.scrollHeight;
  if (scrollH <= maxBody + 1) return { bodyMax: maxBody, landingScroll: 0 };

  // Snap with a small margin above 50% so subpixel zoom rounding never leaves a <50% sliver;
  // allow 1e-3 px float noise so DOMRect subtraction at 1.5x zoom (e.g. 10.999996 vs 11.000008 on
  // a 20 px line) never oscillates across FIT_PASSES between two heights (#3942).
  const sliverAt = (cut: number, edge: "top" | "bottom") =>
    lines.find((line) => {
      const h = line.bottom - line.top;
      if (h < 1 || line.top >= cut - 0.5 || line.bottom <= cut + 0.5) return false;
      const shown = edge === "top" ? line.bottom - cut : cut - line.top;
      return shown < h * 0.55 - 1e-3;
    });

  if (!command) {
    let height = maxBody;
    const bot = sliverAt(height, "bottom");
    if (bot) height = floorPx(bot.top);
    const needed = sentenceLines[1] ?? sentenceLines[0];
    if (height <= 0 || !needed) return { bodyMax: null, landingScroll: 0 };
    const hasBottomFade = height < scrollH - 1;
    const clear = needed.bottom <= height - (hasBottomFade ? BODY_FADE : 0) + 0.5;
    if (!clear) return { bodyMax: null, landingScroll: 0 };
    return { bodyMax: height, landingScroll: 0 };
  }

  if (!target) return { bodyMax: null, landingScroll: 0 };

  const targetClearAt = (scroll: number, height: number) => {
    const topFade = scroll > 1 ? BODY_FADE : 0;
    const botFade = scroll + height < scrollH - 1 ? BODY_FADE : 0;
    return target.top >= scroll + topFade - 0.5 && target.bottom <= scroll + height - botFade + 0.5;
  };

  const maxScroll = Math.max(0, scrollH - maxBody);
  const lo = Math.max(0, Math.ceil(target.bottom - maxBody + BODY_FADE - 0.5));
  const hi = Math.floor(target.top - BODY_FADE + 0.5);
  const candidates = new Set<number>([0, maxScroll]);
  if (lo <= hi) {
    const spanStart = Math.max(0, lo);
    const spanEnd = Math.min(scrollH - 1, hi);
    if (spanEnd - spanStart <= 400) {
      for (let s = spanStart; s <= spanEnd; s++) candidates.add(s);
    } else {
      candidates.add(spanStart);
      candidates.add(spanEnd);
      for (const line of lines) {
        const h = line.bottom - line.top;
        for (const s of [
          Math.floor(line.top),
          Math.ceil(line.bottom),
          Math.floor(line.bottom - h * 0.55),
          Math.ceil(line.top + h * 0.55 - maxBody),
        ]) {
          if (s >= spanStart && s <= spanEnd) candidates.add(s);
        }
      }
    }
  }
  if (maxScroll <= hi) {
    const endEnd = Math.min(scrollH - 1, hi, maxScroll + 64);
    for (let s = maxScroll; s <= endEnd; s++) candidates.add(s);
    const endTopSliver = maxScroll > 1 ? sliverAt(maxScroll, "top") : undefined;
    if (endTopSliver) candidates.add(Math.ceil(endTopSliver.bottom));
  }

  let best: { scroll: number; height: number; atEnd: boolean } | null = null;
  for (const scroll of candidates) {
    if (scroll < 0 || scroll >= scrollH) continue;
    if (scroll > 1 && sliverAt(scroll, "top")) continue;
    let height = Math.min(maxBody, scrollH - scroll);
    if (scroll + height < scrollH - 1) {
      const bot = sliverAt(scroll + height, "bottom");
      if (bot) height = floorPx(bot.top - scroll);
    }
    if (height <= 0) continue;
    if (scroll + height < scrollH - 1 && sliverAt(scroll + height, "bottom")) continue;
    if (!targetClearAt(scroll, height)) continue;
    if (scroll === 0) return { bodyMax: height, landingScroll: 0 };
    const atEnd = scroll + height >= scrollH - 1;
    if (
      best === null ||
      height > best.height ||
      (height === best.height && atEnd && !best.atEnd) ||
      (height === best.height && atEnd === best.atEnd && scroll < best.scroll)
    ) {
      best = { scroll, height, atEnd };
    }
  }

  return best !== null
    ? { bodyMax: best.height, landingScroll: best.scroll }
    : { bodyMax: null, landingScroll: 0 };
}

export const NOTE_FLOOR_LETTERS = 8;
export const SCOPE_WHOLE_MAX_LETTERS = 12;
export const SCOPE_START_FLOOR_LETTERS = 6;
export const MODEL_FLOOR_LETTERS = 6;
const MODEL_FIRST_WORD_MAX_LETTERS = 8;

let measureCtx: CanvasRenderingContext2D | null | undefined;
let measureGeneration = 0;

/** Invalidates cached intrinsic control widths after webfonts load so measurements refresh once. */
export function bumpNoteAskUnderMeasureGeneration(): void {
  measureGeneration += 1;
}

function textMeasureContext(): CanvasRenderingContext2D | null {
  if (measureCtx !== undefined) return measureCtx;
  try {
    measureCtx = document.createElement("canvas").getContext("2d");
  } catch {
    measureCtx = null;
  }
  return measureCtx;
}

export function countLetters(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (!/\s/.test(ch)) count += 1;
  }
  return count;
}

export function prefixWithLetters(text: string, minLetters: number): string {
  let count = 0;
  let out = "";
  for (const ch of text) {
    out += ch;
    if (!/\s/.test(ch)) {
      count += 1;
      if (count >= minLetters) break;
    }
  }
  return out;
}

/** Splits a left-out suffix into `{ suffix, suffixNoun, suffixAfter }` from its full and short i18n forms. */
export function splitLeftOutSuffix(
  fullSuffix: string,
  shortSuffix: string,
): { suffix: string; suffixNoun?: string; suffixAfter?: string } {
  if (!shortSuffix || fullSuffix === shortSuffix || shortSuffix.length >= fullSuffix.length) {
    return { suffix: fullSuffix };
  }
  let prefix = 0;
  while (prefix < shortSuffix.length && fullSuffix[prefix] === shortSuffix[prefix]) prefix += 1;
  let tail = 0;
  while (
    tail < shortSuffix.length - prefix &&
    fullSuffix[fullSuffix.length - 1 - tail] === shortSuffix[shortSuffix.length - 1 - tail]
  ) {
    tail += 1;
  }
  const nounEnd = fullSuffix.length - tail;
  if (prefix + tail !== shortSuffix.length || nounEnd <= prefix) return { suffix: fullSuffix };
  return {
    suffix: fullSuffix.slice(0, prefix),
    suffixNoun: fullSuffix.slice(prefix, nounEnd),
    ...(tail > 0 && { suffixAfter: fullSuffix.slice(nounEnd) }),
  };
}

/** Prefix a model name keeps before "…": its first word whole, or 6 letters for a long single word. */
export function modelFloorPrefix(text: string): string | null {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const firstWord = words[0];
  if (!firstWord) return null;
  if (words.length === 1) {
    return countLetters(firstWord) <= MODEL_FLOOR_LETTERS
      ? null
      : prefixWithLetters(firstWord, MODEL_FLOOR_LETTERS);
  }
  return countLetters(firstWord) <= MODEL_FIRST_WORD_MAX_LETTERS
    ? firstWord
    : prefixWithLetters(firstWord, MODEL_FLOOR_LETTERS);
}

export const computedStyleOf = (el: HTMLElement): CSSStyleDeclaration | null => {
  const view = el.ownerDocument?.defaultView;
  if (typeof view?.getComputedStyle === "function") return view.getComputedStyle(el);
  if (typeof globalThis.getComputedStyle === "function") return globalThis.getComputedStyle(el);
  return null;
};

export function fontOf(el: HTMLElement): string {
  const cs = computedStyleOf(el);
  if (!cs?.fontSize) return "";
  return `${cs.fontStyle || "normal"} ${cs.fontWeight || "400"} ${cs.fontSize} ${cs.fontFamily || "sans-serif"}`;
}

/** Cache key invariant across `data-fit` / `data-rows` states so one width always yields one answer (#4392). */
export function cacheKeyOf(el: HTMLElement, extra = ""): string {
  const root = el.ownerDocument?.documentElement;
  return `${measureGeneration}\0${el.tagName}\0${el.textContent ?? ""}\0${fontOf(el)}\0${root?.dataset?.theme ?? ""}\0${root?.lang ?? ""}\0${extra}`;
}

/** Exact unclipped inline width of `el`, unaffected by `overflow: hidden`, ellipsis, or `max-width: 0`. */
export function unclippedTextWidth(el: HTMLElement): number {
  const doc = el.ownerDocument;
  if (typeof doc?.createRange === "function" && el.childNodes.length > 0) {
    try {
      const range = doc.createRange();
      range.selectNodeContents(el);
      const rect = range.getBoundingClientRect();
      if (rect && rect.width > 0) return rect.width;
    } catch {
      // Headless DOM without Range layout falls back to scrollWidth.
    }
  }
  return el.scrollWidth;
}

/** Measures `text` in `el`'s font; falls back to proportional width in headless DOM unit tests. */
export function measureTextPx(
  el: HTMLElement,
  text: string,
  fallbackFullWidth: number,
  fullCharCount: number,
): number {
  if (text.length === 0) return 0;
  const ctx = textMeasureContext();
  const font = fontOf(el);
  if (ctx && font) {
    ctx.font = font;
    const measured = ctx.measureText(text).width;
    if (measured > 0) return Math.ceil(measured) + 2;
  }
  if (fullCharCount <= 0 || fallbackFullWidth <= 0) return 0;
  return Math.ceil((fallbackFullWidth * [...text].length) / fullCharCount);
}

export const outerMarginPad = (el: HTMLElement): number => {
  const cs = computedStyleOf(el);
  if (!cs) return 0;
  return (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0);
};

export const isHidden = (el: HTMLElement | null): boolean =>
  !el || computedStyleOf(el)?.display === "none";

export const NOTE_FLOOR_LETTERS = 8;
export const SCOPE_WHOLE_MAX_LETTERS = 12;
export const SCOPE_START_FLOOR_LETTERS = 6;
export const MODEL_FLOOR_LETTERS = 6;
const MODEL_FIRST_WORD_MAX_LETTERS = 8;

let measureCtx: CanvasRenderingContext2D | null | undefined;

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

/** Measures `text` in `el`'s font; falls back to proportional width in headless DOM unit tests. */
export function measureTextPx(
  el: HTMLElement,
  text: string,
  fallbackFullWidth: number,
  fullCharCount: number,
): number {
  if (text.length === 0) return 0;
  const ctx = textMeasureContext();
  if (ctx) {
    const cs = getComputedStyle(el);
    if (cs.fontSize) {
      ctx.font = `${cs.fontStyle || "normal"} ${cs.fontWeight || "400"} ${cs.fontSize} ${cs.fontFamily || "sans-serif"}`;
      const measured = ctx.measureText(text).width;
      if (measured > 0) return Math.ceil(measured) + 2;
    }
  }
  if (fullCharCount <= 0 || fallbackFullWidth <= 0) return 0;
  return Math.ceil((fallbackFullWidth * [...text].length) / fullCharCount);
}

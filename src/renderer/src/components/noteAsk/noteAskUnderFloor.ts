export const NOTE_FLOOR_LETTERS = 8;
export const SCOPE_WHOLE_MAX_LETTERS = 12;
export const SCOPE_START_FLOOR_LETTERS = 6;
export const MODEL_FLOOR_LETTERS = 6;
const MODEL_FIRST_WORD_MAX_LETTERS = 8;
const NOTE_ICON_PX = 24;
const QUOTE_MIN_PX = 112;
const WORKING_KEEP_LETTERS = 3;

const noteChromeCache = new WeakMap<HTMLElement, number>();
const scopeNounCache = new WeakMap<HTMLElement, { text: string; font: string; width: number }>();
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

function fontOf(el: HTMLElement): string {
  const cs = computedStyleOf(el);
  if (!cs?.fontSize) return "";
  return `${cs.fontStyle || "normal"} ${cs.fontWeight || "400"} ${cs.fontSize} ${cs.fontFamily || "sans-serif"}`;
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

const outerMarginPad = (el: HTMLElement): number => {
  const cs = computedStyleOf(el);
  if (!cs) return 0;
  return (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0);
};

export const isHidden = (el: HTMLElement | null): boolean =>
  !el || computedStyleOf(el)?.display === "none";

export function measureNote(noteEl: HTMLElement | null, inIconMode: boolean) {
  if (!noteEl || isHidden(noteEl)) {
    return { full: 0, min: 0, iconOnly: 0, shrinkable: false, canCollapseToIcon: false };
  }
  if (noteEl.dataset.testid !== "note-ask-note-chip") {
    const cur = Math.ceil(noteEl.getBoundingClientRect().width);
    const quoteEl = noteEl.querySelector<HTMLElement>(".note-ask-chip-quote");
    const nameEl = noteEl.querySelector<HTMLElement>(".note-ask-chip-name");
    let extra = 0;
    if (nameEl) extra += Math.max(0, Math.ceil(nameEl.scrollWidth - nameEl.clientWidth));
    if (quoteEl) extra += Math.max(0, Math.ceil(quoteEl.scrollWidth - quoteEl.clientWidth));
    const full = cur + extra;
    const min = Math.min(full, QUOTE_MIN_PX);
    return { full, min, iconOnly: min, shrinkable: full > min, canCollapseToIcon: false };
  }
  const nameEl = noteEl.querySelector<HTMLElement>(".truncate");
  const cur = Math.ceil(noteEl.getBoundingClientRect().width);
  if (!nameEl) {
    return {
      full: cur,
      min: cur,
      iconOnly: NOTE_ICON_PX,
      shrinkable: false,
      canCollapseToIcon: true,
    };
  }
  const nameRectW = Math.ceil(nameEl.getBoundingClientRect().width);
  const nameFull = Math.ceil(nameEl.scrollWidth);
  const iconW = Math.ceil(
    noteEl.querySelector<HTMLElement>(".note-ask-chip-icon")?.getBoundingClientRect().width || 14,
  );
  let chrome: number;
  if (!inIconMode) {
    chrome = Math.max(0, cur - nameRectW);
    noteChromeCache.set(noteEl, chrome);
  } else {
    chrome = noteChromeCache.get(noteEl) ?? iconW + 25;
  }
  const full = chrome + nameFull;
  const text = nameEl.textContent ?? "";
  if (countLetters(text) <= NOTE_FLOOR_LETTERS) {
    return {
      full,
      min: full,
      iconOnly: NOTE_ICON_PX,
      shrinkable: false,
      canCollapseToIcon: true,
    };
  }
  const prefix = prefixWithLetters(text, NOTE_FLOOR_LETTERS);
  const floorW = Math.min(
    nameFull,
    measureTextPx(nameEl, `${prefix}…`, nameFull, [...text].length),
  );
  const min = chrome + floorW;
  return { full, min, iconOnly: NOTE_ICON_PX, shrinkable: full > min, canCollapseToIcon: true };
}

export function measureScope(scopeEl: HTMLElement | null, inScopeShort: boolean) {
  if (!scopeEl || isHidden(scopeEl)) {
    return { full: 0, min: 0, shortFull: 0, hasNoun: false, shrinkable: false };
  }
  const cur = Math.ceil(scopeEl.getBoundingClientRect().width);
  if (scopeEl.hasAttribute("data-scope-fixed")) {
    const nounEl = scopeEl.querySelector<HTMLElement>(".note-ask-scope-noun");
    const nounText = nounEl?.textContent ?? "";
    if (!nounEl || nounText.length === 0) {
      return { full: cur, min: cur, shortFull: cur, hasNoun: false, shrinkable: false };
    }
    const font = fontOf(scopeEl);
    let nounW: number;
    if (!inScopeShort) {
      const liveW = Math.ceil(nounEl.getBoundingClientRect().width);
      nounW = liveW > 0 ? liveW : measureTextPx(scopeEl, nounText, 0, 0);
      scopeNounCache.set(scopeEl, { text: nounText, font, width: nounW });
      return {
        full: cur,
        min: cur,
        shortFull: Math.max(0, cur - nounW),
        hasNoun: nounW > 0,
        shrinkable: false,
      };
    }
    const cached = scopeNounCache.get(scopeEl);
    nounW =
      cached && cached.text === nounText && cached.font === font
        ? cached.width
        : measureTextPx(scopeEl, nounText, 0, 0);
    return {
      full: cur + nounW,
      min: cur + nounW,
      shortFull: cur,
      hasNoun: nounW > 0,
      shrinkable: false,
    };
  }
  const nameEl =
    scopeEl.querySelector<HTMLElement>(".note-ask-scope-name") ??
    scopeEl.querySelector<HTMLElement>(".truncate");
  if (!nameEl) {
    return { full: cur, min: cur, shortFull: cur, hasNoun: false, shrinkable: false };
  }
  const tailText = scopeEl.querySelector<HTMLElement>(".note-ask-scope-tail")?.textContent ?? "";
  const nameRectW = Math.ceil(nameEl.getBoundingClientRect().width);
  const nameFull = Math.ceil(nameEl.scrollWidth);
  const chrome = Math.max(0, cur - nameRectW);
  const full = chrome + nameFull;
  const headText = nameEl.textContent ?? "";
  const fullText = headText + tailText;
  if (
    countLetters(fullText) <= SCOPE_WHOLE_MAX_LETTERS ||
    countLetters(headText) <= SCOPE_START_FLOOR_LETTERS
  ) {
    return { full, min: full, shortFull: full, hasNoun: false, shrinkable: false };
  }
  const prefix = prefixWithLetters(headText, SCOPE_START_FLOOR_LETTERS);
  const floorW = Math.min(
    nameFull,
    measureTextPx(nameEl, `${prefix}…`, nameFull, [...headText].length),
  );
  const min = chrome + floorW;
  return { full, min, shortFull: min, hasNoun: false, shrinkable: full > min };
}

export function measureAgent(agentEl: HTMLElement | null) {
  if (!agentEl || isHidden(agentEl)) return { full: 0, mark: 0 };
  const pad = outerMarginPad(agentEl);
  const markW = Math.ceil(
    agentEl.querySelector<HTMLElement>(".note-ask-agent-mark")?.getBoundingClientRect().width || 14,
  );
  const nameFull = Math.ceil(
    agentEl.querySelector<HTMLElement>(".note-ask-model-name")?.scrollWidth || 0,
  );
  const isButton = agentEl.tagName === "BUTTON";
  // Full always reserves the 12px chevron slot (hidden on plain) so adding a second program keeps size.
  const full = Math.ceil(pad + markW + 2 + nameFull + 2 + 12);
  const mark = Math.ceil(pad + markW + (isButton ? 2 + 12 : 0));
  return { full, mark };
}

export function measureModel(modelEl: HTMLElement | null) {
  if (!modelEl || isHidden(modelEl)) {
    return { full: 0, min: 0, arrow: 0, shrinkable: false, canCollapseToArrow: false };
  }
  const pad = outerMarginPad(modelEl);
  const nameEl = modelEl.querySelector<HTMLElement>(".note-ask-model-name");
  const isButton = modelEl.tagName === "BUTTON";
  if (!nameEl) {
    const cur = Math.ceil(modelEl.getBoundingClientRect().width);
    return { full: cur, min: cur, arrow: cur, shrinkable: false, canCollapseToArrow: false };
  }
  const nameFull = Math.ceil(nameEl.scrollWidth);
  const chevW = isButton ? 12 : 0;
  const gap = isButton ? 2 : 0;
  const full = Math.ceil(pad + nameFull + gap + chevW);
  const arrow = isButton ? Math.ceil(pad + chevW) : full;
  const text = nameEl.textContent ?? "";
  const prefix = modelFloorPrefix(text);
  if (!prefix) {
    return { full, min: full, arrow, shrinkable: false, canCollapseToArrow: isButton };
  }
  const floorW = Math.min(
    nameFull,
    measureTextPx(nameEl, `${prefix}…`, nameFull, [...text].length),
  );
  const min = Math.ceil(pad + floorW + gap + chevW);
  return { full, min, arrow, shrinkable: full > min, canCollapseToArrow: isButton };
}

/** Minimum width the "Working in “<3 letters>…" chip needs before wrapping to row 1. */
export function measureWorking(workingEl: HTMLElement | null): { min: number } {
  if (!workingEl || isHidden(workingEl)) return { min: 0 };
  const nameEl = workingEl.querySelector<HTMLElement>(".truncate");
  const cur = Math.ceil(workingEl.getBoundingClientRect().width);
  if (!nameEl) return { min: cur };
  const nameRectW = Math.ceil(nameEl.getBoundingClientRect().width);
  const nameFull = Math.ceil(nameEl.scrollWidth);
  const chrome = Math.max(0, cur - nameRectW);
  const text = nameEl.textContent ?? "";
  const open = text.indexOf("“");
  const keep =
    open >= 0
      ? text.slice(0, Math.min(text.length, open + 1 + WORKING_KEEP_LETTERS))
      : prefixWithLetters(text, NOTE_FLOOR_LETTERS);
  const floorW = Math.min(nameFull, measureTextPx(nameEl, `${keep}…`, nameFull, [...text].length));
  return { min: chrome + floorW };
}

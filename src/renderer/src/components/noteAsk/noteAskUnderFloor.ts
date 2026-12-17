import {
  bumpNoteAskUnderMeasureGeneration,
  cacheKeyOf,
  computedStyleOf,
  countLetters,
  isHidden,
  measureTextPx,
  modelFloorPrefix,
  NOTE_FLOOR_LETTERS,
  outerMarginPad,
  prefixWithLetters,
  SCOPE_START_FLOOR_LETTERS,
  SCOPE_WHOLE_MAX_LETTERS,
  splitLeftOutSuffix,
  unclippedTextWidth,
} from "./noteAskUnderText";

export {
  bumpNoteAskUnderMeasureGeneration,
  computedStyleOf,
  countLetters,
  isHidden,
  measureTextPx,
  modelFloorPrefix,
  NOTE_FLOOR_LETTERS,
  prefixWithLetters,
  SCOPE_START_FLOOR_LETTERS,
  SCOPE_WHOLE_MAX_LETTERS,
  splitLeftOutSuffix,
};

const NOTE_ICON_PX = 24;
const QUOTE_MIN_PX = 112;
const WORKING_KEEP_LETTERS = 3;

const elementCache = new WeakMap<HTMLElement, { key: string; value: unknown }>();

function withCached<T>(
  el: HTMLElement,
  key: string,
  compute: () => { value: T; cacheable: boolean },
): T {
  const cached = elementCache.get(el);
  if (cached && cached.key === key) return cached.value as T;
  const { value, cacheable } = compute();
  if (cacheable) elementCache.set(el, { key, value });
  return value;
}

export function measureNote(noteEl: HTMLElement | null, inIconMode: boolean) {
  if (!noteEl || isHidden(noteEl)) {
    return { full: 0, min: 0, iconOnly: 0, shrinkable: false, canCollapseToIcon: false };
  }
  return withCached(noteEl, cacheKeyOf(noteEl, `note:${noteEl.dataset.testid ?? ""}`), () => {
    const curFloat = noteEl.getBoundingClientRect().width;
    if (noteEl.dataset.testid !== "note-ask-note-chip") {
      const quoteEl = noteEl.querySelector<HTMLElement>(".note-ask-chip-quote");
      const nameEl = noteEl.querySelector<HTMLElement>(".note-ask-chip-name");
      const nameRectW = nameEl ? nameEl.getBoundingClientRect().width : 0;
      const quoteRectW = quoteEl ? quoteEl.getBoundingClientRect().width : 0;
      const nameFull = nameEl ? unclippedTextWidth(nameEl) : 0;
      const quoteFull = quoteEl ? unclippedTextWidth(quoteEl) : 0;
      const chromeFloat = Math.max(0, curFloat - nameRectW - quoteRectW);
      const full = Math.ceil(chromeFloat + nameFull + quoteFull);
      const min = Math.min(full, QUOTE_MIN_PX);
      return {
        value: { full, min, iconOnly: min, shrinkable: full > min, canCollapseToIcon: false },
        cacheable: full > 0,
      };
    }
    const nameEl = noteEl.querySelector<HTMLElement>(".truncate");
    if (!nameEl) {
      const cur = Math.ceil(curFloat);
      return {
        value: {
          full: cur,
          min: cur,
          iconOnly: NOTE_ICON_PX,
          shrinkable: false,
          canCollapseToIcon: true,
        },
        cacheable: cur > 0,
      };
    }
    const nameRectW = nameEl.getBoundingClientRect().width;
    const nameFull = unclippedTextWidth(nameEl);
    const iconW =
      noteEl.querySelector<HTMLElement>(".note-ask-chip-icon")?.getBoundingClientRect().width || 14;
    const chromeFloat = !inIconMode ? Math.max(0, curFloat - nameRectW) : iconW + 25;
    const full = Math.ceil(chromeFloat + nameFull);
    const text = nameEl.textContent ?? "";
    if (countLetters(text) <= NOTE_FLOOR_LETTERS) {
      return {
        value: {
          full,
          min: full,
          iconOnly: NOTE_ICON_PX,
          shrinkable: false,
          canCollapseToIcon: true,
        },
        cacheable: !inIconMode && nameFull > 0,
      };
    }
    const prefix = prefixWithLetters(text, NOTE_FLOOR_LETTERS);
    const floorW = Math.min(
      nameFull,
      measureTextPx(nameEl, `${prefix}…`, nameFull, [...text].length),
    );
    const min = Math.ceil(chromeFloat + floorW);
    return {
      value: { full, min, iconOnly: NOTE_ICON_PX, shrinkable: full > min, canCollapseToIcon: true },
      cacheable: !inIconMode && nameFull > 0,
    };
  });
}

export function measureScope(scopeEl: HTMLElement | null, inScopeShort: boolean) {
  if (!scopeEl || isHidden(scopeEl)) {
    return { full: 0, min: 0, shortFull: 0, hasNoun: false, shrinkable: false };
  }
  const fixed = scopeEl.hasAttribute("data-scope-fixed");
  return withCached(scopeEl, cacheKeyOf(scopeEl, fixed ? "scope:fixed" : "scope:flex"), () => {
    const curFloat = scopeEl.getBoundingClientRect().width;
    if (fixed) {
      const nounEl = scopeEl.querySelector<HTMLElement>(".note-ask-scope-noun");
      const nounText = nounEl?.textContent ?? "";
      if (!nounEl || nounText.length === 0) {
        const cur = Math.ceil(curFloat);
        return {
          value: { full: cur, min: cur, shortFull: cur, hasNoun: false, shrinkable: false },
          cacheable: cur > 0,
        };
      }
      if (!inScopeShort) {
        const liveW = nounEl.getBoundingClientRect().width;
        const nounW = liveW > 0 ? liveW : measureTextPx(scopeEl, nounText, 0, 0);
        const full = Math.ceil(curFloat);
        return {
          value: {
            full,
            min: full,
            shortFull: Math.ceil(Math.max(0, curFloat - nounW)),
            hasNoun: nounW > 0,
            shrinkable: false,
          },
          cacheable: full > 0,
        };
      }
      const nounW = unclippedTextWidth(nounEl) || measureTextPx(scopeEl, nounText, 0, 0);
      const full = Math.ceil(curFloat + nounW);
      return {
        value: {
          full,
          min: full,
          shortFull: Math.ceil(curFloat),
          hasNoun: nounW > 0,
          shrinkable: false,
        },
        cacheable: full > 0,
      };
    }
    const nameEl =
      scopeEl.querySelector<HTMLElement>(".note-ask-scope-name") ??
      scopeEl.querySelector<HTMLElement>(".truncate");
    if (!nameEl) {
      const cur = Math.ceil(curFloat);
      return {
        value: { full: cur, min: cur, shortFull: cur, hasNoun: false, shrinkable: false },
        cacheable: cur > 0,
      };
    }
    const tailText = scopeEl.querySelector<HTMLElement>(".note-ask-scope-tail")?.textContent ?? "";
    const nameRectW = nameEl.getBoundingClientRect().width;
    const nameFull = unclippedTextWidth(nameEl);
    const chromeFloat = Math.max(0, curFloat - nameRectW);
    const full = Math.ceil(chromeFloat + nameFull);
    const headText = nameEl.textContent ?? "";
    const fullText = headText + tailText;
    if (
      countLetters(fullText) <= SCOPE_WHOLE_MAX_LETTERS ||
      countLetters(headText) <= SCOPE_START_FLOOR_LETTERS
    ) {
      return {
        value: { full, min: full, shortFull: full, hasNoun: false, shrinkable: false },
        cacheable: nameFull > 0,
      };
    }
    const prefix = prefixWithLetters(headText, SCOPE_START_FLOOR_LETTERS);
    const floorW = Math.min(
      nameFull,
      measureTextPx(nameEl, `${prefix}…`, nameFull, [...headText].length),
    );
    const min = Math.ceil(chromeFloat + floorW);
    return {
      value: { full, min, shortFull: min, hasNoun: false, shrinkable: full > min },
      cacheable: nameFull > 0,
    };
  });
}

export function measureAgent(agentEl: HTMLElement | null) {
  if (!agentEl || isHidden(agentEl)) return { full: 0, mark: 0 };
  return withCached(agentEl, cacheKeyOf(agentEl, `agent:${agentEl.dataset.agentId ?? ""}`), () => {
    const pad = outerMarginPad(agentEl);
    const markW =
      agentEl.querySelector<HTMLElement>(".note-ask-agent-mark")?.getBoundingClientRect().width ||
      14;
    const nameEl = agentEl.querySelector<HTMLElement>(".note-ask-model-name");
    const nameFull = nameEl && !isHidden(nameEl) ? unclippedTextWidth(nameEl) : 0;
    const isButton = agentEl.tagName === "BUTTON";
    // Full always reserves the 12px chevron slot (hidden on plain) so adding a second program keeps size.
    const full = Math.ceil(pad + markW + 2 + nameFull + 2 + 12);
    const mark = Math.ceil(pad + markW + (isButton ? 2 + 12 : 0));
    return { value: { full, mark }, cacheable: nameFull > 0 };
  });
}

export function measureModel(modelEl: HTMLElement | null) {
  if (!modelEl || isHidden(modelEl)) {
    return { full: 0, min: 0, arrow: 0, shrinkable: false, canCollapseToArrow: false };
  }
  return withCached(modelEl, cacheKeyOf(modelEl, "model"), () => {
    const pad = outerMarginPad(modelEl);
    const nameEl = modelEl.querySelector<HTMLElement>(".note-ask-model-name");
    const isButton = modelEl.tagName === "BUTTON";
    if (!nameEl) {
      const cur = Math.ceil(modelEl.getBoundingClientRect().width);
      return {
        value: { full: cur, min: cur, arrow: cur, shrinkable: false, canCollapseToArrow: false },
        cacheable: cur > 0,
      };
    }
    const nameFull = isHidden(nameEl) ? 0 : unclippedTextWidth(nameEl);
    const chevW = isButton ? 12 : 0;
    const gap = isButton ? 2 : 0;
    const full = Math.ceil(pad + nameFull + gap + chevW);
    const arrow = isButton ? Math.ceil(pad + chevW) : full;
    const text = nameEl.textContent ?? "";
    const prefix = modelFloorPrefix(text);
    if (!prefix) {
      return {
        value: { full, min: full, arrow, shrinkable: false, canCollapseToArrow: isButton },
        cacheable: nameFull > 0,
      };
    }
    const floorW = Math.min(
      nameFull,
      measureTextPx(nameEl, `${prefix}…`, nameFull, [...text].length),
    );
    const min = Math.ceil(pad + floorW + gap + chevW);
    return {
      value: { full, min, arrow, shrinkable: full > min, canCollapseToArrow: isButton },
      cacheable: nameFull > 0,
    };
  });
}

/** Measures the mode button once per `(element, label, font)` so subpixel rounding never shifts budget. */
export function measureMode(modeEl: HTMLElement | null): number {
  if (!modeEl || isHidden(modeEl)) return 0;
  return withCached(modeEl, cacheKeyOf(modeEl, `mode:${modeEl.dataset.mode ?? ""}`), () => {
    const width = Math.ceil(modeEl.getBoundingClientRect().width);
    return { value: width, cacheable: width > 0 };
  });
}

/** Minimum width the "Working in “<3 letters>…" chip needs before wrapping to row 1. */
export function measureWorking(workingEl: HTMLElement | null): { min: number } {
  if (!workingEl || isHidden(workingEl)) return { min: 0 };
  return withCached(workingEl, cacheKeyOf(workingEl, "working"), () => {
    const nameEl = workingEl.querySelector<HTMLElement>(".truncate");
    const curFloat = workingEl.getBoundingClientRect().width;
    if (!nameEl) {
      const min = Math.ceil(curFloat);
      return { value: { min }, cacheable: min > 0 };
    }
    const nameRectW = nameEl.getBoundingClientRect().width;
    const nameFull = unclippedTextWidth(nameEl);
    const chromeFloat = Math.max(0, curFloat - nameRectW);
    const text = nameEl.textContent ?? "";
    const open = text.indexOf("“");
    const keep =
      open >= 0
        ? text.slice(0, Math.min(text.length, open + 1 + WORKING_KEEP_LETTERS))
        : prefixWithLetters(text, NOTE_FLOOR_LETTERS);
    const floorW = Math.min(
      nameFull,
      measureTextPx(nameEl, `${keep}…`, nameFull, [...text].length),
    );
    return { value: { min: Math.ceil(chromeFloat + floorW) }, cacheable: nameFull > 0 };
  });
}

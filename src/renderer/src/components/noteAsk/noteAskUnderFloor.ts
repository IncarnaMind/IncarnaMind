import { measureAgent, measureMode, measureModel, measureWorking } from "./noteAskUnderControls";
import {
  bumpNoteAskUnderMeasureGeneration,
  cacheKeyOf,
  computedStyleOf,
  countLetters,
  fixedPartsChrome,
  isHidden,
  measureTextPx,
  modelFloorPrefix,
  NOTE_FLOOR_LETTERS,
  prefixWithLetters,
  resolveChipChrome,
  SCOPE_START_FLOOR_LETTERS,
  SCOPE_WHOLE_MAX_LETTERS,
  savedBaseChromeOf,
  splitLeftOutSuffix,
  unclippedPartsWidth,
  unclippedTextWidth,
  withCached,
} from "./noteAskUnderText";

export {
  bumpNoteAskUnderMeasureGeneration,
  computedStyleOf,
  countLetters,
  isHidden,
  measureAgent,
  measureMode,
  measureModel,
  measureTextPx,
  measureWorking,
  modelFloorPrefix,
  NOTE_FLOOR_LETTERS,
  prefixWithLetters,
  SCOPE_START_FLOOR_LETTERS,
  SCOPE_WHOLE_MAX_LETTERS,
  splitLeftOutSuffix,
};

const NOTE_ICON_PX = 24;
const QUOTE_MIN_PX = 112;

export function measureNote(noteEl: HTMLElement | null, inIconMode: boolean) {
  if (!noteEl || isHidden(noteEl)) {
    return { full: 0, min: 0, iconOnly: 0, shrinkable: false, canCollapseToIcon: false };
  }
  const testId = noteEl.dataset.testid ?? "";
  return withCached(noteEl, cacheKeyOf(noteEl, `note:${testId}`), () => {
    const curFloat = noteEl.getBoundingClientRect().width;
    if (testId !== "note-ask-note-chip") {
      const quoteEl = noteEl.querySelector<HTMLElement>(".note-ask-chip-quote");
      const nameEl = noteEl.querySelector<HTMLElement>(".note-ask-chip-name");
      const nameRectW = nameEl ? nameEl.getBoundingClientRect().width : 0;
      const quoteRectW = quoteEl ? quoteEl.getBoundingClientRect().width : 0;
      const nameFull = nameEl ? unclippedTextWidth(nameEl) : 0;
      const quoteFull = quoteEl ? unclippedTextWidth(quoteEl) : 0;
      const starved = (nameFull > 0 && nameRectW < 1) || (quoteFull > 0 && quoteRectW < 1);
      const { chromeFloat, reliable } = resolveChipChrome(
        noteEl,
        new Set<Element | null>([nameEl, quoteEl]),
        `quote:${noteEl.tagName}`,
        curFloat,
        nameRectW + quoteRectW,
        0,
        starved,
        Math.max(0, curFloat),
      );
      const full = Math.ceil(chromeFloat + nameFull + quoteFull);
      const min = Math.min(full, QUOTE_MIN_PX);
      return {
        value: { full, min, iconOnly: min, shrinkable: full > min, canCollapseToIcon: false },
        cacheable: reliable && full > 0,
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
        cacheable: !inIconMode && cur > 0,
      };
    }
    const nameRectW = nameEl.getBoundingClientRect().width;
    const nameFull = unclippedTextWidth(nameEl);
    const iconW =
      noteEl.querySelector<HTMLElement>(".note-ask-chip-icon")?.getBoundingClientRect().width || 14;
    const baseKey = `note-chip:${noteEl.tagName}`;
    const { chromeFloat, reliable } = inIconMode
      ? { chromeFloat: savedBaseChromeOf(noteEl, baseKey) ?? iconW + 25, reliable: false }
      : resolveChipChrome(
          noteEl,
          new Set<Element | null>([nameEl]),
          baseKey,
          curFloat,
          nameRectW,
          0,
          nameFull > 0 && nameRectW < 1,
          iconW + 25,
        );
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
        cacheable: reliable && nameFull > 0,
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
      cacheable: reliable && nameFull > 0,
    };
  });
}

function measureFixedScope(scopeEl: HTMLElement, inScopeShort: boolean) {
  const curFloat = scopeEl.getBoundingClientRect().width;
  const textWrapper =
    scopeEl.querySelector<HTMLElement>(".note-ask-scope-text") ??
    scopeEl.querySelector<HTMLElement>(".note-ask-scope-name") ??
    scopeEl.querySelector<HTMLElement>(".truncate");
  const nounEl = scopeEl.querySelector<HTMLElement>(".note-ask-scope-noun");
  const nounText = nounEl?.textContent ?? "";
  const fixedChrome = textWrapper
    ? fixedPartsChrome(scopeEl, new Set<Element | null>([textWrapper]))
    : null;
  if (fixedChrome !== null && textWrapper) {
    const textW = unclippedPartsWidth(textWrapper);
    const nounW =
      nounEl && nounText.length > 0
        ? unclippedTextWidth(nounEl) || measureTextPx(scopeEl, nounText, 0, 0)
        : 0;
    const fullFloat = fixedChrome + textW;
    const full = Math.ceil(fullFloat);
    return {
      value: {
        full,
        min: full,
        shortFull: Math.ceil(Math.max(0, fullFloat - nounW)),
        hasNoun: nounW > 0,
        shrinkable: false,
      },
      cacheable: textW > 0,
    };
  }
  if (!nounEl || nounText.length === 0) {
    const cur = Math.ceil(curFloat);
    return {
      value: { full: cur, min: cur, shortFull: cur, hasNoun: false, shrinkable: false },
      cacheable: cur > 0,
    };
  }
  const liveW = nounEl.getBoundingClientRect().width;
  if (!inScopeShort || liveW > 1) {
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
    cacheable: false,
  };
}

export function measureScope(scopeEl: HTMLElement | null, inScopeShort: boolean) {
  if (!scopeEl || isHidden(scopeEl)) {
    return { full: 0, min: 0, shortFull: 0, hasNoun: false, shrinkable: false };
  }
  const fixed = scopeEl.hasAttribute("data-scope-fixed");
  const walled = scopeEl.hasAttribute("data-walled");
  const hasRemove = scopeEl.querySelector('[data-testid="note-ask-scope-remove"]') !== null;
  const variant = `scope:${fixed ? "fixed" : "flex"}:${walled ? "w" : "o"}:${hasRemove ? "x" : "0"}`;
  return withCached(scopeEl, cacheKeyOf(scopeEl, variant), () => {
    if (fixed) return measureFixedScope(scopeEl, inScopeShort);
    const curFloat = scopeEl.getBoundingClientRect().width;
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
    const textWrapper = scopeEl.querySelector<HTMLElement>(".note-ask-scope-text") ?? nameEl;
    const tailEl = scopeEl.querySelector<HTMLElement>(".note-ask-scope-tail");
    const tailText = tailEl?.textContent ?? "";
    const tailFull = tailEl ? unclippedTextWidth(tailEl) : 0;
    const nameRectW = nameEl.getBoundingClientRect().width;
    const nameFull = unclippedTextWidth(nameEl);
    const { chromeFloat, reliable } = resolveChipChrome(
      scopeEl,
      new Set<Element | null>([textWrapper]),
      variant,
      curFloat,
      nameRectW,
      tailFull,
      nameFull > 0 && nameRectW < 1,
      Math.max(curFloat, tailFull),
    );
    const full = Math.ceil(chromeFloat + nameFull);
    const headText = nameEl.textContent ?? "";
    if (
      countLetters(headText + tailText) <= SCOPE_WHOLE_MAX_LETTERS ||
      countLetters(headText) <= SCOPE_START_FLOOR_LETTERS
    ) {
      return {
        value: { full, min: full, shortFull: full, hasNoun: false, shrinkable: false },
        cacheable: reliable && nameFull > 0,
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
      cacheable: reliable && nameFull > 0,
    };
  });
}

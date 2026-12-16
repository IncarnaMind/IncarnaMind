import { type RefObject, useLayoutEffect } from "react";
import {
  countLetters,
  measureTextPx,
  modelFloorPrefix,
  NOTE_FLOOR_LETTERS,
  prefixWithLetters,
  SCOPE_START_FLOOR_LETTERS,
  SCOPE_WHOLE_MAX_LETTERS,
} from "./noteAskUnderFloor";

export type NoteAskUnderFit =
  | "full"
  | "agent-mark"
  | "cut-note"
  | "cut-scope"
  | "cut-model"
  | "note-icon";

export type NoteAskUnderTrim = "scope" | "model" | null;

const NOTE_ICON_PX = 24;
const QUOTE_MIN_PX = 112;
const noteChromeCache = new WeakMap<HTMLElement, number>();

const outerMarginPad = (el: HTMLElement): number => {
  const cs = getComputedStyle(el);
  return (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0);
};

const isHidden = (el: HTMLElement | null): boolean =>
  !el || getComputedStyle(el).display === "none";

function measureNote(noteEl: HTMLElement | null, inIconMode: boolean) {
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
    return { full, min: full, iconOnly: NOTE_ICON_PX, shrinkable: false, canCollapseToIcon: true };
  }
  const prefix = prefixWithLetters(text, NOTE_FLOOR_LETTERS);
  const floorW = Math.min(
    nameFull,
    measureTextPx(nameEl, `${prefix}…`, nameFull, [...text].length),
  );
  const min = chrome + floorW;
  return { full, min, iconOnly: NOTE_ICON_PX, shrinkable: full > min, canCollapseToIcon: true };
}

function measureScope(scopeEl: HTMLElement | null) {
  if (!scopeEl || isHidden(scopeEl)) return { full: 0, min: 0, shrinkable: false };
  const cur = Math.ceil(scopeEl.getBoundingClientRect().width);
  if (scopeEl.hasAttribute("data-scope-fixed")) return { full: cur, min: cur, shrinkable: false };
  const nameEl =
    scopeEl.querySelector<HTMLElement>(".note-ask-scope-name") ??
    scopeEl.querySelector<HTMLElement>(".truncate");
  if (!nameEl) return { full: cur, min: cur, shrinkable: false };
  const tailEl = scopeEl.querySelector<HTMLElement>(".note-ask-scope-tail");
  const nameRectW = Math.ceil(nameEl.getBoundingClientRect().width);
  const nameFull = Math.ceil(nameEl.scrollWidth);
  const chrome = Math.max(0, cur - nameRectW);
  const full = chrome + nameFull;
  const headText = nameEl.textContent ?? "";
  const fullText = headText + (tailEl?.textContent ?? "");
  if (
    countLetters(fullText) <= SCOPE_WHOLE_MAX_LETTERS ||
    countLetters(headText) <= SCOPE_START_FLOOR_LETTERS
  ) {
    return { full, min: full, shrinkable: false };
  }
  const prefix = prefixWithLetters(headText, SCOPE_START_FLOOR_LETTERS);
  const floorW = Math.min(
    nameFull,
    measureTextPx(nameEl, `${prefix}…`, nameFull, [...headText].length),
  );
  const min = chrome + floorW;
  return { full, min, shrinkable: full > min };
}

function measureAgent(agentEl: HTMLElement | null) {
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

function measureModel(modelEl: HTMLElement | null) {
  if (!modelEl || isHidden(modelEl)) return { full: 0, min: 0, shrinkable: false };
  const pad = outerMarginPad(modelEl);
  const nameEl = modelEl.querySelector<HTMLElement>(".note-ask-model-name");
  const isButton = modelEl.tagName === "BUTTON";
  if (!nameEl) {
    const cur = Math.ceil(modelEl.getBoundingClientRect().width);
    return { full: cur, min: cur, shrinkable: false };
  }
  const nameFull = Math.ceil(nameEl.scrollWidth);
  const chevW = isButton ? 12 : 0;
  const gap = isButton ? 2 : 0;
  const full = Math.ceil(pad + nameFull + gap + chevW);
  const text = nameEl.textContent ?? "";
  const prefix = modelFloorPrefix(text);
  if (!prefix) return { full, min: full, shrinkable: false };
  const floorW = Math.min(
    nameFull,
    measureTextPx(nameEl, `${prefix}…`, nameFull, [...text].length),
  );
  const min = Math.ceil(pad + floorW + gap + chevW);
  return { full, min, shrinkable: full > min };
}

/**
 * Computes the strict give-way step for `.note-ask-under` (#4392, #4442):
 * 1) AI program to mark alone, 2) Note name to its 8-letter floor, 3) Folder/Document name in its
 * middle to its 6-letter+ending floor (<=12 letters and fixed words stay whole), 4) model name to
 * its first-word/6-letter floor, 5) Note chip to its icon alone. Working-in keeps main's exception.
 */
export function computeNoteAskUnderFit(row: HTMLElement): {
  fit: NoteAskUnderFit | null;
  trim: NoteAskUnderTrim;
  noteMinPx: number | null;
  scopeMinPx: number | null;
  modelMinPx: number | null;
} {
  const aboutEl = row.querySelector<HTMLElement>(".note-ask-input-about");
  if (
    aboutEl?.classList.contains("note-ask-input-about--working") ||
    aboutEl?.querySelector('[data-testid="note-ask-working-note"]')
  ) {
    return { fit: null, trim: null, noteMinPx: null, scopeMinPx: null, modelMinPx: null };
  }
  const cs = getComputedStyle(row);
  const avail =
    row.clientWidth -
    (Number.parseFloat(cs.paddingLeft) || 0) -
    (Number.parseFloat(cs.paddingRight) || 0);
  if (avail <= 0) {
    return { fit: "full", trim: null, noteMinPx: null, scopeMinPx: null, modelMinPx: null };
  }

  const noteEl =
    aboutEl?.querySelector<HTMLElement>(
      '[data-testid="note-ask-note-chip"], [data-testid="note-ask-quote"]',
    ) ?? null;
  const scopeEl =
    aboutEl?.querySelector<HTMLElement>('[data-testid="note-ask-scope-chip"]') ?? null;
  const agentEl = row.querySelector<HTMLElement>(".note-ask-agent");
  const modelEl = row.querySelector<HTMLElement>(
    '[data-testid="note-ask-model"], [data-testid="note-ask-model-only"]',
  );
  const modeEl = row.querySelector<HTMLElement>('[data-testid="note-ask-mode-choice"]');

  const outerGap = Number.parseFloat(cs.columnGap) || Number.parseFloat(cs.gap) || 4;
  const innerGap = aboutEl
    ? Number.parseFloat(getComputedStyle(aboutEl).columnGap) ||
      Number.parseFloat(getComputedStyle(aboutEl).gap) ||
      6
    : 6;

  const visibleOuter = [aboutEl, agentEl, modelEl, modeEl].filter((el) => !isHidden(el)).length;
  const hasBothAbout = !isHidden(noteEl) && !isHidden(scopeEl);
  const gaps = Math.max(0, visibleOuter - 1) * outerGap + (hasBothAbout ? innerGap : 0);

  const note = measureNote(noteEl, row.dataset.fit === "note-icon");
  const scope = measureScope(scopeEl);
  const agent = measureAgent(agentEl);
  const model = measureModel(modelEl);
  const wMode = isHidden(modeEl) ? 0 : Math.ceil(modeEl?.getBoundingClientRect().width ?? 0);

  const budget = avail - gaps - wMode;
  const mins = {
    noteMinPx: note.full > 0 ? note.min : null,
    scopeMinPx: scope.full > 0 ? scope.min : null,
    modelMinPx: model.full > 0 ? model.min : null,
  };

  if (note.full + scope.full + agent.full + model.full <= budget) {
    return { fit: "full", trim: null, ...mins };
  }
  if (note.full + scope.full + agent.mark + model.full <= budget) {
    return { fit: "agent-mark", trim: null, ...mins };
  }
  if (note.shrinkable && note.min + scope.full + agent.mark + model.full <= budget) {
    return { fit: "cut-note", trim: null, ...mins };
  }
  if (scope.shrinkable && note.min + scope.min + agent.mark + model.full <= budget) {
    return { fit: "cut-scope", trim: null, ...mins };
  }
  if (model.shrinkable && note.min + scope.min + agent.mark + model.min <= budget) {
    return { fit: "cut-model", trim: null, ...mins };
  }
  if (note.canCollapseToIcon) {
    if (note.iconOnly + scope.full + agent.mark + model.full <= budget) {
      return { fit: "note-icon", trim: null, ...mins };
    }
    if (scope.shrinkable && note.iconOnly + scope.min + agent.mark + model.full <= budget) {
      return { fit: "note-icon", trim: "scope", ...mins };
    }
    return { fit: "note-icon", trim: "model", ...mins };
  }
  return { fit: "cut-model", trim: null, ...mins };
}

function syncCssPx(row: HTMLElement, name: string, value: number | null): void {
  const next = value !== null ? `${value}px` : "";
  if (row.style.getPropertyValue(name) !== next) {
    if (next) row.style.setProperty(name, next);
    else row.style.removeProperty(name);
  }
}

/** Keeps `.note-ask-under`'s `data-fit` step synchronized with its width and child labels. */
export function useNoteAskUnderFit(rowRef: RefObject<HTMLDivElement | null>): void {
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const apply = () => {
      const { fit, trim, noteMinPx, scopeMinPx, modelMinPx } = computeNoteAskUnderFit(row);
      if (fit === null) {
        if ("fit" in row.dataset) delete row.dataset.fit;
      } else if (row.dataset.fit !== fit) {
        row.dataset.fit = fit;
      }
      if (trim === null) {
        if ("fitTrim" in row.dataset) delete row.dataset.fitTrim;
      } else if (row.dataset.fitTrim !== trim) {
        row.dataset.fitTrim = trim;
      }
      syncCssPx(row, "--note-ask-note-min", noteMinPx);
      syncCssPx(row, "--note-ask-scope-min", scopeMinPx);
      syncCssPx(row, "--note-ask-model-min", modelMinPx);
    };
    apply();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(apply) : null;
    ro?.observe(row);
    const mo =
      typeof MutationObserver === "function"
        ? new MutationObserver((records) => {
            if (
              records.every(
                (r) =>
                  r.type === "attributes" &&
                  r.target === row &&
                  (r.attributeName === "data-fit" ||
                    r.attributeName === "data-fit-trim" ||
                    r.attributeName === "style"),
              )
            ) {
              return;
            }
            apply();
          })
        : null;
    mo?.observe(row, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-mode", "data-scope-kind", "data-scope-fixed", "data-agent-id"],
    });
    return () => {
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [rowRef]);
}

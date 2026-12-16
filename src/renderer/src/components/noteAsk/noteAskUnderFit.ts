import { type RefObject, useLayoutEffect } from "react";

export type NoteAskUnderFit = "full" | "agent-mark" | "cut-model" | "cut-scope" | "cut-note";

const PLAIN_MODEL_MIN_PX = 48;
const SCOPE_NAME_MIN_PX = 44;

function outerMarginPad(el: HTMLElement): number {
  const cs = getComputedStyle(el);
  return (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0);
}

function isHidden(el: HTMLElement | null): boolean {
  return !el || getComputedStyle(el).display === "none";
}

function measureNoteFull(noteEl: HTMLElement | null): number {
  if (!noteEl || isHidden(noteEl)) return 0;
  const cur = Math.ceil(noteEl.getBoundingClientRect().width);
  const quoteEl = noteEl.querySelector<HTMLElement>(".note-ask-chip-quote");
  const nameEl =
    noteEl.querySelector<HTMLElement>(".note-ask-chip-name") ??
    noteEl.querySelector<HTMLElement>(".truncate");
  let extra = 0;
  if (nameEl) extra += Math.max(0, Math.ceil(nameEl.scrollWidth - nameEl.clientWidth));
  if (quoteEl) extra += Math.max(0, Math.ceil(quoteEl.scrollWidth - quoteEl.clientWidth));
  return cur + extra;
}

function measureScope(scopeEl: HTMLElement | null): {
  full: number;
  min: number;
  shrinkable: boolean;
} {
  if (!scopeEl || isHidden(scopeEl)) return { full: 0, min: 0, shrinkable: false };
  const cur = Math.ceil(scopeEl.getBoundingClientRect().width);
  if (scopeEl.hasAttribute("data-scope-fixed")) {
    return { full: cur, min: cur, shrinkable: false };
  }
  const nameEl =
    scopeEl.querySelector<HTMLElement>(".note-ask-scope-name") ??
    scopeEl.querySelector<HTMLElement>(".truncate");
  if (!nameEl) return { full: cur, min: cur, shrinkable: false };
  const nameRectW = Math.ceil(nameEl.getBoundingClientRect().width);
  const nameFull = Math.ceil(nameEl.scrollWidth);
  const chrome = Math.max(0, cur - nameRectW);
  const full = chrome + nameFull;
  const min = chrome + Math.min(nameFull, SCOPE_NAME_MIN_PX);
  return { full, min, shrinkable: full > min };
}

function measureAgent(agentEl: HTMLElement | null): { full: number; mark: number } {
  if (!agentEl || isHidden(agentEl)) return { full: 0, mark: 0 };
  const pad = outerMarginPad(agentEl);
  const markEl = agentEl.querySelector<HTMLElement>(".note-ask-agent-mark");
  const nameEl = agentEl.querySelector<HTMLElement>(".note-ask-model-name");
  const markW = Math.ceil(markEl?.getBoundingClientRect().width || 14);
  const nameFull = Math.ceil(nameEl?.scrollWidth || 0);
  const isButton = agentEl.tagName === "BUTTON";
  // Full always reserves the 12px chevron slot (hidden on plain) so adding a second program keeps size.
  const full = Math.ceil(pad + markW + 2 + nameFull + 2 + 12);
  const mark = Math.ceil(pad + markW + (isButton ? 2 + 12 : 0));
  return { full, mark };
}

function measureModel(modelEl: HTMLElement | null): {
  full: number;
  min: number;
  shrinkable: boolean;
} {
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
  const min = isButton ? Math.ceil(pad + chevW) : Math.min(full, PLAIN_MODEL_MIN_PX);
  return { full, min, shrinkable: full > min };
}

/**
 * Computes the strict give-way step for `.note-ask-under` (#4392, #4442):
 * a) AI program to mark alone (never a cut stub), b) model name, c) Folder/Document name in middle
 * (never fixed words), d) Note name last.
 */
export function computeNoteAskUnderFit(row: HTMLElement): {
  fit: NoteAskUnderFit;
  scopeMinPx: number | null;
} {
  const cs = getComputedStyle(row);
  const avail =
    row.clientWidth -
    (Number.parseFloat(cs.paddingLeft) || 0) -
    (Number.parseFloat(cs.paddingRight) || 0);
  if (avail <= 0) return { fit: "full", scopeMinPx: null };

  const aboutEl = row.querySelector<HTMLElement>(".note-ask-input-about");
  const noteEl =
    aboutEl?.querySelector<HTMLElement>(
      '[data-testid="note-ask-note-chip"], [data-testid="note-ask-quote"], [data-testid="note-ask-working-note"]',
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

  const wNote = measureNoteFull(noteEl);
  const scope = measureScope(scopeEl);
  const agent = measureAgent(agentEl);
  const model = measureModel(modelEl);
  const wMode = isHidden(modeEl) ? 0 : Math.ceil(modeEl?.getBoundingClientRect().width ?? 0);

  const budget = avail - gaps - wMode;
  const scopeMinPx = scope.shrinkable ? scope.min : null;

  if (wNote + scope.full + agent.full + model.full <= budget) {
    return { fit: "full", scopeMinPx };
  }
  if (wNote + scope.full + agent.mark + model.full <= budget) {
    return { fit: "agent-mark", scopeMinPx };
  }
  if (wNote + scope.full + agent.mark + model.min <= budget) {
    return { fit: "cut-model", scopeMinPx };
  }
  if (scope.shrinkable && wNote + scope.min + agent.mark + model.min <= budget) {
    return { fit: "cut-scope", scopeMinPx };
  }
  return { fit: "cut-note", scopeMinPx };
}

/** Keeps `.note-ask-under`'s `data-fit` step synchronized with its width and child labels. */
export function useNoteAskUnderFit(rowRef: RefObject<HTMLDivElement | null>): void {
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const apply = () => {
      const { fit, scopeMinPx } = computeNoteAskUnderFit(row);
      if (row.dataset.fit !== fit) row.dataset.fit = fit;
      const nextMin = scopeMinPx !== null ? `${scopeMinPx}px` : "";
      if (row.style.getPropertyValue("--note-ask-scope-min") !== nextMin) {
        if (nextMin) row.style.setProperty("--note-ask-scope-min", nextMin);
        else row.style.removeProperty("--note-ask-scope-min");
      }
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
                  (r.attributeName === "data-fit" || r.attributeName === "style"),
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

import { type RefObject, useLayoutEffect } from "react";
import {
  bumpNoteAskUnderMeasureGeneration,
  computedStyleOf,
  isHidden,
  measureAgent,
  measureMode,
  measureModel,
  measureNote,
  measureScope,
  measureWorking,
} from "./noteAskUnderFloor";

export type NoteAskUnderFit =
  | "full"
  | "agent-mark"
  | "cut-note"
  | "cut-scope"
  | "cut-model"
  | "note-icon"
  | "model-arrow";

export type NoteAskUnderTrim = "scope" | "model" | null;
export type NoteAskUnderRow1Fit = "full" | "cut-note" | "cut-scope" | "note-icon" | "scope-short";
export type NoteAskUnderRow1Trim = "scope" | "quote" | "wrap" | null;
export type NoteAskUnderRow2Fit = "full" | "agent-mark" | "cut-model" | "model-arrow";

export interface NoteAskUnderFitResult {
  rows: 1 | 2;
  fit: NoteAskUnderFit | null;
  trim: NoteAskUnderTrim;
  r1: NoteAskUnderRow1Fit | null;
  r1Trim: NoteAskUnderRow1Trim;
  r2: NoteAskUnderRow2Fit | null;
  noteMinPx: number | null;
  scopeMinPx: number | null;
  modelMinPx: number | null;
  /** What Row 2 leaves the model's name when it is cut: a row that wraps would sooner take a third line. */
  modelMaxPx: number | null;
}

function fitRow2(
  agent: ReturnType<typeof measureAgent>,
  model: ReturnType<typeof measureModel>,
  r2Budget: number,
): NoteAskUnderRow2Fit {
  if (agent.full + model.full <= r2Budget) return "full";
  if (agent.mark + model.full <= r2Budget) return "agent-mark";
  if (model.shrinkable && agent.mark + model.min <= r2Budget) return "cut-model";
  if (model.canCollapseToArrow && agent.mark + model.min > r2Budget) return "model-arrow";
  return model.shrinkable ? "cut-model" : "agent-mark";
}

function fitRow1(
  note: ReturnType<typeof measureNote>,
  scope: ReturnType<typeof measureScope>,
  r1Budget: number,
): { r1: NoteAskUnderRow1Fit; r1Trim: NoteAskUnderRow1Trim } {
  if (note.full + scope.full <= r1Budget) return { r1: "full", r1Trim: null };
  if (note.shrinkable && note.min + scope.full <= r1Budget) return { r1: "cut-note", r1Trim: null };
  if (scope.shrinkable && note.min + scope.min <= r1Budget) {
    return { r1: "cut-scope", r1Trim: null };
  }
  if (note.canCollapseToIcon) {
    if (note.iconOnly + scope.full <= r1Budget) return { r1: "note-icon", r1Trim: null };
    if (scope.shrinkable && note.iconOnly + scope.min <= r1Budget) {
      return { r1: "note-icon", r1Trim: "scope" };
    }
    if (scope.hasNoun) return { r1: "scope-short", r1Trim: null };
    return { r1: "note-icon", r1Trim: scope.shrinkable ? "scope" : null };
  }
  if (scope.hasNoun) {
    return { r1: "scope-short", r1Trim: note.min + scope.shortFull <= r1Budget ? null : "wrap" };
  }
  return { r1: scope.shrinkable ? "cut-scope" : "cut-note", r1Trim: "wrap" };
}

/**
 * Computes the strict give-way layout for `.note-ask-under` (#4392, #4442):
 * - One row while the five floors fit (program to mark, Note to 8-letter floor, scope middle to
 *   6-letter+ending floor, model to first-word/6-letter floor, Note to icon).
 * - No scope chip stays on one row (dropping model to its arrow alone only when 2 programs and
 *   the longest mode still overflow).
 * - With a scope chip (or "Working in" when its minimum overflows), splits into two rows:
 *   Row 1 (Note/selection + scope) and Row 2 (program + model + mode), each running the same
 *   give-way order from full names, with one last step each: dropping the left-out noun in Row 1
 *   and collapsing the model to its arrow alone in Row 2.
 */
export function computeNoteAskUnderFit(row: HTMLElement): NoteAskUnderFitResult {
  const cs = computedStyleOf(row);
  const rowRectW = row.getBoundingClientRect().width;
  const rowW = rowRectW > 0 ? rowRectW : row.clientWidth;
  const avail = Math.floor(
    rowW -
      (Number.parseFloat(cs?.paddingLeft ?? "") || 0) -
      (Number.parseFloat(cs?.paddingRight ?? "") || 0),
  );
  const empty: NoteAskUnderFitResult = {
    rows: 1,
    fit: null,
    trim: null,
    r1: null,
    r1Trim: null,
    r2: null,
    noteMinPx: null,
    scopeMinPx: null,
    modelMinPx: null,
    modelMaxPx: null,
  };
  const aboutEl = row.querySelector<HTMLElement>(".note-ask-input-about");
  const workingEl =
    aboutEl?.querySelector<HTMLElement>('[data-testid="note-ask-working-note"]') ?? null;
  const isWorking = Boolean(
    workingEl || aboutEl?.classList.contains("note-ask-input-about--working"),
  );
  if (avail <= 0) return isWorking ? empty : { ...empty, fit: "full" };

  const agentEl = row.querySelector<HTMLElement>(".note-ask-agent");
  const modelEl = row.querySelector<HTMLElement>(
    '[data-testid="note-ask-model"], [data-testid="note-ask-model-only"]',
  );
  const modeEl = row.querySelector<HTMLElement>('[data-testid="note-ask-mode-choice"]');
  const outerGap = Number.parseFloat(cs?.columnGap ?? "") || Number.parseFloat(cs?.gap ?? "") || 4;
  const agent = measureAgent(agentEl);
  const model = measureModel(modelEl);
  const wMode = measureMode(modeEl);
  const visibleR2 = [agentEl, modelEl, modeEl].filter((el) => !isHidden(el)).length;
  const r2Budget = avail - Math.max(0, visibleR2 - 1) * outerGap - wMode;
  const row2 = () => {
    const r2 = fitRow2(agent, model, r2Budget);
    return { r2, modelMaxPx: r2 === "cut-model" ? Math.max(0, r2Budget - agent.mark) : null };
  };

  if (isWorking) {
    const working = measureWorking(workingEl);
    const visibleOuter = [aboutEl, agentEl, modelEl, modeEl].filter((el) => !isHidden(el)).length;
    const oneRowBudget = avail - Math.max(0, visibleOuter - 1) * outerGap - wMode;
    const modelMin = model.canCollapseToArrow ? model.arrow : model.min;
    if (working.min + agent.mark + modelMin <= oneRowBudget) return empty;
    const modelMinPx = model.full > 0 ? model.min : null;
    return { ...empty, rows: 2, r1: "full", modelMinPx, ...row2() };
  }

  const noteEl =
    aboutEl?.querySelector<HTMLElement>(
      '[data-testid="note-ask-note-chip"], [data-testid="note-ask-quote"]',
    ) ?? null;
  const scopeEl =
    aboutEl?.querySelector<HTMLElement>('[data-testid="note-ask-scope-chip"]') ?? null;
  const aboutStyle = aboutEl ? computedStyleOf(aboutEl) : null;
  const innerGap = aboutStyle
    ? Number.parseFloat(aboutStyle.columnGap) || Number.parseFloat(aboutStyle.gap) || 6
    : 6;

  const hasScope = !isHidden(scopeEl);
  const hasNote = !isHidden(noteEl);
  const visibleOuter = [aboutEl, agentEl, modelEl, modeEl].filter((el) => !isHidden(el)).length;
  const gaps = Math.max(0, visibleOuter - 1) * outerGap + (hasNote && hasScope ? innerGap : 0);

  const curFit = row.dataset.fit;
  const curR1 = row.dataset.fitR1;
  const inIconMode =
    curFit === "note-icon" ||
    curFit === "model-arrow" ||
    curR1 === "note-icon" ||
    curR1 === "scope-short";
  const note = measureNote(noteEl, inIconMode);
  const scope = measureScope(scopeEl, curR1 === "scope-short");

  const budget = avail - gaps - wMode;
  const mins = {
    noteMinPx: note.full > 0 ? note.min : null,
    scopeMinPx: scope.full > 0 ? scope.min : null,
    modelMinPx: model.full > 0 ? model.min : null,
    modelMaxPx: null,
  };
  const oneRow = (fit: NoteAskUnderFit, trim: NoteAskUnderTrim = null): NoteAskUnderFitResult => ({
    rows: 1,
    fit,
    trim,
    r1: null,
    r1Trim: null,
    r2: null,
    ...mins,
  });

  if (note.full + scope.full + agent.full + model.full <= budget) return oneRow("full");
  if (note.full + scope.full + agent.mark + model.full <= budget) return oneRow("agent-mark");
  if (note.shrinkable && note.min + scope.full + agent.mark + model.full <= budget) {
    return oneRow("cut-note");
  }
  if (scope.shrinkable && note.min + scope.min + agent.mark + model.full <= budget) {
    return oneRow("cut-scope");
  }
  if (model.shrinkable && note.min + scope.min + agent.mark + model.min <= budget) {
    return oneRow("cut-model");
  }
  if (note.canCollapseToIcon) {
    if (note.iconOnly + scope.full + agent.mark + model.full <= budget) {
      return oneRow("note-icon", null);
    }
    if (scope.shrinkable && note.iconOnly + scope.min + agent.mark + model.full <= budget) {
      return oneRow("note-icon", "scope");
    }
    if (note.iconOnly + scope.min + agent.mark + model.min <= budget) {
      return oneRow("note-icon", "model");
    }
  }

  if (!hasScope) {
    const modelMin = model.canCollapseToArrow ? model.arrow : model.min;
    if (!note.canCollapseToIcon && note.min + agent.mark + modelMin > budget) {
      const r1: NoteAskUnderRow1Fit = note.full <= avail ? "full" : "cut-note";
      return { ...empty, rows: 2, r1, ...mins, ...row2() };
    }
    if (model.canCollapseToArrow) return oneRow("model-arrow");
    return note.canCollapseToIcon ? oneRow("note-icon", "model") : oneRow("cut-model");
  }

  const r1Budget = avail - (hasNote ? innerGap : 0);
  const { r1, r1Trim } = fitRow1(note, scope, r1Budget);
  return { rows: 2, fit: null, trim: null, r1, r1Trim, ...mins, ...row2() };
}

function syncDataAttr(row: HTMLElement, key: keyof DOMStringMap, value: string | null): void {
  if (value === null) {
    if (key in row.dataset) delete row.dataset[key];
  } else if (row.dataset[key] !== value) {
    row.dataset[key] = value;
  }
}

function syncCssPx(row: HTMLElement, name: string, value: number | null): void {
  const next = value !== null ? `${value}px` : "";
  if (row.style.getPropertyValue(name) !== next) {
    if (next) row.style.setProperty(name, next);
    else row.style.removeProperty(name);
  }
}

const OWN_ATTRS = new Set([
  "data-rows",
  "data-fit",
  "data-fit-trim",
  "data-fit-r1",
  "data-fit-r1-trim",
  "data-fit-r2",
  "style",
]);

/** Keeps `.note-ask-under`'s fit attributes synchronized with its width, language, theme, font, and child labels. */
export function useNoteAskUnderFit(rowRef: RefObject<HTMLDivElement | null>): void {
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    let active = true;
    const apply = () => {
      if (!active) return;
      const res = computeNoteAskUnderFit(row);
      syncDataAttr(row, "rows", res.rows === 2 ? "2" : null);
      syncDataAttr(row, "fit", res.fit);
      syncDataAttr(row, "fitTrim", res.trim);
      syncDataAttr(row, "fitR1", res.r1);
      syncDataAttr(row, "fitR1Trim", res.r1Trim);
      syncDataAttr(row, "fitR2", res.r2);
      syncCssPx(row, "--note-ask-note-min", res.noteMinPx);
      syncCssPx(row, "--note-ask-scope-min", res.scopeMinPx);
      syncCssPx(row, "--note-ask-model-min", res.modelMinPx);
      syncCssPx(row, "--note-ask-model-max", res.modelMaxPx);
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
                  r.attributeName !== null &&
                  OWN_ATTRS.has(r.attributeName),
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
      attributeFilter: [
        "data-mode",
        "data-scope-kind",
        "data-scope-fixed",
        "data-walled",
        "data-agent-id",
      ],
    });
    const docEl = row.ownerDocument?.documentElement ?? null;
    const rootMo =
      docEl && typeof MutationObserver === "function" ? new MutationObserver(apply) : null;
    rootMo?.observe(docEl, {
      attributes: true,
      attributeFilter: ["data-theme", "lang", "style", "class"],
    });
    const fonts = row.ownerDocument?.fonts;
    const onFonts = () => {
      bumpNoteAskUnderMeasureGeneration();
      apply();
    };
    fonts?.ready?.then(onFonts).catch(() => undefined);
    fonts?.addEventListener?.("loadingdone", onFonts);
    return () => {
      active = false;
      ro?.disconnect();
      mo?.disconnect();
      rootMo?.disconnect();
      fonts?.removeEventListener?.("loadingdone", onFonts);
    };
  }, [rowRef]);
}

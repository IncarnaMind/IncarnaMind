import { type RefObject, useLayoutEffect } from "react";
import {
  computedStyleOf,
  isHidden,
  measureAgent,
  measureModel,
  measureNote,
  measureScope,
} from "./noteAskUnderFloor";

export type NoteAskUnderFit =
  | "full"
  | "agent-mark"
  | "cut-note"
  | "cut-scope"
  | "cut-model"
  | "note-icon"
  | "scope-start";

export type NoteAskUnderTrim = "scope" | "model" | null;

/**
 * Computes the strict give-way step for `.note-ask-under` (#4392, #4442):
 * 1) AI program to mark alone, 2) Note name to its 8-letter floor, 3) Folder/Document name in its
 * middle to its 6-letter+ending floor (<=12 letters and fixed words stay whole), 4) model name to
 * its first-word/6-letter floor, 5) Note chip to its icon alone, 6) scope name drops its kept
 * ending to its 6-letter start floor alone. Working-in keeps main's exception.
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
  const cs = computedStyleOf(row);
  const avail =
    row.clientWidth -
    (Number.parseFloat(cs?.paddingLeft ?? "") || 0) -
    (Number.parseFloat(cs?.paddingRight ?? "") || 0);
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

  const outerGap = Number.parseFloat(cs?.columnGap ?? "") || Number.parseFloat(cs?.gap ?? "") || 4;
  const aboutStyle = aboutEl ? computedStyleOf(aboutEl) : null;
  const innerGap = aboutStyle
    ? Number.parseFloat(aboutStyle.columnGap) || Number.parseFloat(aboutStyle.gap) || 6
    : 6;

  const visibleOuter = [aboutEl, agentEl, modelEl, modeEl].filter((el) => !isHidden(el)).length;
  const hasBothAbout = !isHidden(noteEl) && !isHidden(scopeEl);
  const gaps = Math.max(0, visibleOuter - 1) * outerGap + (hasBothAbout ? innerGap : 0);

  const curFit = row.dataset.fit;
  const note = measureNote(noteEl, curFit === "note-icon" || curFit === "scope-start");
  const scope = measureScope(scopeEl, curFit === "scope-start");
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
    if (note.iconOnly + scope.min + agent.mark + model.min <= budget) {
      return { fit: "note-icon", trim: "model", ...mins };
    }
    if (scope.shrinkable && scope.hasTail) {
      const noTailMins = { ...mins, scopeMinPx: scope.minNoTail };
      if (note.iconOnly + scope.minNoTail + agent.mark + model.full <= budget) {
        return { fit: "scope-start", trim: "scope", ...noTailMins };
      }
      return { fit: "scope-start", trim: "model", ...noTailMins };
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

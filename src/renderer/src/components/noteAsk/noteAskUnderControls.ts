import {
  cacheKeyOf,
  computedStyleOf,
  isHidden,
  measureTextPx,
  modelFloorPrefix,
  NOTE_FLOOR_LETTERS,
  outerMarginPad,
  prefixWithLetters,
  resolveChipChrome,
  unclippedTextWidth,
  withCached,
} from "./noteAskUnderText";

const WORKING_KEEP_LETTERS = 3;

export type NoteAskUnderRow2Fit = "full" | "agent-mark" | "cut-model" | "model-arrow";

export function fitRow2(
  agent: ReturnType<typeof measureAgent>,
  model: ReturnType<typeof measureModel>,
  r2Budget: number,
): { r2: NoteAskUnderRow2Fit; agentTight: boolean } {
  if (agent.full + model.full <= r2Budget) return { r2: "full", agentTight: false };
  if (agent.fullPlain < agent.full && agent.fullPlain + model.full <= r2Budget) {
    return { r2: "full", agentTight: true };
  }
  if (agent.mark + model.full <= r2Budget) return { r2: "agent-mark", agentTight: false };
  if (model.shrinkable && agent.mark + model.min <= r2Budget) {
    return { r2: "cut-model", agentTight: false };
  }
  if (model.canCollapseToArrow && agent.mark + model.min > r2Budget) {
    return { r2: "model-arrow", agentTight: false };
  }
  return { r2: model.shrinkable ? "cut-model" : "agent-mark", agentTight: false };
}

export function syncDataAttr(row: HTMLElement, key: keyof DOMStringMap, value: string | null) {
  if (value === null) {
    if (key in row.dataset) delete row.dataset[key];
  } else if (row.dataset[key] !== value) {
    row.dataset[key] = value;
  }
}

export function syncCssPx(row: HTMLElement, name: string, value: number | null) {
  const next = value !== null ? `${value}px` : "";
  if (row.style.getPropertyValue(name) !== next) {
    if (next) row.style.setProperty(name, next);
    else row.style.removeProperty(name);
  }
}

/** Its style still gives its width where the row leaves it out (`display: none`). */
function chevronWidth(chevron: SVGElement | null): number {
  const drawn = chevron?.getBoundingClientRect().width;
  const styled = chevron && Number.parseFloat(computedStyleOf(chevron)?.width ?? "");
  return Math.ceil(drawn || styled || 12);
}

export function measureAgent(agentEl: HTMLElement | null) {
  if (!agentEl || isHidden(agentEl)) return { full: 0, fullPlain: 0, mark: 0 };
  return withCached(agentEl, cacheKeyOf(agentEl, `agent:${agentEl.dataset.agentId ?? ""}`), () => {
    const pad = outerMarginPad(agentEl);
    const markW =
      agentEl.querySelector<HTMLElement>(".note-ask-agent-mark")?.getBoundingClientRect().width ||
      14;
    const nameEl = agentEl.querySelector<HTMLElement>(".note-ask-model-name");
    const nameFull = nameEl && !isHidden(nameEl) ? unclippedTextWidth(nameEl) : 0;
    const isButton = agentEl.tagName === "BUTTON";
    const chevEl = agentEl.querySelector<SVGElement>(".note-ask-agent-chevron");
    const chevW = chevronWidth(chevEl);
    const full = Math.ceil(pad + markW + 2 + nameFull + 2 + chevW);
    const fullPlain = isButton ? full : Math.ceil(pad + markW + 2 + nameFull);
    const mark = Math.ceil(pad + markW + (isButton ? 2 + chevW : 0));
    return { value: { full, fullPlain, mark }, cacheable: nameFull > 0 };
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
    const chevEl = isButton ? modelEl.querySelector<SVGElement>("svg") : null;
    const chevW = isButton ? chevronWidth(chevEl) : 0;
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
    const { chromeFloat, reliable } = resolveChipChrome(
      workingEl,
      new Set<Element | null>([nameEl]),
      `working:${workingEl.tagName}`,
      curFloat,
      nameRectW,
      0,
      nameFull > 0 && nameRectW < 1,
      Math.max(0, curFloat),
    );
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
    return { value: { min: Math.ceil(chromeFloat + floorW) }, cacheable: reliable && nameFull > 0 };
  });
}

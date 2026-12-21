/**
 * Top-layer closed ShadowRoot where leaving motion copies fade (`./motion.ts`).
 *
 * Pre-warms and caches per-stylesheet `CSSStyleSheet` copies one sheet per idle
 * callback so no single idle task holds every stylesheet parse (Chromium parses
 * synchronously inside `replace()` and `replaceSync()`, with only `@import`
 * async) and the first user click that unmounts a fading element does zero
 * stylesheet parsing inside `requestAnimationFrame` (#1741, #4824).
 *
 * Each window keeps the copied stylesheets from the first mount that can leave.
 */

interface CachedSheet {
  copy: CSSStyleSheet;
  ruleCount: number;
}

interface LayerState {
  host: HTMLElement;
  root: ShadowRoot;
  adopted: readonly CSSStyleSheet[];
}

const OVERRIDE_CSS = "* { pointer-events: none !important; user-select: none !important; }";

let layer: LayerState | null = null;
let overrideSheet: CSSStyleSheet | null = null;
let copiedSheets = new WeakMap<CSSStyleSheet, CachedSheet>();
let warming: Promise<void> | null = null;
let warmScheduled = false;
let resetGeneration = 0;

function ensureLayerHost(): LayerState {
  if (layer?.host.isConnected) return layer;
  const host = document.createElement("div");
  host.setAttribute("popover", "manual");
  host.setAttribute("aria-hidden", "true");
  host.inert = true;
  Object.assign(host.style, {
    position: "fixed",
    inset: "0 auto auto 0",
    width: "0",
    height: "0",
    margin: "0",
    padding: "0",
    border: "0",
    background: "transparent",
    overflow: "visible",
    pointerEvents: "none",
  });
  document.body.append(host);
  layer = { host, root: host.attachShadow({ mode: "closed" }), adopted: [] };
  return layer;
}

function getOverrideSheet(): CSSStyleSheet {
  if (!overrideSheet) {
    overrideSheet = new CSSStyleSheet();
    overrideSheet.replaceSync(OVERRIDE_CSS);
  }
  return overrideSheet;
}

function readSheetRules(sheet: CSSStyleSheet): { css: string; ruleCount: number } | null {
  try {
    const rules = sheet.cssRules;
    const parts: string[] = new Array(rules.length);
    for (let i = 0; i < rules.length; i++) {
      parts[i] = rules[i]?.cssText ?? "";
    }
    return { css: parts.join("\n"), ruleCount: rules.length };
  } catch {
    // A stylesheet from another origin can't be read; the app has none of its own there.
    return null;
  }
}

function sheetRuleCount(sheet: CSSStyleSheet): number | null {
  try {
    return sheet.cssRules.length;
  } catch {
    return null;
  }
}

function cachedCopyFor(source: CSSStyleSheet): CSSStyleSheet | null {
  const cached = copiedSheets.get(source);
  if (!cached) return null;
  const count = sheetRuleCount(source);
  return count !== null && cached.ruleCount === count ? cached.copy : null;
}

function sameSheets(a: readonly CSSStyleSheet[], b: readonly CSSStyleSheet[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function adoptIfChanged(state: LayerState, next: readonly CSSStyleSheet[]): void {
  if (sameSheets(state.adopted, next)) return;
  state.root.adoptedStyleSheets = [...next];
  state.adopted = next;
}

function copySheetSync(source: CSSStyleSheet): CSSStyleSheet | null {
  const existing = cachedCopyFor(source);
  if (existing) return existing;
  const read = readSheetRules(source);
  if (!read) return null;
  const copy = new CSSStyleSheet();
  copy.replaceSync(read.css);
  copiedSheets.set(source, { copy, ruleCount: read.ruleCount });
  return copy;
}

async function copySheetAsync(source: CSSStyleSheet, gen: number): Promise<CSSStyleSheet | null> {
  const existing = cachedCopyFor(source);
  if (existing) return existing;
  const read = readSheetRules(source);
  if (!read) return null;
  const copy = new CSSStyleSheet();
  if (typeof copy.replace === "function") {
    await copy.replace(read.css);
  } else {
    copy.replaceSync(read.css);
  }
  if (gen !== resetGeneration) return null;
  // If a synchronous leave already cached this sheet while we waited, keep that copy so
  // `adoptIfChanged` stays a no-op and fading elements do not churn styles (#4824).
  const interleaved = cachedCopyFor(source);
  if (interleaved) return interleaved;
  copiedSheets.set(source, { copy, ruleCount: read.ruleCount });
  return copy;
}

function firstUncachedSheet(): CSSStyleSheet | null {
  for (const source of Array.from(document.styleSheets)) {
    const count = sheetRuleCount(source);
    if (count === null) continue;
    const cached = copiedSheets.get(source);
    if (!cached || cached.ruleCount !== count) return source;
  }
  return null;
}

function adoptCurrentSheets(state: LayerState): void {
  const copies: CSSStyleSheet[] = [];
  for (const source of Array.from(document.styleSheets)) {
    const copy = copySheetSync(source);
    if (copy) copies.push(copy);
  }
  copies.push(getOverrideSheet());
  adoptIfChanged(state, copies);
}

function waitForIdleTurn(timeout = 100): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => resolve(), { timeout });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function needsWarming(): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  if (typeof CSSStyleSheet === "undefined") return false;
  if (!layer?.host.isConnected) return true;
  if (firstUncachedSheet() !== null) return true;
  const current: CSSStyleSheet[] = [];
  for (const source of Array.from(document.styleSheets)) {
    const copy = cachedCopyFor(source);
    if (copy) current.push(copy);
  }
  current.push(getOverrideSheet());
  return !sameSheets(layer.adopted, current);
}

/**
 * Pre-warms the leaving layer's ShadowRoot, parsing one uncached stylesheet per
 * idle callback and re-reading `document.styleSheets` before adopting so a sheet
 * added or rewritten during warm-up is never dropped (#4824).
 */
export async function warmLeavingLayer(): Promise<void> {
  if (!needsWarming()) return;
  if (warming) return warming;
  const gen = resetGeneration;
  const work = (async () => {
    const state = ensureLayerHost();
    for (;;) {
      if (gen !== resetGeneration || !state.host.isConnected) return;
      const next = firstUncachedSheet();
      if (next !== null) {
        await copySheetAsync(next, gen);
        if (gen !== resetGeneration || !state.host.isConnected) return;
        if (firstUncachedSheet() !== null) {
          await waitForIdleTurn();
        }
        continue;
      }
      adoptCurrentSheets(state);
      return;
    }
  })();
  warming = work;
  try {
    await work;
  } catch {
    // Environments without Shadow DOM / constructable stylesheets fall back when used.
  } finally {
    if (warming === work) warming = null;
  }
}

/** Schedules `warmLeavingLayer` during idle time when any stylesheet is uncached. */
export function scheduleWarmLeavingLayer(): void {
  if (warmScheduled || warming || !needsWarming()) return;
  warmScheduled = true;
  const run = () => {
    warmScheduled = false;
    void warmLeavingLayer();
  };
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(run, { timeout: 500 });
  } else {
    setTimeout(run, 0);
  }
}

/**
 * Returns the closed ShadowRoot for leaving copies, raised to the top layer.
 * Uses pre-warmed cached stylesheets when available, falling back synchronously
 * only for any uncached sheet.
 */
export function leavingLayer(): ShadowRoot {
  const state = ensureLayerHost();
  adoptCurrentSheets(state);
  if (state.host.matches(":popover-open")) state.host.hidePopover();
  state.host.showPopover();
  return state.root;
}

export function hideLeavingLayerIfEmpty(): void {
  if (layer && !layer.root.childElementCount && layer.host.matches(":popover-open")) {
    layer.host.hidePopover();
  }
}

export function leavingLayerChildren(): Element[] {
  return layer ? Array.from(layer.root.children) : [];
}

export function resetLeavingLayerForTests(): void {
  resetGeneration += 1;
  layer?.host.remove();
  layer = null;
  overrideSheet = null;
  copiedSheets = new WeakMap();
  warming = null;
  warmScheduled = false;
}

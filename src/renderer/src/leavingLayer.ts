/**
 * Top-layer closed ShadowRoot where leaving motion copies fade (`./motion.ts`).
 *
 * Pre-warms and caches per-stylesheet `CSSStyleSheet` copies asynchronously
 * (`CSSStyleSheet.prototype.replace`) during idle so the first user click that
 * unmounts a fading element never serializes and `replaceSync`-parses the
 * entire app stylesheet inside `requestAnimationFrame` (#1741).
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

async function copySheetAsync(source: CSSStyleSheet): Promise<CSSStyleSheet | null> {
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
  copiedSheets.set(source, { copy, ruleCount: read.ruleCount });
  return copy;
}

function needsWarming(): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  if (typeof CSSStyleSheet === "undefined") return false;
  if (!layer?.host.isConnected) return true;
  const sources = Array.from(document.styleSheets);
  let readable = 0;
  for (const source of sources) {
    const count = sheetRuleCount(source);
    if (count === null) continue;
    readable++;
    const cached = copiedSheets.get(source);
    if (!cached || cached.ruleCount !== count) return true;
  }
  return layer.adopted.length !== readable + 1;
}

/**
 * Pre-warms the leaving layer's ShadowRoot and asynchronously parses any uncached
 * `document.styleSheets` into per-sheet cached `CSSStyleSheet` copies.
 */
export async function warmLeavingLayer(): Promise<void> {
  if (!needsWarming()) return;
  if (warming) return warming;
  const work = (async () => {
    const state = ensureLayerHost();
    const sources = Array.from(document.styleSheets);
    const copies: CSSStyleSheet[] = [];
    for (const source of sources) {
      const copy = await copySheetAsync(source);
      if (copy) copies.push(copy);
    }
    copies.push(getOverrideSheet());
    adoptIfChanged(state, copies);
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
  if (warmScheduled || !needsWarming()) return;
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
  const sources = Array.from(document.styleSheets);
  const copies: CSSStyleSheet[] = [];
  for (const source of sources) {
    const copy = copySheetSync(source);
    if (copy) copies.push(copy);
  }
  copies.push(getOverrideSheet());
  adoptIfChanged(state, copies);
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
  layer?.host.remove();
  layer = null;
  overrideSheet = null;
  copiedSheets = new WeakMap();
  warming = null;
  warmScheduled = false;
}

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ElectronApplication, expect, type Page } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { motionSettled, setLanguage, setWindowSize } from "../app";
import { classifyFocusIndicator, type FocusStyleSample } from "./focusCheck";
import { type ContrastIssue, contrastScan } from "./harness";

export const STRAIN_OUT = join(process.cwd(), "test-results", "ui-strain");
export const STRAIN_STILLS = join(STRAIN_OUT, "stills");

export interface ViewportSpec {
  id: string;
  width: number;
  height: number;
  zoom: number;
}

export const VP_DESKTOP: ViewportSpec = { id: "1366x768", width: 1366, height: 768, zoom: 1 };
export const VP_MEDIUM: ViewportSpec = { id: "1024x700", width: 1024, height: 700, zoom: 1 };
export const VP_SMALLEST: ViewportSpec = { id: "640x460", width: 640, height: 460, zoom: 1 };
export const VP_ZOOM150: ViewportSpec = {
  id: "1366x768-z150",
  width: 1366,
  height: 768,
  zoom: 1.5,
};

export const VIEWPORTS: readonly ViewportSpec[] = [
  VP_DESKTOP,
  VP_MEDIUM,
  VP_SMALLEST,
  VP_ZOOM150,
] as const;

export interface VariantSpec {
  id: string;
  lang: "en" | "zh-CN";
  theme: "light" | "dark";
}

export const VAR_EN_LIGHT: VariantSpec = { id: "en-light", lang: "en", theme: "light" };
export const VAR_EN_DARK: VariantSpec = { id: "en-dark", lang: "en", theme: "dark" };
export const VAR_ZH_LIGHT: VariantSpec = { id: "zh-light", lang: "zh-CN", theme: "light" };
export const VAR_ZH_DARK: VariantSpec = { id: "zh-dark", lang: "zh-CN", theme: "dark" };

export const VARIANTS: readonly VariantSpec[] = [
  VAR_EN_LIGHT,
  VAR_EN_DARK,
  VAR_ZH_LIGHT,
  VAR_ZH_DARK,
] as const;

export interface LayoutIssue {
  kind:
    | "window-scroll-x"
    | "dialog-outside"
    | "control-outside"
    | "control-clipped"
    | "control-overlap"
    | "control-covered"
    | "text-clipped-x"
    | "text-clipped-y";
  where: string;
  detail: string;
  text: string;
  box?: { x: number; y: number; w: number; h: number };
}

export interface LayoutProbeResult {
  innerWidth: number;
  innerHeight: number;
  scrollWidth: number;
  layer: string;
  issues: LayoutIssue[];
}

export interface ScreenRecord {
  screen: string;
  viewport: string;
  lang: "en" | "zh-CN";
  theme: "light" | "dark";
  still: string | null;
  layout: LayoutProbeResult;
  contrastIssues: ContrastIssue[];
  contrastChecked: number;
}

export interface KeyboardStop {
  step: number;
  what: string;
  visibleFocus: boolean;
  indicator: string;
  onBody: boolean;
  offscreen: boolean;
  box: { x: number; y: number; w: number; h: number } | null;
}

export interface KeyboardRecord {
  screen: string;
  viewport: string;
  lang: "en" | "zh-CN";
  theme: "light" | "dark";
  still: string | null;
  stops: number;
  invisibleStops: KeyboardStop[];
  offscreenStops: KeyboardStop[];
  bodyStops: number;
  reachableCount: number;
  visibleInteractiveCount: number;
}

export interface EscapeRecord {
  layer: string;
  viewport: string;
  lang: "en" | "zh-CN";
  theme: "light" | "dark";
  closed: boolean;
  focusLostToBody: boolean;
  returnedToOpener: boolean;
  activeAfter: string;
  opener: string;
  still: string | null;
}

export interface SuiteReport {
  suite: string;
  screens: ScreenRecord[];
  keyboard: KeyboardRecord[];
  escape: EscapeRecord[];
  errors: { step: string; error: string }[];
}

export function saveReport(report: SuiteReport): void {
  mkdirSync(STRAIN_OUT, { recursive: true });
  writeFileSync(join(STRAIN_OUT, `${report.suite}.json`), JSON.stringify(report, null, 2));
}

export async function setZoomFactor(
  app: ElectronApplication,
  page: Page,
  factor: number,
  urlMatch?: string,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, { z, match }) => {
      for (const win of BrowserWindow.getAllWindows()) {
        const url = win.webContents.getURL();
        const isPanel = url.includes("meetingPanel.html");
        if (match ? url.includes(match) : !isPanel) {
          win.webContents.setZoomFactor(z);
        }
      }
    },
    { z: factor, match: urlMatch ?? "" },
  );
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
}

export async function applyViewport(
  app: ElectronApplication,
  window: Page,
  vp: ViewportSpec,
): Promise<void> {
  await setZoomFactor(app, window, 1);
  await setWindowSize(app, window, vp.width, vp.height);
  if (vp.zoom !== 1) {
    await setZoomFactor(app, window, vp.zoom);
    const expectedW = Math.round(vp.width / vp.zoom);
    await expect
      .poll(() => window.evaluate(() => globalThis.innerWidth), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(expectedW - 8);
    await expect
      .poll(() => window.evaluate(() => globalThis.innerWidth), { timeout: 10_000 })
      .toBeLessThanOrEqual(expectedW + 8);
  }
  await motionSettled(window);
}

export async function applyVariant(window: Page, variant: VariantSpec): Promise<void> {
  await setLanguage(window, variant.lang);
  await window.evaluate(async (appearance) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance } });
  }, variant.theme);
  await expect(window.locator("html")).toHaveAttribute("data-theme", variant.theme);
  await window.evaluate(() => {
    for (const animation of document.getAnimations()) {
      try {
        animation.finish();
      } catch {
        // Infinite animations (e.g. recording dot, spinners) cannot finish.
      }
    }
  });
  await motionSettled(window);
}

export async function saveStill(
  page: Page,
  name: string,
  app?: ElectronApplication,
  zoom = 1,
): Promise<string> {
  const safe = name.replace(/[^A-Za-z0-9_.-]+/g, "_");
  const rel = `stills/${safe}.png`;
  const full = join(STRAIN_OUT, rel);
  mkdirSync(dirname(full), { recursive: true });
  if (app && zoom !== 1) {
    // At non-1.0 zoom, Playwright's page.screenshot crops to CSS viewport; capturePage captures the real window.
    const bw = await app.browserWindow(page).catch(() => null);
    if (bw) {
      const b64 = await bw
        .evaluate(async (win) => (await win.webContents.capturePage()).toPNG().toString("base64"))
        .catch(() => null);
      if (b64) {
        writeFileSync(full, Buffer.from(b64, "base64"));
        return rel;
      }
    }
  }
  await page.screenshot({ path: full });
  return rel;
}

export function layoutProbe(page: Page): Promise<LayoutProbeResult> {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docScrollW = Math.max(
      document.documentElement.scrollWidth,
      document.body ? document.body.scrollWidth : 0,
    );
    const issues: LayoutIssue[] = [];

    const describe = (el: Element): string => {
      const parts: string[] = [];
      for (let cur: Element | null = el; cur && parts.length < 3; cur = cur.parentElement) {
        const tid = cur.getAttribute("data-testid");
        const role = cur.getAttribute("role");
        parts.push(
          tid
            ? `[${tid}]`
            : role
              ? `${cur.tagName.toLowerCase()}[role=${role}]`
              : cur.tagName.toLowerCase(),
        );
      }
      return parts.reverse().join(" > ");
    };

    const roundBox = (r: DOMRect) => ({
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.round(r.width),
      h: Math.round(r.height),
    });

    if (docScrollW > vw + 1) {
      issues.push({
        kind: "window-scroll-x",
        where: "documentElement",
        detail: `scrollWidth ${docScrollW} > innerWidth ${vw}`,
        text: "",
      });
    }

    const isVisible = (el: Element): boolean => {
      const s = getComputedStyle(el);
      if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) < 0.05) {
        return false;
      }
      const r = el.getBoundingClientRect();
      return r.width >= 1 && r.height >= 1;
    };

    // Determine topmost open dialog/popover/menu layer, if any.
    const candidates = [
      ...document.querySelectorAll(
        'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [data-testid="palette"]',
      ),
    ].filter((el) => isVisible(el) && !el.closest("[aria-hidden='true']"));

    const activeRoot: Element =
      candidates.length > 0 ? (candidates[candidates.length - 1] as Element) : document.body;
    const layer = activeRoot === document.body ? "page" : describe(activeRoot);

    if (activeRoot !== document.body) {
      const r = activeRoot.getBoundingClientRect();
      if (r.left < -2 || r.right > vw + 2 || r.top < -2 || r.bottom > vh + 2) {
        issues.push({
          kind: "dialog-outside",
          where: layer,
          detail: `box (${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)}) vs ${vw}x${vh}`,
          text: (activeRoot.textContent ?? "").trim().slice(0, 40),
          box: roundBox(r),
        });
      }
    }

    // Clip rect from scrollable/overflow ancestors.
    interface ClipInfo {
      rect: { left: number; top: number; right: number; bottom: number };
      scrollClippedX: boolean;
      scrollClippedY: boolean;
      hiddenClippedBy: Element | null;
    }

    const clipInfoOf = (el: Element): ClipInfo => {
      let left = 0;
      let top = 0;
      let right = vw;
      let bottom = vh;
      let scrollClippedX = false;
      let scrollClippedY = false;
      let hiddenClippedBy: Element | null = null;
      const elRect = el.getBoundingClientRect();
      for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const s = getComputedStyle(p);
        const ox = s.overflowX;
        const oy = s.overflowY;
        const clipsX = ox === "hidden" || ox === "clip" || ox === "auto" || ox === "scroll";
        const clipsY = oy === "hidden" || oy === "clip" || oy === "auto" || oy === "scroll";
        if (!clipsX && !clipsY) continue;
        const pr = p.getBoundingClientRect();
        if (clipsX) {
          if ((ox === "auto" || ox === "scroll") && p.scrollWidth > p.clientWidth + 1) {
            if (elRect.right > pr.right + 2 || elRect.left < pr.left - 2) scrollClippedX = true;
          } else if (ox === "hidden" || ox === "clip") {
            if (elRect.right > pr.right + 3 || elRect.left < pr.left - 3) {
              hiddenClippedBy = hiddenClippedBy ?? p;
            }
          }
          left = Math.max(left, pr.left);
          right = Math.min(right, pr.right);
        }
        if (clipsY) {
          if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight + 1) {
            if (elRect.bottom > pr.bottom + 2 || elRect.top < pr.top - 2) scrollClippedY = true;
          } else if (oy === "hidden" || oy === "clip") {
            if (elRect.bottom > pr.bottom + 3 || elRect.top < pr.top - 3) {
              hiddenClippedBy = hiddenClippedBy ?? p;
            }
          }
          top = Math.max(top, pr.top);
          bottom = Math.min(bottom, pr.bottom);
        }
      }
      return {
        rect: { left, top, right, bottom },
        scrollClippedX,
        scrollClippedY,
        hiddenClippedBy,
      };
    };

    const INTERACTIVE =
      'button, a[href], input:not([type="hidden"]), textarea, select, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="option"], [role="checkbox"], [role="switch"], [role="combobox"], [role="treeitem"]';

    const visibleControls: {
      el: HTMLElement;
      rect: DOMRect;
      vis: { left: number; top: number; right: number; bottom: number };
      where: string;
      label: string;
    }[] = [];

    for (const el of activeRoot.querySelectorAll<HTMLElement>(INTERACTIVE)) {
      if (!isVisible(el)) continue;
      if (el.closest("[aria-hidden='true'], [inert], .sr-only, [data-testid='viewer']")) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const clip = clipInfoOf(el);
      const label = (
        el.getAttribute("aria-label") ||
        el.getAttribute("title") ||
        el.textContent ||
        ""
      )
        .trim()
        .slice(0, 45);
      const where = describe(el);

      const visLeft = Math.max(r.left, clip.rect.left);
      const visTop = Math.max(r.top, clip.rect.top);
      const visRight = Math.min(r.right, clip.rect.right);
      const visBottom = Math.min(r.bottom, clip.rect.bottom);
      const visW = visRight - visLeft;
      const visH = visBottom - visTop;

      // Completely scrolled out of a scroll container: skip.
      if ((clip.scrollClippedX || clip.scrollClippedY) && (visW < 4 || visH < 4)) continue;

      // Outside viewport edges (not scrolled inside a scroll container in that axis).
      const outX = !clip.scrollClippedX && (r.left < -2 || r.right > vw + 2);
      const outY = !clip.scrollClippedY && (r.top < -2 || r.bottom > vh + 2);
      if (outX || outY) {
        issues.push({
          kind: "control-outside",
          where,
          detail: `box (${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)}) vs ${vw}x${vh}`,
          text: label,
          box: roundBox(r),
        });
      } else if (
        clip.hiddenClippedBy &&
        !clip.scrollClippedX &&
        !clip.scrollClippedY &&
        (visW < r.width * 0.75 || visH < r.height * 0.75)
      ) {
        // Ignore intentionally hidden hover-only actions inside rows/tabs.
        const style = getComputedStyle(el);
        if (Number(style.opacity) > 0.2) {
          issues.push({
            kind: "control-clipped",
            where,
            detail: `visible ${Math.round(visW)}x${Math.round(visH)} of ${Math.round(r.width)}x${Math.round(r.height)} clipped by ${describe(clip.hiddenClippedBy)}`,
            text: label,
            box: roundBox(r),
          });
        }
      }

      if (visW >= 6 && visH >= 6) {
        visibleControls.push({
          el,
          rect: r,
          vis: { left: visLeft, top: visTop, right: visRight, bottom: visBottom },
          where,
          label,
        });
      }
    }

    // Check pairwise overlaps among visible interactive controls.
    const isRowOverlayAction = (el: HTMLElement) => {
      const tid = el.getAttribute("data-testid") ?? "";
      return (
        tid === "tab-close" ||
        tid === "folder-menu" ||
        tid === "sidebar-conversation-more" ||
        tid.endsWith("-menu")
      );
    };
    for (let i = 0; i < visibleControls.length; i++) {
      const a = visibleControls[i];
      if (!a) continue;
      for (let j = i + 1; j < visibleControls.length; j++) {
        const b = visibleControls[j];
        if (!b) continue;
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        // Skip intentional hover-revealed overlay action inside the same tab or sidebar row wrapper.
        if (
          (isRowOverlayAction(a.el) || isRowOverlayAction(b.el)) &&
          a.el.closest(
            "[data-testid='sidebar-folder'], [data-testid='sidebar-conversation'], [data-testid='tab-list'] > div",
          ) ===
            b.el.closest(
              "[data-testid='sidebar-folder'], [data-testid='sidebar-conversation'], [data-testid='tab-list'] > div",
            ) &&
          a.el.closest(
            "[data-testid='sidebar-folder'], [data-testid='sidebar-conversation'], [data-testid='tab-list'] > div",
          ) !== null
        ) {
          continue;
        }
        const ox = Math.min(a.vis.right, b.vis.right) - Math.max(a.vis.left, b.vis.left);
        const oy = Math.min(a.vis.bottom, b.vis.bottom) - Math.max(a.vis.top, b.vis.top);
        if (ox >= 4 && oy >= 4) {
          // Verify neither is on an intentionally stacked floating layer above the other (e.g. toast/popover over base page).
          const aFloat = Boolean(
            a.el.closest(
              '[role="dialog"], [role="menu"], [role="listbox"], [role="alert"], [data-testid="undo-line"], [data-testid="claim-card"], [data-testid="check-card"], [data-testid="peek"], [data-testid="version-list-popover"], [data-testid="meeting-sheet"]',
            ),
          );
          const bFloat = Boolean(
            b.el.closest(
              '[role="dialog"], [role="menu"], [role="listbox"], [role="alert"], [data-testid="undo-line"], [data-testid="claim-card"], [data-testid="check-card"], [data-testid="peek"], [data-testid="version-list-popover"], [data-testid="meeting-sheet"]',
            ),
          );
          if (aFloat !== bFloat) continue;
          issues.push({
            kind: "control-overlap",
            where: `${a.where} <-> ${b.where}`,
            detail: `overlap ${Math.round(ox)}x${Math.round(oy)}px`,
            text: `"${a.label}" <-> "${b.label}"`,
            box: roundBox(a.rect),
          });
          if (issues.length > 60) break;
        }
      }
      if (issues.length > 60) break;
    }

    // Check direct text clipping (horizontal without ellipsis, or vertical with hidden overflow).
    for (const el of activeRoot.querySelectorAll<HTMLElement>("*")) {
      if (issues.length > 80) break;
      if (!isVisible(el)) continue;
      if (
        el.closest(
          "[aria-hidden='true'], .sr-only, svg, canvas, .katex, [data-testid='viewer'], .ProseMirror, pre, code",
        )
      ) {
        continue;
      }
      const hasDirectText = [...el.childNodes].some(
        (n) => n.nodeType === 3 && (n.textContent ?? "").trim().length > 0,
      );
      if (!hasDirectText) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
      // Ignore visually-hidden 1x1 accessibility spans (sr-only pattern).
      if (el.clientWidth <= 1 && el.clientHeight <= 1) continue;
      const s = getComputedStyle(el);
      const text = (el.textContent ?? "").trim().slice(0, 50);
      if (!text) continue;
      // Flag list/row item names crushed to <= 34px wide while truncating much longer text.
      const tid = el.getAttribute("data-testid") ?? "";
      if (
        (tid === "all-open" || tid === "sidebar-folder-open" || tid === "row-text") &&
        el.clientWidth > 0 &&
        el.clientWidth <= 36 &&
        el.scrollWidth > el.clientWidth + 24
      ) {
        issues.push({
          kind: "text-clipped-x",
          where: describe(el),
          detail: `crushed unreadable: clientW ${el.clientWidth}px vs scrollW ${el.scrollWidth}px`,
          text,
          box: roundBox(r),
        });
      }
      const clipsX =
        el.scrollWidth > el.clientWidth + 2 &&
        (s.overflowX === "hidden" || s.overflowX === "clip") &&
        s.textOverflow !== "ellipsis";
      if (clipsX) {
        issues.push({
          kind: "text-clipped-x",
          where: describe(el),
          detail: `scrollW ${el.scrollWidth} > clientW ${el.clientWidth}`,
          text,
          box: roundBox(r),
        });
      }
      const clipsY =
        el.scrollHeight > el.clientHeight + 3 &&
        (s.overflowY === "hidden" || s.overflowY === "clip") &&
        !s.webkitLineClamp?.match(/\d/);
      if (clipsY) {
        issues.push({
          kind: "text-clipped-y",
          where: describe(el),
          detail: `scrollH ${el.scrollHeight} > clientH ${el.clientHeight}`,
          text,
          box: roundBox(r),
        });
      }
    }

    return {
      innerWidth: vw,
      innerHeight: vh,
      scrollWidth: docScrollW,
      layer,
      issues: issues.slice(0, 60),
    };
  });
}

export async function probeScreen(
  page: Page,
  report: SuiteReport,
  screen: string,
  vp: ViewportSpec,
  variant: VariantSpec,
  alwaysShot = false,
  app?: ElectronApplication,
): Promise<ScreenRecord> {
  const layout = await layoutProbe(page);
  const contrast = await contrastScan(page);
  // Deduplicate contrast issues and ignore transparent PDF textLayer spans and .sr-only controls.
  const seen = new Set<string>();
  const contrastIssues: ContrastIssue[] = [];
  for (const issue of contrast.issues) {
    if (issue.color.includes("rgba(0, 0, 0, 0)") || issue.where.includes("[viewer-grid-keys]")) {
      continue;
    }
    const key = `${issue.where}|${issue.color}|${issue.background}|${issue.need}`;
    if (seen.has(key)) continue;
    seen.add(key);
    contrastIssues.push(issue);
  }
  const hasFault = layout.issues.length > 0 || contrastIssues.length > 0;
  const still =
    alwaysShot || hasFault
      ? await saveStill(page, `${screen}__${vp.id}__${variant.id}`, app, vp.zoom)
      : null;
  const rec: ScreenRecord = {
    screen,
    viewport: vp.id,
    lang: variant.lang,
    theme: variant.theme,
    still,
    layout,
    contrastIssues: contrastIssues.slice(0, 30),
    contrastChecked: contrast.checked,
  };
  report.screens.push(rec);
  saveReport(report);
  return rec;
}

/**
 * Probes a screen across the full 4-viewport x 4-(lang x theme) matrix (or a subset),
 * capturing stills on representative cells and on every cell with any detected fault.
 */
export async function probeMatrix(
  app: ElectronApplication,
  page: Page,
  report: SuiteReport,
  screen: string,
  options: {
    viewports?: readonly ViewportSpec[];
    variants?: readonly VariantSpec[];
    afterSwitch?: () => Promise<void>;
  } = {},
): Promise<void> {
  const viewports = options.viewports ?? VIEWPORTS;
  const variants = options.variants ?? VARIANTS;
  for (const variant of variants) {
    await applyVariant(page, variant);
    for (const vp of viewports) {
      await applyViewport(app, page, vp);
      if (options.afterSwitch) await options.afterSwitch();
      const alwaysShot =
        (variant.id === "en-light" && (vp.id === "1366x768" || vp.id === "1366x768-z150")) ||
        (variant.id === "zh-dark" && (vp.id === "640x460" || vp.id === "1024x700"));
      await probeScreen(page, report, screen, vp, variant, alwaysShot, app);
    }
  }
}

/** Walks focus with Tab and verifies every stop has visible focus and never drops to body. */
export async function probeKeyboard(
  page: Page,
  report: SuiteReport,
  screen: string,
  vp: ViewportSpec,
  variant: VariantSpec,
  maxTabs = 45,
): Promise<KeyboardRecord> {
  const visibleInteractiveCount = await page.evaluate(() => {
    const candidates = [
      ...document.querySelectorAll(
        'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [data-testid="palette"]',
      ),
    ].filter((el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== "none" && s.visibility !== "hidden" && r.width > 1 && r.height > 1;
    });
    const root = candidates.at(-1) ?? document.body;
    let count = 0;
    for (const el of root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex="0"]',
    )) {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (
        s.display !== "none" &&
        s.visibility !== "hidden" &&
        Number(s.opacity) > 0.1 &&
        r.width > 1 &&
        r.height > 1 &&
        !el.closest("[aria-hidden='true'], .sr-only")
      ) {
        count++;
      }
    }
    return count;
  });

  const stops: KeyboardStop[] = [];
  const seen = new Set<string>();
  let repeatCount = 0;
  for (let step = 1; step <= maxTabs; step++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(40);
    const sampled = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body || el === document.documentElement) {
        return {
          what: "(body)",
          onBody: true,
          offscreen: false,
          box: null,
          sample: null as FocusStyleSample | null,
        };
      }
      const probe = document.createElement("span");
      probe.style.color = "var(--color-accent)";
      document.body.append(probe);
      const accent = getComputedStyle(probe).color;
      probe.remove();

      const readBox = (s: CSSStyleDeclaration) => ({
        outlineStyle: s.outlineStyle,
        outlineWidth: s.outlineWidth,
        outlineColor: s.outlineColor,
        boxShadow: s.boxShadow,
        backgroundColor: s.backgroundColor,
        backgroundImage: s.backgroundImage,
        borderTopColor: s.borderTopColor,
        borderTopWidth: s.borderTopWidth,
        borderRightColor: s.borderRightColor,
        borderRightWidth: s.borderRightWidth,
        borderBottomColor: s.borderBottomColor,
        borderBottomWidth: s.borderBottomWidth,
        borderLeftColor: s.borderLeftColor,
        borderLeftWidth: s.borderLeftWidth,
      });
      const readPseudo = (pseudo: "::before" | "::after") => {
        const s = getComputedStyle(el, pseudo);
        return {
          ...readBox(s),
          content: s.content,
          opacity: Number.parseFloat(s.opacity || "1"),
          width: Number.parseFloat(s.width || "0") || 0,
          height: Number.parseFloat(s.height || "0") || 0,
        };
      };
      const style = getComputedStyle(el);
      const row = el.matches(".row-main") ? el.closest(".group") : null;
      const isTextField =
        el.isContentEditable ||
        el instanceof HTMLTextAreaElement ||
        (el instanceof HTMLInputElement &&
          !["button", "checkbox", "radio", "submit", "reset", "range", "file"].includes(el.type));
      const isSeparator =
        el.tagName === "HR" ||
        el.getAttribute("role") === "separator" ||
        el.classList.contains("pane-divider");
      const cssHighlights = (
        globalThis as { CSS?: { highlights?: { get(name: string): { size: number } | undefined } } }
      ).CSS?.highlights;
      const cssHighlight = Boolean(
        el.classList.contains("citation-marker--hidden") &&
          (cssHighlights?.get("cited-words-focus")?.size ?? 0) > 0,
      );
      const rect = el.getBoundingClientRect();
      const label =
        el.getAttribute("aria-label") ||
        el.getAttribute("title") ||
        (el.textContent ?? "").trim().slice(0, 40) ||
        el.getAttribute("placeholder") ||
        "";
      const testid =
        el.getAttribute("data-testid") ||
        el.closest("[data-testid]")?.getAttribute("data-testid") ||
        "";
      const sample: FocusStyleSample = {
        accent,
        isTextField,
        isSeparator,
        element: readBox(style),
        before: readPseudo("::before"),
        after: readPseudo("::after"),
        children: [...el.children].slice(0, 4).map((child) => readBox(getComputedStyle(child))),
        row: row ? readBox(getComputedStyle(row)) : null,
        cssHighlight,
      };
      const offscreen =
        rect.right <= 0 ||
        rect.left >= globalThis.innerWidth ||
        rect.bottom <= 0 ||
        rect.top >= globalThis.innerHeight;
      return {
        what: `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""} ${testid ? `[${testid}]` : ""} "${label}"`,
        onBody: false,
        offscreen,
        box: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        },
        sample,
      };
    });
    const classified = sampled.sample
      ? classifyFocusIndicator(sampled.sample)
      : { visibleFocus: false, indicator: "none" };
    const stop: KeyboardStop = {
      step,
      what: sampled.what,
      visibleFocus: classified.visibleFocus,
      indicator: classified.indicator,
      onBody: sampled.onBody,
      offscreen: sampled.offscreen,
      box: sampled.box,
    };
    stops.push(stop);
    const sig = `${stop.what}@${stop.box?.x},${stop.box?.y}`;
    if (seen.has(sig)) {
      repeatCount++;
      if (repeatCount >= 4) break;
    } else {
      seen.add(sig);
      repeatCount = 0;
    }
  }
  const invisibleStops = stops.filter((s) => !s.onBody && !s.visibleFocus);
  const offscreenStops = stops.filter((s) => !s.onBody && s.offscreen);
  const bodyStops = stops.filter((s) => s.onBody).length;
  const still =
    invisibleStops.length > 0 || offscreenStops.length > 0 || bodyStops > 0
      ? await saveStill(page, `kbd_${screen}__${vp.id}__${variant.id}`)
      : null;
  const rec: KeyboardRecord = {
    screen,
    viewport: vp.id,
    lang: variant.lang,
    theme: variant.theme,
    still,
    stops: stops.length,
    invisibleStops,
    offscreenStops,
    bodyStops,
    reachableCount: seen.size,
    visibleInteractiveCount,
  };
  report.keyboard.push(rec);
  saveReport(report);
  return rec;
}

export async function probeEscapeLayer(
  page: Page,
  report: SuiteReport,
  opts: {
    layer: string;
    vp: ViewportSpec;
    variant: VariantSpec;
    openerTestId?: string;
    open: () => Promise<void>;
    isOpen: () => Promise<boolean>;
  },
): Promise<EscapeRecord> {
  if (opts.openerTestId) {
    const opener = page.getByTestId(opts.openerTestId).first();
    if (await opener.isVisible().catch(() => false)) await opener.focus();
  }
  const before = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return "(body)";
    const tid = el.getAttribute("data-testid") ?? "";
    return `${el.tagName.toLowerCase()}${tid ? `[${tid}]` : ""}`;
  });
  await opts.open();
  await page.waitForTimeout(150);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  const closed = !(await opts.isOpen());
  const after = await page.evaluate((openerTid) => {
    const el = document.activeElement as HTMLElement | null;
    const onBody = !el || el === document.body || el === document.documentElement;
    const tid = el?.getAttribute("data-testid") ?? "";
    const closestTid = el?.closest("[data-testid]")?.getAttribute("data-testid") ?? "";
    return {
      onBody,
      active: onBody ? "(body)" : `${el.tagName.toLowerCase()}${tid ? `[${tid}]` : ""}`,
      returned: Boolean(openerTid && (tid === openerTid || closestTid === openerTid)),
    };
  }, opts.openerTestId ?? "");
  const bad = !closed || after.onBody || (Boolean(opts.openerTestId) && !after.returned);
  const still = bad
    ? await saveStill(page, `esc_${opts.layer}__${opts.vp.id}__${opts.variant.id}`)
    : null;
  const rec: EscapeRecord = {
    layer: opts.layer,
    viewport: opts.vp.id,
    lang: opts.variant.lang,
    theme: opts.variant.theme,
    closed,
    focusLostToBody: after.onBody,
    returnedToOpener: opts.openerTestId ? after.returned : !after.onBody,
    activeAfter: after.active,
    opener: opts.openerTestId ? `[${opts.openerTestId}]` : before,
    still,
  };
  report.escape.push(rec);
  saveReport(report);
  return rec;
}

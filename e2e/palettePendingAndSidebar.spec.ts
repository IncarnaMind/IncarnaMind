import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, test } from "@playwright/test";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { seedDatabase } from "./stress/windowHarness";

/*
 * #4237 follow-ups:
 * - Fast palette search (< 150 ms): shows none of the three loading cues (dimmed stale rows,
 *   shimmer bar, footer searching line) across every rendered frame.
 * - Slow palette search (900 ms): before 400 ms, none of the three cues shows yet, while Enter
 *   at ~100 ms still refuses to open an earlier query's row; from ~400 ms on, all three cues
 *   appear with zero row shift (shimmer stops in reduced motion) and clear once fresh hits land.
 * - Unspaced Chinese front-trim ("长三角绿色能源" -> "绿色能源") keeps the Passage group on
 *   screen while the new search runs.
 * - SidebarConversations with 60 conversations: keeps a keyboard-focused row mounted and focused
 *   across scroll-out and scroll-back, and exposes aria-setsize and aria-posinset on every row.
 */

let dataDir: string;
let app: ElectronApplication | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
});

/** Holds the main-process IPC search handlers for `targetQuery` until `releasePendingSearches`. */
async function holdNextSearches(app: ElectronApplication, targetQuery: string): Promise<void> {
  await app.evaluate(({ ipcMain }, target) => {
    const handlers = (
      ipcMain as unknown as {
        _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
      }
    )._invokeHandlers;
    const channels = [
      "core:searchMinds",
      "core:searchDocumentText",
      "core:searchAnnotations",
      "core:searchConversations",
    ];
    const state = globalThis as unknown as {
      __origSearchHandlers?: Record<string, (event: unknown, ...args: unknown[]) => unknown>;
      __heldSearch?: { release: () => void; arrived: number };
    };
    if (!state.__origSearchHandlers) {
      state.__origSearchHandlers = {};
      for (const ch of channels) {
        const orig = handlers.get(ch);
        if (!orig) throw new Error(`Missing handler ${ch}`);
        state.__origSearchHandlers[ch] = orig;
      }
    }
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = { release: () => release(), arrived: 0 };
    state.__heldSearch = held;
    for (const ch of channels) {
      const orig = state.__origSearchHandlers[ch];
      if (!orig) continue;
      ipcMain.removeHandler(ch);
      ipcMain.handle(ch, async (event, ...args) => {
        if (String(args[0] ?? "") === target) {
          held.arrived++;
          await gate;
        }
        return orig(event, ...args);
      });
    }
  }, targetQuery);
}

async function waitForHeldSearch(app: ElectronApplication): Promise<void> {
  await expect
    .poll(() =>
      app.evaluate(
        () =>
          (globalThis as unknown as { __heldSearch?: { arrived: number } }).__heldSearch?.arrived ??
          0,
      ),
    )
    .toBeGreaterThanOrEqual(1);
}

async function releasePendingSearches(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const state = globalThis as unknown as {
      __origSearchHandlers?: Record<string, (event: unknown, ...args: unknown[]) => unknown>;
      __heldSearch?: { release: () => void; arrived: number };
    };
    if (state.__origSearchHandlers) {
      for (const [ch, orig] of Object.entries(state.__origSearchHandlers)) {
        ipcMain.removeHandler(ch);
        ipcMain.handle(ch, orig);
      }
    }
    state.__heldSearch?.release();
  });
}

/** Delays the main-process IPC search handlers for `targetQuery` by `delayMs`. */
async function delayNextSearches(
  app: ElectronApplication,
  targetQuery: string,
  delayMs: number,
): Promise<void> {
  await app.evaluate(
    ({ ipcMain }, { target, ms }) => {
      const handlers = (
        ipcMain as unknown as {
          _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
        }
      )._invokeHandlers;
      const channels = [
        "core:searchMinds",
        "core:searchDocumentText",
        "core:searchAnnotations",
        "core:searchConversations",
      ];
      const state = globalThis as unknown as {
        __origSearchHandlers?: Record<string, (event: unknown, ...args: unknown[]) => unknown>;
      };
      if (!state.__origSearchHandlers) {
        state.__origSearchHandlers = {};
        for (const ch of channels) {
          const orig = handlers.get(ch);
          if (!orig) throw new Error(`Missing handler ${ch}`);
          state.__origSearchHandlers[ch] = orig;
        }
      }
      for (const ch of channels) {
        const orig = state.__origSearchHandlers[ch];
        if (!orig) continue;
        ipcMain.removeHandler(ch);
        ipcMain.handle(ch, async (event, ...args) => {
          if (String(args[0] ?? "") === target) {
            await new Promise((resolve) => setTimeout(resolve, ms));
          }
          return orig(event, ...args);
        });
      }
    },
    { target: targetQuery, ms: delayMs },
  );
}

test("fast search shows no pending cues; 900 ms slow search shows all three from ~400 ms with Enter blocked from 100 ms, and Chinese unspaced front-trim holds", async () => {
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  await setWindowSize(app, window, 1100, 760);
  await dismissChatSetup(window);
  await setLanguage(window, "en");

  const enDoc = join(dataDir, "HarborAudit.txt");
  const zhDoc = join(dataDir, "YangtzeEnergy.txt");
  await writeFile(
    enDoc,
    "Harborview coastal logistics schedule and quarterly audit review for north quay.\n",
    "utf8",
  );
  await writeFile(zhDoc, "长三角绿色能源基础设施建设规划与区域协同发展报告。\n", "utf8");
  await addDocuments(window, [enDoc, zhDoc]);

  await window.keyboard.press("ControlOrMeta+k");
  const palette = window.getByTestId("palette");
  const search = palette.getByTestId("palette-search");
  await expect(search).toBeFocused();

  await search.fill("Harborview coastal");
  const passageGroup = palette.locator('[data-testid="palette-group"][data-group="documentText"]');
  await expect(passageGroup).toBeVisible({ timeout: 15_000 });
  const firstRow = passageGroup.getByTestId("palette-item").first();
  await expect(firstRow).toHaveAttribute("aria-selected", "true");

  // 1. Fast search (< 150 ms): sample every rAF and confirm none of the three cues ever flashes.
  await window.evaluate(() => {
    const tracker = {
      active: true,
      frames: 0,
      sawBusy: false,
      seenBar: false,
      seenSearching: false,
      seenStaleAttr: false,
      seenDimmedRow: false,
    };
    const tick = () => {
      if (!tracker.active) return;
      tracker.frames++;
      if (
        document.querySelector('[data-testid="palette-results"]')?.getAttribute("aria-busy") ===
        "true"
      ) {
        tracker.sawBusy = true;
      }
      if (document.querySelector('[data-testid="palette-loading-bar"]')) tracker.seenBar = true;
      if (document.querySelector('[data-testid="palette-searching"]')) tracker.seenSearching = true;
      if (document.querySelector('[data-testid="palette-item"][data-stale="true"]')) {
        tracker.seenStaleAttr = true;
      }
      for (const item of document.querySelectorAll('[data-testid="palette-item"]')) {
        if (Number(getComputedStyle(item).opacity) < 1) tracker.seenDimmedRow = true;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    (globalThis as unknown as { __fastSearchWatch?: typeof tracker }).__fastSearchWatch = tracker;
  });

  await search.fill("Harborview coastal logistics");
  await expect(
    firstRow.locator("b").filter({ hasText: /^Harborview coastal logistics$/i }),
  ).toHaveCount(1);
  await expect(palette.getByTestId("palette-results")).not.toHaveAttribute("aria-busy", "true");
  await expect(firstRow).toHaveAttribute("aria-selected", "true");

  const fastSample = await window.evaluate(() => {
    const tracker = (
      globalThis as unknown as {
        __fastSearchWatch?: {
          active: boolean;
          frames: number;
          sawBusy: boolean;
          seenBar: boolean;
          seenSearching: boolean;
          seenStaleAttr: boolean;
          seenDimmedRow: boolean;
        };
      }
    ).__fastSearchWatch;
    if (tracker) tracker.active = false;
    return tracker ?? null;
  });
  expect(fastSample).not.toBeNull();
  expect(fastSample?.sawBusy).toBe(true);
  expect(fastSample?.frames ?? 0).toBeGreaterThan(2);
  expect(fastSample?.seenBar).toBe(false);
  expect(fastSample?.seenSearching).toBe(false);
  expect(fastSample?.seenStaleAttr).toBe(false);
  expect(fastSample?.seenDimmedRow).toBe(false);

  // 2. Slow search (900 ms): Enter at ~100 ms opens nothing stale while cues stay hidden; all
  //    three cues appear from ~400 ms with zero row shift, then clear once fresh results land.
  const topBefore = (await firstRow.boundingBox())?.y ?? 0;
  await delayNextSearches(app, "Harborview coastal logistics schedule", 900);
  await window.evaluate(() => {
    const start = performance.now();
    const record = { barAtMs: null as number | null };
    const observer = new MutationObserver(() => {
      if (
        record.barAtMs === null &&
        document.querySelector('[data-testid="palette-loading-bar"]')
      ) {
        record.barAtMs = Math.round(performance.now() - start);
        observer.disconnect();
      }
    });
    const dlg = document.querySelector('[data-testid="palette"]');
    if (dlg) observer.observe(dlg, { childList: true, subtree: true });
    (globalThis as unknown as { __slowBarRecord?: typeof record }).__slowBarRecord = record;
  });

  const tabsBefore = await window.getByRole("tab").count();
  await search.fill("Harborview coastal logistics schedule");

  // ~100 ms after keystroke (before 400 ms): no cues yet, and Enter still refuses stale rows.
  await window.waitForTimeout(100);
  const earlyState = await window.evaluate(() => {
    const row = document.querySelector(
      '[data-testid="palette-group"][data-group="documentText"] [data-testid="palette-item"]',
    );
    return {
      bar: document.querySelectorAll('[data-testid="palette-loading-bar"]').length,
      searching: document.querySelectorAll('[data-testid="palette-searching"]').length,
      stale: row?.getAttribute("data-stale") ?? null,
      opacity: row ? Number(getComputedStyle(row).opacity) : null,
      selected: row?.getAttribute("aria-selected") ?? null,
      busy:
        document.querySelector('[data-testid="palette-results"]')?.getAttribute("aria-busy") ??
        null,
    };
  });
  expect(earlyState).toEqual({
    bar: 0,
    searching: 0,
    stale: null,
    opacity: 1,
    selected: "false",
    busy: "true",
  });
  await window.keyboard.press("Enter");
  await expect(palette).toBeVisible();
  expect(await window.getByRole("tab").count()).toBe(tabsBefore);

  // From ~400 ms on (while the 900 ms search is still running): all three cues appear with zero shift.
  const bar = palette.getByTestId("palette-loading-bar");
  await expect(bar).toBeVisible({ timeout: 2_000 });
  const barAtMs = await window.evaluate(
    () =>
      (globalThis as unknown as { __slowBarRecord?: { barAtMs: number | null } }).__slowBarRecord
        ?.barAtMs ?? null,
  );
  expect(barAtMs).not.toBeNull();
  expect(barAtMs ?? 0).toBeGreaterThanOrEqual(350);

  await expect(firstRow).toHaveAttribute("data-stale", "true");
  await expect(firstRow).toHaveAttribute("aria-selected", "false");
  const staleOpacity = await firstRow.evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(staleOpacity).toBeLessThan(1);
  const topDuring = (await firstRow.boundingBox())?.y ?? 0;
  expect(Math.abs(topDuring - topBefore)).toBeLessThanOrEqual(1);
  await expect(palette.getByTestId("palette-searching")).toHaveText(
    "Searching your text and Documents…",
  );
  await expect(palette.getByTestId("palette-results")).toHaveAttribute("aria-busy", "true");
  const animOn = await bar.evaluate((el) => getComputedStyle(el, "::after").animationName);
  expect(animOn).toBe("palette-shimmer");

  // Enter while cues show still opens nothing stale.
  await window.keyboard.press("Enter");
  await expect(palette).toBeVisible();
  expect(await window.getByRole("tab").count()).toBe(tabsBefore);

  // Once the 900 ms search lands: all three cues clear and Enter opens the fresh match.
  await expect(palette.getByTestId("palette-loading-bar")).toHaveCount(0, { timeout: 5_000 });
  await expect(palette.getByTestId("palette-searching")).toHaveCount(0);
  await expect(firstRow).not.toHaveAttribute("data-stale", "true");
  expect(await firstRow.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
  await expect(firstRow).toHaveAttribute("aria-selected", "true");
  await releasePendingSearches(app);
  await window.keyboard.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(window.getByTestId("viewer-header")).toContainText("HarborAudit");

  // 3. Chinese unspaced front-trim ("长三角绿色能源" -> "绿色能源") + reduced-motion shimmer check.
  await setLanguage(window, "zh-CN");
  await window.keyboard.press("ControlOrMeta+k");
  await expect(search).toBeFocused();
  await search.fill("长三角绿色能源");
  await expect(passageGroup).toBeVisible({ timeout: 15_000 });
  const zhRow = passageGroup.getByTestId("palette-item").first();
  await expect(zhRow).toHaveAttribute("aria-selected", "true");

  await holdNextSearches(app, "绿色能源");
  await search.fill("绿色能源");
  await waitForHeldSearch(app);

  // Passage group must NOT drop while front-trimming; cues appear after 400 ms.
  await expect(passageGroup).toBeVisible();
  await expect(palette.getByTestId("palette-loading-bar")).toBeVisible({ timeout: 2_000 });
  await expect(zhRow).toHaveAttribute("data-stale", "true");
  await expect(zhRow).toHaveAttribute("aria-selected", "false");
  await expect(palette.getByTestId("palette-searching")).toHaveText("正在搜索你写的内容和文档…");

  // Reduced motion stops the looping shimmer while keeping the indicator visible.
  await window.emulateMedia({ reducedMotion: "reduce" });
  await expect(window.locator("html")).toHaveAttribute("data-motion", "reduced");
  const animReduced = await palette
    .getByTestId("palette-loading-bar")
    .evaluate((el) => getComputedStyle(el, "::after").animationName);
  expect(animReduced).toBe("none");
  await window.emulateMedia({ reducedMotion: "no-preference" });
  await expect(window.locator("html")).toHaveAttribute("data-motion", "on");

  const tabsBeforeZh = await window.getByRole("tab").count();
  await window.keyboard.press("Enter");
  await expect(palette).toBeVisible();
  expect(await window.getByRole("tab").count()).toBe(tabsBeforeZh);

  await releasePendingSearches(app);
  await expect(palette.getByTestId("palette-loading-bar")).toHaveCount(0);
  await expect(palette.getByTestId("palette-searching")).toHaveCount(0);
  await expect(zhRow).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(window.getByTestId("viewer-header")).toContainText("YangtzeEnergy");
});

test("sidebar conversations with 60 rows keep focus across scroll-out and back and expose aria-setsize and aria-posinset", async () => {
  await seedDatabase(dataDir, { noteCount: 60, conversationCount: 60 });
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  await setWindowSize(app, window, 1100, 720);
  await dismissChatSetup(window);

  const section = window.getByTestId("sidebar-conversations");
  const scroller = section.getByTestId("sidebar-conversations-scroller");
  const items = section.getByRole("listitem");
  await expect(items.first()).toBeVisible({ timeout: 15_000 });

  // Virtualized: only a slice of the 60 conversations is mounted, yet every mounted row reports 60.
  const initialCount = await items.count();
  expect(initialCount).toBeGreaterThan(5);
  expect(initialCount).toBeLessThan(35);

  const firstItem = items.first();
  await expect(firstItem).toHaveAttribute("aria-setsize", "60");
  await expect(firstItem).toHaveAttribute("aria-posinset", "1");

  // Reach conversation row 0 by keyboard from the sidebar's All row (past New Folder).
  const allButton = window.getByTestId("sidebar-all");
  await allButton.focus();
  await window.keyboard.press("ArrowDown");
  await window.keyboard.press("ArrowDown");
  const activeAfterStep = await window.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return {
      testId: el?.getAttribute("data-testid"),
      index: el?.getAttribute("data-conversation-index"),
    };
  });
  expect(activeAfterStep).toEqual({ testId: "sidebar-conversation-open", index: "0" });

  // Scroll the conversation scroller all the way to the bottom so row 0 leaves the visible slice.
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event("scroll"));
  });
  await expect(
    section.locator('[data-testid="sidebar-conversation-open"][data-conversation-index="59"]'),
  ).toBeVisible();

  // Row 59 carries aria-setsize=60 and aria-posinset=60, while row 0 kept focus!
  const lastLi = section.locator('li:has([data-conversation-index="59"])').first();
  await expect(lastLi).toHaveAttribute("aria-setsize", "60");
  await expect(lastLi).toHaveAttribute("aria-posinset", "60");

  const activeWhileScrolledOut = await window.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return {
      testId: el?.getAttribute("data-testid"),
      index: el?.getAttribute("data-conversation-index"),
    };
  });
  expect(activeWhileScrolledOut).toEqual({ testId: "sidebar-conversation-open", index: "0" });

  // Scroll back to top: row 0 is still focused, and ArrowDown / End move cleanly through all 60.
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event("scroll"));
  });
  await expect(
    section.locator('[data-testid="sidebar-conversation-open"][data-conversation-index="0"]'),
  ).toBeVisible();
  const activeAfterReturn = await window.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return {
      testId: el?.getAttribute("data-testid"),
      index: el?.getAttribute("data-conversation-index"),
    };
  });
  expect(activeAfterReturn).toEqual({ testId: "sidebar-conversation-open", index: "0" });

  await window.keyboard.press("ArrowDown");
  const activeRow1 = await window.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    const li = el?.closest("li");
    return {
      index: el?.getAttribute("data-conversation-index"),
      setSize: li?.getAttribute("aria-setsize"),
      posInSet: li?.getAttribute("aria-posinset"),
    };
  });
  expect(activeRow1).toEqual({ index: "1", setSize: "60", posInSet: "2" });

  await window.keyboard.press("End");
  await expect
    .poll(() =>
      window.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        const li = el?.closest("li");
        return {
          index: el?.getAttribute("data-conversation-index"),
          setSize: li?.getAttribute("aria-setsize"),
          posInSet: li?.getAttribute("aria-posinset"),
        };
      }),
    )
    .toEqual({ index: "59", setSize: "60", posInSet: "60" });
});

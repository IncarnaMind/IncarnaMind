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
 * - Search palette while a slow search replaces earlier hits: dims stale rows, shows a quiet
 *   transform-only shimmer bar and the searching status line with zero row shift, stops shimmer
 *   in reduced motion, and keeps Enter from opening stale hits until fresh results land.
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

test("slow palette search dims stale rows, shows shimmer and searching status with Enter blocked, and holds on Chinese unspaced front-trim", async () => {
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  await setWindowSize(app, window, 1100, 760);
  await dismissChatSetup(window);

  const enDoc = join(dataDir, "HarborAudit.txt");
  const zhDoc = join(dataDir, "YangtzeEnergy.txt");
  await writeFile(
    enDoc,
    "Harborview coastal logistics schedule and quarterly audit review for north quay.\n",
    "utf8",
  );
  await writeFile(zhDoc, "长三角绿色能源基础设施建设规划与区域协同发展报告。\n", "utf8");
  await addDocuments(window, [enDoc, zhDoc]);

  // 1. English slow-index refinement: "Harborview coastal" -> "Harborview coastal audit"
  await window.keyboard.press("ControlOrMeta+k");
  const palette = window.getByTestId("palette");
  const search = palette.getByTestId("palette-search");
  await expect(search).toBeFocused();

  await search.fill("Harborview coastal");
  const passageGroup = palette.locator('[data-testid="palette-group"][data-group="documentText"]');
  await expect(passageGroup).toBeVisible({ timeout: 15_000 });
  const firstRow = passageGroup.getByTestId("palette-item").first();
  await expect(firstRow).toHaveAttribute("aria-selected", "true");
  await expect(palette.getByTestId("palette-loading-bar")).toHaveCount(0);
  await expect(palette.getByTestId("palette-searching")).toHaveCount(0);
  const topBefore = (await firstRow.boundingBox())?.y ?? 0;

  await holdNextSearches(app, "Harborview coastal audit");
  await search.fill("Harborview coastal audit");
  await waitForHeldSearch(app);

  // Pending state: stale rows stay in place (zero shift), dimmed, non-selected; shimmer + status visible.
  await expect(passageGroup).toBeVisible();
  await expect(firstRow).toHaveAttribute("data-stale", "true");
  await expect(firstRow).toHaveAttribute("aria-selected", "false");
  const staleStyle = await firstRow.evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(staleStyle).toBeLessThan(1);
  const topDuring = (await firstRow.boundingBox())?.y ?? 0;
  expect(Math.abs(topDuring - topBefore)).toBeLessThanOrEqual(1);

  const bar = palette.getByTestId("palette-loading-bar");
  await expect(bar).toBeVisible();
  const animOn = await bar.evaluate((el) => getComputedStyle(el, "::after").animationName);
  expect(animOn).toBe("palette-shimmer");

  await expect(palette.getByTestId("palette-results")).toHaveAttribute("aria-busy", "true");
  await expect(palette.getByTestId("palette-searching")).toHaveText(
    "Searching your text and Documents…",
  );

  // Reduced motion turns off the looping shimmer while keeping the indicator visible.
  await window.emulateMedia({ reducedMotion: "reduce" });
  await expect(window.locator("html")).toHaveAttribute("data-motion", "reduced");
  const animReduced = await bar.evaluate((el) => getComputedStyle(el, "::after").animationName);
  expect(animReduced).toBe("none");
  await window.emulateMedia({ reducedMotion: "no-preference" });
  await expect(window.locator("html")).toHaveAttribute("data-motion", "on");

  // Enter while pending must never open a row belonging to the earlier query.
  const tabsBefore = await window.getByRole("tab").count();
  await window.keyboard.press("Enter");
  await expect(palette).toBeVisible();
  expect(await window.getByRole("tab").count()).toBe(tabsBefore);

  // Release the search: pending indicators clear, fresh row activates, Enter opens it.
  await releasePendingSearches(app);
  await expect(palette.getByTestId("palette-loading-bar")).toHaveCount(0);
  await expect(palette.getByTestId("palette-searching")).toHaveCount(0);
  await expect(firstRow).not.toHaveAttribute("data-stale", "true");
  await expect(firstRow).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(window.getByTestId("viewer-header")).toContainText("HarborAudit");

  // 2. Chinese unspaced front-trim: "长三角绿色能源" -> "绿色能源" keeps Passage group while searching.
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

  // Passage group must NOT drop while front-trimming an unspaced Chinese query.
  await expect(passageGroup).toBeVisible();
  await expect(zhRow).toHaveAttribute("data-stale", "true");
  await expect(zhRow).toHaveAttribute("aria-selected", "false");
  await expect(palette.getByTestId("palette-loading-bar")).toBeVisible();
  await expect(palette.getByTestId("palette-searching")).toHaveText("正在搜索你写的内容和文档…");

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

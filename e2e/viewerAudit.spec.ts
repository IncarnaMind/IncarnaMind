import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { ALL_SHARED_ID } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  addDocuments,
  claudeCodeInHome,
  coreOf,
  createDataFolder,
  darkPixels,
  dismissChatSetup,
  enterContent,
  expectReadyDocuments,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * UI audit fixes for the Document viewer (4.1, 4.2, 4.3, 4.4) and new-window focus (12.1).
 * Set INCARNAMIND_AUDIT_STILLS to a directory to capture verification stills.
 */

const STILLS_DIR = process.env.INCARNAMIND_AUDIT_STILLS ?? "";
const NO_FOCUS =
  process.env.INCARNAMIND_TEST_NO_FOCUS === "1" ? { INCARNAMIND_TEST_NO_FOCUS: "1" } : undefined;

const SHORT_PDF = buildPdf([
  {
    lines: [
      "Autumn sailing consultation",
      "The north quay holds 42 boats and the south quay holds 19 boats.",
      "Harbour crossings resume on 12 October.",
    ],
  },
  {
    lines: [
      "Autumn sailing consultation - page 2",
      "Additional moorings at the north quay open in spring.",
    ],
  },
]);

const LONG_PDF = buildPdf(
  Array.from({ length: 181 }, (_, index) => {
    const page = index + 1;
    if (page === 1) {
      return {
        lines: [
          "Passage logs and harbour index",
          "Entry 1: Kestrel Bay harbour beacon log.",
          "Baseline readings recorded in October.",
        ],
      };
    }
    if (page === 167) {
      return {
        lines: [
          "Passage logs - page 167",
          "Winter solstice tide alert: Kestrel Bay outer channel.",
          "Second tide alert confirmed by the harbour master.",
        ],
      };
    }
    if (page === 170) {
      return {
        lines: ["Passage logs - page 170", "Third tide alert logged after the gale."],
      };
    }
    return {
      lines: [
        `Passage logs - page ${page}`,
        `Routine log entry ${page} for Kestrel Bay ferry operations.`,
      ],
    };
  }),
);

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  const fakeClaude = join(__dirname, "fixtures", "fakeClaudeCode.mjs");
  if (process.platform === "win32") {
    await writeFile(
      join(bin, "claude.cmd"),
      `@echo off\r\n"${process.execPath}" "${fakeClaude}" %*\r\n`,
    );
  } else {
    await writeFile(
      join(bin, "claude"),
      `#!/bin/sh\nexec "${process.execPath}" "${fakeClaude}" "$@"\n`,
    );
    await chmod(join(bin, "claude"), 0o755);
  }
});

test.afterEach(async () => {
  for (const dir of [dataDir, sources, home, bin]) await removeDataFolder(dir);
});

async function saveStill(window: Page, name: string): Promise<void> {
  if (!STILLS_DIR) return;
  await mkdir(STILLS_DIR, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(STILLS_DIR, `${name}.png`), animations: "disabled" });
}

async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await (await coreOf(window)).evaluate(async (core, mode) => {
    await core.updateSettings({ device: { appearance: mode } });
  }, appearance);
}

async function waitForAppWindow(
  app: ElectronApplication,
  trigger: () => Promise<void>,
): Promise<Page> {
  const before = new Set(app.windows());
  const created = app.waitForEvent("window");
  await trigger();
  const next = await created;
  if (before.has(next)) throw new Error("Expected a newly created window.");
  await next.waitForLoadState("domcontentloaded");
  await expect(next.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
  return next;
}

const MATRIX = [
  { tag: "en-light-1300", lang: "en" as const, appearance: "light" as const, w: 1300, h: 780 },
  { tag: "en-dark-900", lang: "en" as const, appearance: "dark" as const, w: 900, h: 720 },
  { tag: "zh-light-1300", lang: "zh-CN" as const, appearance: "light" as const, w: 1300, h: 780 },
  { tag: "zh-dark-900", lang: "zh-CN" as const, appearance: "dark" as const, w: 900, h: 720 },
] as const;

for (const cfg of MATRIX) {
  test(`viewer focus (4.1), Find in Document (4.2), two-pane layout (4.3), and page jump without flash (4.4) [${cfg.tag}]`, async () => {
    test.setTimeout(120_000);
    const shortPath = join(sources, "Autumn sailing consultation.pdf");
    const longPath = join(sources, "Passage logs.pdf");
    await writeFile(shortPath, SHORT_PDF);
    await writeFile(longPath, LONG_PDF);

    const { app, window } = await launchApp(dataDir, {
      fakeChat: true,
      extraEnv: NO_FOCUS,
    });
    try {
      await setWindowSize(app, window, cfg.w, cfg.h);
      await dismissChatSetup(window);
      await setLanguage(window, cfg.lang);
      await setAppearance(window, cfg.appearance);
      await addDocuments(window, [shortPath, longPath]);
      await expectReadyDocuments(window, 2);

      // Create a Note and place the caret in its body.
      await newMind(window);
      await nameMind(window, cfg.lang === "zh-CN" ? "渡轮时刻表" : "Ferry timetable");
      await enterContent(window);
      await window.keyboard.type(
        cfg.lang === "zh-CN"
          ? "北码头可停靠 42 艘船，南码头可停靠 19 艘船。"
          : "The north quay holds 42 boats and the south quay holds 19 boats.",
      );
      const editor = window.getByTestId("mind-editor");
      await expect(editor).toBeFocused();

      // 4.1 + 4.3: Press ⌘K, find Autumn sailing consultation, press Enter.
      await window.keyboard.press("ControlOrMeta+k");
      await expect(window.getByTestId("palette")).toBeVisible();
      await window.getByTestId("palette-search").fill("Autumn sailing consultation");
      await expect(
        window.locator('[data-testid="palette"] [role="option"][aria-selected="true"]'),
      ).toContainText("Autumn sailing consultation");
      await window.keyboard.press("Enter");

      const viewer = window.getByTestId("viewer");
      await expect(viewer).toBeVisible();
      await expect(viewer.locator('[data-page-number="1"]')).toHaveAttribute("data-drawn", "true");

      // 4.1: Keyboard-opened Document gets focus inside the viewer.
      await expect
        .poll(() =>
          window.evaluate(() => document.activeElement?.closest('[data-testid="viewer"]') !== null),
        )
        .toBe(true);

      // 4.3: At wide width (1300px), viewer is LEFT of the Note, sidebar is folded,
      // and the Show sidebar button sits at the band's left end.
      if (cfg.w >= 1100) {
        const groups = window.getByTestId("tab-group");
        await expect(groups).toHaveCount(2);
        await expect(groups.nth(0).getByTestId("viewer")).toBeVisible();
        await expect(groups.nth(1).getByTestId("mind-editor")).toBeVisible();
        const leftBox = await groups.nth(0).boundingBox();
        const rightBox = await groups.nth(1).boundingBox();
        expect(leftBox && rightBox && leftBox.x < rightBox.x).toBe(true);
        await expect(window.getByTestId("sidebar-panel")).toHaveAttribute("data-hidden", "true");
        await expect(window.getByTestId("sidebar-toggle")).toBeVisible();
      }
      await saveStill(window, `4-3-two-pane-${cfg.tag}`);

      // 4.1 + 4.3: Without clicking either pane, press ⌘W -> closes viewer, keeps Note open,
      // returns focus to the Note editor, and brings the sidebar back at wide width.
      await window.keyboard.press("ControlOrMeta+w");
      await expect(viewer).toHaveCount(0);
      await expect(editor).toBeVisible();
      await expect(editor).toBeFocused();
      if (cfg.w >= 1100) {
        await expect(window.getByTestId("sidebar-panel")).not.toHaveAttribute(
          "data-hidden",
          "true",
        );
      }

      // 4.1 from Library: open Library, focus a Document row, press Enter -> viewer focuses,
      // press ⌘W -> viewer closes and focus returns to that Library row.
      await pointAndClick(window, window.getByTestId("open-library"));
      const library = window.getByTestId("library");
      await expect(library).toBeVisible();
      const shortRow = library
        .getByTestId("library-document")
        .filter({ hasText: "Autumn sailing consultation" })
        .locator("[data-row-main]");
      await shortRow.focus();
      await window.keyboard.press("Enter");
      await expect(viewer).toBeVisible();
      await expect
        .poll(() =>
          window.evaluate(() => document.activeElement?.closest('[data-testid="viewer"]') !== null),
        )
        .toBe(true);
      await window.keyboard.press("ControlOrMeta+w");
      await expect(viewer).toHaveCount(0);
      await expect(shortRow).toBeFocused();

      // 4.4: Open the 181-page PDF and jump from page 1 to page 167 without flashing an undrawn white page.
      await window.keyboard.press("ControlOrMeta+k");
      await window.getByTestId("palette-search").fill("Passage logs");
      await expect(
        window.locator('[data-testid="palette"] [role="option"][aria-selected="true"]'),
      ).toContainText("Passage logs");
      await window.keyboard.press("Enter");
      await expect(viewer).toBeVisible();
      const page1 = viewer.locator('[data-page-number="1"]');
      await expect(page1).toHaveAttribute("data-drawn", "true");
      expect(await darkPixels(page1.locator("canvas"))).toBeGreaterThan(0);

      // Install a viewport observer before jumping to detect if any undrawn page ever occupies the view.
      await window.evaluate(() => {
        const scroller = document.querySelector('[data-testid="pdf-scroller"]');
        const log: { page: number; drawn: string }[] = [];
        const sample = () => {
          if (!scroller) return;
          const view = scroller.getBoundingClientRect();
          for (const page of scroller.querySelectorAll<HTMLElement>("[data-page-number]")) {
            const box = page.getBoundingClientRect();
            const overlap = Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top);
            if (overlap > view.height * 0.35) {
              log.push({
                page: Number(page.dataset.pageNumber),
                drawn: page.dataset.drawn ?? "false",
              });
            }
          }
        };
        scroller?.addEventListener("scroll", sample, { passive: true });
        const observer = new MutationObserver(sample);
        if (scroller)
          observer.observe(scroller, {
            attributes: true,
            subtree: true,
            attributeFilter: ["data-drawn"],
          });
        Object.assign(globalThis, {
          __jumpSamples: log,
          __stopJumpWatch: () => {
            scroller?.removeEventListener("scroll", sample);
            observer.disconnect();
          },
        });
      });

      const pageInput = window.getByTestId("pdf-page-number");
      await pageInput.click();
      await pageInput.fill("167");
      await pageInput.press("Enter");

      const page167 = viewer.locator('[data-page-number="167"]');
      await expect(pageInput).toHaveValue("167", { timeout: 15_000 });
      await expect(page167).toHaveAttribute("data-drawn", "true");
      expect(await darkPixels(page167.locator("canvas"))).toBeGreaterThan(0);

      const undrawnVisible = await window.evaluate(() => {
        const g = globalThis as unknown as {
          __jumpSamples?: { page: number; drawn: string }[];
          __stopJumpWatch?: () => void;
        };
        g.__stopJumpWatch?.();
        return (g.__jumpSamples ?? []).filter(
          (entry) => entry.page === 167 && entry.drawn !== "true",
        );
      });
      expect(undrawnVisible).toEqual([]);
      await saveStill(window, `4-4-page-167-${cfg.tag}`);

      // 4.2: Find in Document in the PDF viewer — visible Find button, ⌘F focuses it,
      // Enter / Shift+Enter step through matches, Esc closes and returns focus to the page.
      const findButton = window.getByTestId("pdf-find");
      await expect(findButton).toBeVisible();
      await pointAndClick(window, page167);
      await window.keyboard.press("ControlOrMeta+f");
      const findBar = window.getByTestId("pdf-find-bar");
      const findField = window.getByTestId("pdf-find-field");
      const findCount = window.getByTestId("pdf-find-count");
      await expect(findBar).toBeVisible();
      await expect(findField).toBeFocused();

      const expectMatchBelowFindBar = async () => {
        await expect
          .poll(async () => {
            const barBox = await findBar.boundingBox();
            const matchBox = await viewer.locator(".pdf-find-match--current").first().boundingBox();
            if (!barBox || !matchBox) return -1;
            return matchBox.y - (barBox.y + barBox.height);
          })
          .toBeGreaterThanOrEqual(8);
      };

      await findField.fill("tide alert");
      await expect(findCount).toContainText(cfg.lang === "zh-CN" ? "1 / 3" : "1 of 3", {
        timeout: 15_000,
      });
      await expect(viewer.locator(".pdf-find-match--current")).toHaveCount(1);
      await expectMatchBelowFindBar();
      await saveStill(window, `4-2-pdf-find-${cfg.tag}`);

      await window.keyboard.press("Enter");
      await expect(findCount).toContainText(cfg.lang === "zh-CN" ? "2 / 3" : "2 of 3");
      await expectMatchBelowFindBar();

      await window.keyboard.press("Enter");
      await expect(findCount).toContainText(cfg.lang === "zh-CN" ? "3 / 3" : "3 of 3");
      await expect(pageInput).toHaveValue("170");
      await expectMatchBelowFindBar();

      await window.keyboard.press("Shift+Enter");
      await expect(findCount).toContainText(cfg.lang === "zh-CN" ? "2 / 3" : "2 of 3");
      await expect(pageInput).toHaveValue("167");
      await expectMatchBelowFindBar();

      await window.keyboard.press("Escape");
      await expect(findBar).toBeHidden();
      await expect
        .poll(() =>
          window.evaluate(() => document.activeElement?.closest('[data-testid="viewer"]') !== null),
        )
        .toBe(true);
    } finally {
      await app.close();
    }
  });
}

test("new window puts focus on Home's first control: composer when AI is set up, first start action otherwise (12.1)", async () => {
  test.skip(
    process.platform === "win32",
    "The stand-in for Claude Code uses a POSIX shell script.",
  );
  test.setTimeout(120_000);

  // Case 1: No AI set up -> focus lands on the first start action (Add Documents...).
  for (const cfg of [
    { tag: "en-light-1300", lang: "en" as const, appearance: "light" as const, w: 1300, h: 780 },
    { tag: "zh-dark-900", lang: "zh-CN" as const, appearance: "dark" as const, w: 900, h: 720 },
  ]) {
    const dir = await createDataFolder();
    const { app, window: win1 } = await launchApp(dir, { extraEnv: NO_FOCUS });
    try {
      await setWindowSize(app, win1, cfg.w, cfg.h);
      await dismissChatSetup(win1);
      await setLanguage(win1, cfg.lang);
      await setAppearance(win1, cfg.appearance);
      await newMind(win1);
      await nameMind(win1, "First window");

      const win2 = await waitForAppWindow(app, () =>
        runCommand(win1, "window.new", cfg.lang === "zh-CN" ? "新建窗口" : "New Window"),
      );
      await setWindowSize(app, win2, cfg.w, cfg.h);
      await expect(win2.getByTestId("home")).toBeVisible();
      await expect(win2.getByTestId("home-add-files")).toBeFocused();
      await saveStill(win2, `12-1-new-window-no-ai-${cfg.tag}`);
    } finally {
      await app.close();
      await removeDataFolder(dir);
    }
  }

  // Case 2: AI set up (Claude Code connected) -> focus lands on Home's composer.
  await claudeCodeInHome(home);
  const { app, window: win1 } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: {
      ...NO_FOCUS,
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
    },
  });
  await acceptPlainTextKeys(win1);
  try {
    await setWindowSize(app, win1, 1300, 780);
    await dismissChatSetup(win1);
    await (await coreOf(win1)).evaluate(async (api, all) => {
      await api.setAgentsEnabled(true);
      await api.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [all],
        propose: true,
      });
    }, ALL_SHARED_ID);
    await newMind(win1);
    await nameMind(win1, "First window");

    const win2 = await waitForAppWindow(app, () => runCommand(win1, "window.new", "New Window"));
    await setWindowSize(app, win2, 1300, 780);
    await expect(win2.getByTestId("home")).toBeVisible();
    await expect(win2.getByTestId("home-ask-input")).toBeFocused();
    await saveStill(win2, "12-1-new-window-with-ai-en-light-1300");

    await setLanguage(win2, "zh-CN");
    await setAppearance(win2, "dark");
    const win3 = await waitForAppWindow(app, () => runCommand(win1, "window.new", "新建窗口"));
    await setWindowSize(app, win3, 900, 720);
    await expect(win3.getByTestId("home")).toBeVisible();
    await expect(win3.getByTestId("home-ask-input")).toBeFocused();
    await saveStill(win3, "12-1-new-window-with-ai-zh-dark-900");
  } finally {
    await app.close();
  }
});

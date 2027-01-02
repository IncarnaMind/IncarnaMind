import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import { allItem, allPage, documentsInAll, openAll, showAllAs } from "./all";
import {
  addDocuments,
  controlReads,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  removeDataFolder,
  secondWindow,
  setLanguage,
  setWindowSize,
} from "./app";
import { type InputToPaint, measureInputToPaint, type VisibleCheck } from "./frameBudget";

/*
 * #231: Library changes (rename, move, delete, restore, undo) show at once without waiting for
 * the core, roll back with one plain in-place problem line when the core refuses, and stay in
 * sync across two windows without flickering back while in flight.
 * Set INCARNAMIND_SCREENSHOTS to capture the four in-place problem stills (EN/zh-CN, light/dark,
 * 1,100 px).
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const DOC_COUNT = 2000;
const ARRIVING_COUNT = 200;
const TURNS = 6;
const RESTORE_TURNS = 3;
const BUDGET_MS = 100;

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

async function setAppearance(window: Page, theme: "light" | "dark"): Promise<void> {
  await window.evaluate(async (appearance) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance } });
  }, theme);
  await expect(window.locator("html")).toHaveAttribute("data-theme", theme);
  await motionSettled(window);
}

async function saveStill(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

const rowSelector = (key: string) => `[data-testid="all-page"] [data-item="${key}"]`;

async function documentRow(window: Page, index: number): Promise<{ key: string; row: Locator }> {
  const row = documentsInAll(window).nth(index);
  await expect(row).toBeVisible();
  const key = (await row.getAttribute("data-item")) ?? "";
  return { key, row: allPage(window).locator(`[data-item="${key}"]`) };
}

test("2,000-Document Library mutations show within 100 ms p95 while 200 files are being read", async () => {
  test.setTimeout(300_000);
  const archive = join(sources, "Archive");
  const incoming = join(sources, "Incoming");
  await mkdir(archive);
  await mkdir(incoming);

  const paths = await Promise.all(
    Array.from({ length: DOC_COUNT }, async (_, index) => {
      const path = join(archive, `Report ${String(index + 1).padStart(4, "0")}.txt`);
      await writeFile(path, `Report ${index + 1}. The harbour handled ${index * 7} tonnes.\n`);
      return path;
    }),
  );
  const arrivingPaths = await Promise.all(
    Array.from({ length: ARRIVING_COUNT }, async (_, index) => {
      const pdf = index % 5 === 0;
      const path = join(
        incoming,
        `Arriving ${String(index + 1).padStart(3, "0")}.${pdf ? "pdf" : "txt"}`,
      );
      await writeFile(
        path,
        pdf
          ? buildPdf([{ lines: [`Arriving ${index + 1}`, "The harbour logged the tides."] }])
          : `Arriving ${index + 1}. Cargo manifest entry ${index * 11}.\n`,
      );
      return path;
    }),
  );

  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await (await coreOf(window)).evaluate(async (core) => {
      await core.createLibraryGroup({ name: "Finance", description: "Reports" });
      await core.createLibraryGroup({ name: "Research", description: "Studies" });
    });
    await window.evaluate(async (files) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.addDocuments(files);
    }, paths);
    await expect
      .poll(
        () =>
          window.evaluate(
            async () =>
              (
                await (
                  globalThis as unknown as { incarnamind: CoreBridge }
                ).incarnamind.listDocuments()
              ).filter((each) => each.status === "ready").length,
          ),
        { timeout: 240_000, intervals: [1000] },
      )
      .toBe(DOC_COUNT);

    await openAll(window);
    await showAllAs(window, "list");
    await expect(documentsInAll(window).first()).toBeVisible();

    // Queue 200 incoming files so the core is actively reading/indexing them while we mutate.
    await window.evaluate(async (files) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.addDocuments(files);
    }, arrivingPaths);
    await expect(documentsInAll(window).first()).toBeVisible();

    const folders = ["Finance", "Research"];
    const byAction = {
      open: [] as InputToPaint[],
      rename: [] as InputToPaint[],
      renameLive: [] as InputToPaint[],
      move: [] as InputToPaint[],
      delete: [] as InputToPaint[],
      undo: [] as InputToPaint[],
      restore: [] as InputToPaint[],
    };
    /** Measures a change while the core's answer to it is held: it can't show by waiting for it. */
    const whileHeld = async (
      action: keyof typeof byAction,
      channel: string,
      act: () => Promise<void>,
      shows: VisibleCheck,
    ) => {
      await controlReads(app, channel, { hold: 1 });
      byAction[action].push(await measureInputToPaint(window, act, shows));
      await expect.poll(() => controlReads(app, channel, {})).toBe(1);
      await controlReads(app, channel, { settle: "resolve" });
    };

    for (let turn = 0; turn < TURNS; turn++) {
      const { key, row } = await documentRow(window, turn + 2);

      byAction.open.push(
        await measureInputToPaint(window, () => row.getByTestId("all-open").click(), {
          selector: '[data-testid="viewer"]',
          count: "some",
        }),
      );
      await window.keyboard.press("ControlOrMeta+w");
      await expect(allPage(window)).toBeVisible();

      const renamed = `Harbour ${turn + 1} ${Date.now() % 10000}`;
      await row.locator("[data-row-main]").focus();
      await window.keyboard.press("F2");
      const field = window.getByTestId("all-rename");
      await expect(field).toBeFocused();
      await field.fill(renamed);
      await whileHeld("rename", "core:renameDocument", () => window.keyboard.press("Enter"), {
        selector: `${rowSelector(key)} [data-testid="all-open"]`,
        count: 1,
        text: renamed,
      });

      const targetFolder = folders[turn % folders.length] as string;
      await row.locator("[data-row-main]").focus();
      await window.keyboard.press("Shift+ControlOrMeta+m");
      const picker = window.getByTestId("move-to-picker");
      await expect(picker).toBeVisible();
      const folderOption = picker.getByTestId("move-to-option").filter({ hasText: targetFolder });
      await whileHeld("move", "core:moveToFolder", () => folderOption.first().click(), {
        selector: `${rowSelector(key)} [data-testid="all-folder"]`,
        count: 1,
        text: targetFolder,
      });

      await row.locator("[data-row-main]").focus();
      await whileHeld(
        "delete",
        "core:deleteDocuments",
        () => window.keyboard.press("ControlOrMeta+Backspace"),
        { selector: rowSelector(key), count: 0 },
      );
      await whileHeld("undo", "core:restore", () => window.keyboard.press("ControlOrMeta+z"), {
        selector: rowSelector(key),
        count: 1,
      });
    }

    // Unheld renames: the core replies at once and background refreshes run beside the paint.
    for (let turn = 0; turn < 4; turn++) {
      const { key, row } = await documentRow(window, turn + 2);
      const renamed = `Live ${turn + 1} ${Date.now() % 10000}`;
      await row.locator("[data-row-main]").focus();
      await window.keyboard.press("F2");
      const field = window.getByTestId("all-rename");
      await expect(field).toBeFocused();
      await field.fill(renamed);
      byAction.renameLive.push(
        await measureInputToPaint(window, () => window.keyboard.press("Enter"), {
          selector: `${rowSelector(key)} [data-testid="all-open"]`,
          count: 1,
          text: renamed,
        }),
      );
    }

    const { key: delKey, row: delRow } = await documentRow(window, 1);
    const delName = (await delRow.getByTestId("all-open").textContent()) ?? "";
    await delRow.locator("[data-row-main]").focus();
    await window.keyboard.press("ControlOrMeta+Backspace");
    await expect(allPage(window).locator(`[data-item="${delKey}"]`)).toHaveCount(0);
    const deletedSection = window.getByTestId("recently-deleted");
    await deletedSection.scrollIntoViewIfNeeded();
    await deletedSection.getByTestId("deleted-heading").click();
    const deletedRow = deletedSection
      .getByTestId("deleted-item")
      .filter({ hasText: delName })
      .first();
    const deletedItem = '[data-testid="recently-deleted"] [data-testid="deleted-item"]';
    for (let turn = 0; turn < RESTORE_TURNS; turn++) {
      await expect(deletedRow).toBeVisible();
      await whileHeld(
        "restore",
        "core:restore",
        () => deletedRow.getByTestId("deleted-restore").click(),
        { selector: deletedItem, count: 0 },
      );
      await whileHeld("undo", "core:deleteAgain", () => window.keyboard.press("ControlOrMeta+z"), {
        selector: deletedItem,
        count: 1,
      });
    }

    const summary = Object.entries(byAction).map(([action, took]) => {
      const of = (read: (each: InputToPaint) => number) => {
        const ms = took.map(read);
        return `p50=${percentile(ms, 50).toFixed(1)} p95=${percentile(ms, 95).toFixed(1)}`;
      };
      return `${action}: own work ${of((each) => each.cpuMs)}, clock ${of((each) => each.wallMs)}`;
    });
    const p95 = percentile(
      Object.values(byAction).flatMap((took) => took.map((each) => each.cpuMs)),
      95,
    );
    console.log(
      `[libraryMutations 2000-doc, ms] ${summary.join(" | ")} | p95 of all own work=${p95.toFixed(1)}`,
    );

    expect(p95, "the page's own work from input to painted change, p95").toBeLessThanOrEqual(
      BUDGET_MS,
    );
    // A wait built into an action shows in every turn; one a busy runner adds doesn't.
    for (const [action, took] of Object.entries(byAction)) {
      const limit = action === "renameLive" ? 75 : BUDGET_MS;
      expect(
        Math.min(...took.map((each) => each.wallMs)),
        `${action}, input to painted change by the clock, in its quickest turn`,
      ).toBeLessThanOrEqual(limit);
    }
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    await expect(window.getByTestId("action-problem")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("refused rename, move, delete and restore roll back cleanly and show one in-place problem line (not corner notice)", async () => {
  const path = join(sources, "Tides.txt");
  await writeFile(path, "Spring tides happen at new moon and at full moon.\n");
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await (await coreOf(window)).evaluate((core) =>
      core.createLibraryGroup({ name: "Finance", description: "Reports" }),
    );
    await addDocuments(window, [path]);
    await openAll(window);
    await showAllAs(window, "list");
    const row = allItem(window, "Tides");
    await expect(row).toBeVisible();

    // 1. Refused rename (name > 500 chars): rolls back to "Tides", shows inline problem in All.
    await row.getByTestId("all-open").focus();
    await window.keyboard.press("F2");
    await allPage(window).getByTestId("all-rename").fill("x".repeat(501));
    await window.keyboard.press("Enter");

    const problem = allPage(window).getByTestId("action-problem");
    await expect(problem).toHaveCount(1);
    await expect(problem.getByTestId("action-problem-message")).toContainText("500");
    await expect(problem.getByTestId("action-problem-action")).toHaveText("Dismiss");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    await expect(row.getByTestId("all-open")).toHaveText("Tides");

    // Capture the 4 stills (EN light, EN dark, zh-CN light, zh-CN dark) at 1,100 px.
    await setAppearance(window, "light");
    await saveStill(window, "problem-in-place-en-light-1100");
    await setAppearance(window, "dark");
    await saveStill(window, "problem-in-place-en-dark-1100");
    await setLanguage(window, "zh-CN");
    await expect(problem.getByTestId("action-problem-message")).toContainText("500");
    await expect(problem.getByTestId("action-problem-action")).toHaveText("关闭");
    await setAppearance(window, "light");
    await saveStill(window, "problem-in-place-zh-light-1100");
    await setAppearance(window, "dark");
    await saveStill(window, "problem-in-place-zh-dark-1100");

    // Restore English + light and dismiss with Esc.
    await setLanguage(window, "en");
    await setAppearance(window, "light");
    await window.keyboard.press("Escape");
    await expect(problem).toHaveCount(0);

    // 2. Refused move: rolls back folder label, shows "Try again" in place; clicking Try again succeeds.
    await controlReads(app, "core:moveToFolder", { failNext: 1 });
    await row.getByTestId("all-open").focus();
    await window.keyboard.press("Shift+ControlOrMeta+m");
    const picker = window.getByTestId("move-to-picker");
    await expect(picker).toBeVisible();
    await picker.getByTestId("move-to-option").filter({ hasText: "Finance" }).first().click();

    await expect(problem).toHaveCount(1);
    await expect(problem.getByTestId("action-problem-action")).toHaveText("Try again");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    await expect(row.getByTestId("all-folder")).not.toContainText("Finance");

    await problem.getByTestId("action-problem-action").click();
    await expect(problem).toHaveCount(0);
    await expect(row.getByTestId("all-folder")).toContainText("Finance");

    // 3. Refused delete: Document returns to All, inline problem line appears, zero corner notice.
    await controlReads(app, "core:deleteDocuments", { failNext: 1 });
    await row.getByTestId("all-open").focus();
    await window.keyboard.press("ControlOrMeta+Backspace");
    await expect(problem).toHaveCount(1);
    await expect(problem.getByTestId("action-problem-action")).toHaveText("Try again");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    await expect(row).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(problem).toHaveCount(0);

    // 4. Refused restore: delete for real, open Recently deleted, force restore refusal ->
    // item returns to Recently deleted and problem shows right inside Recently deleted.
    await row.getByTestId("all-open").focus();
    await window.keyboard.press("ControlOrMeta+Backspace");
    await expect(allItem(window, "Tides")).toHaveCount(0);
    const deletedSection = window.getByTestId("recently-deleted");
    await deletedSection.getByTestId("deleted-heading").click();
    const deletedRow = deletedSection
      .getByTestId("deleted-item")
      .filter({ hasText: "Tides" })
      .first();
    await expect(deletedRow).toBeVisible();

    await controlReads(app, "core:restore", { failNext: 1 });
    await deletedRow.getByTestId("deleted-restore").click();
    const deletedProblem = deletedSection.getByTestId("action-problem");
    await expect(deletedProblem).toHaveCount(1);
    await expect(deletedProblem.getByTestId("action-problem-action")).toHaveText("Try again");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    await expect(deletedRow).toBeVisible();

    // Clicking Try again restores it cleanly.
    await deletedProblem.getByTestId("action-problem-action").click();
    await expect(deletedProblem).toHaveCount(0);
    await expect(allItem(window, "Tides")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("two windows: optimistic change stays steady in window 1 while in flight and syncs to window 2 once confirmed", async () => {
  const path = join(sources, "Harbour.txt");
  await writeFile(path, "Low tide at 06:00 and high tide at 12:15.\n");
  const { app, window: first } = await launchApp(dataDir);
  try {
    await setWindowSize(app, first, 1100, 700);
    await dismissChatSetup(first);
    await addDocuments(first, [path]);
    await openAll(first);
    await showAllAs(first, "list");
    await expect(allItem(first, "Harbour")).toBeVisible();

    const second = await secondWindow(app);
    await openAll(second);
    await showAllAs(second, "list");
    await expect(allItem(second, "Harbour")).toBeVisible();

    // Hold rename in flight: window 1 shows the new name immediately while window 2 still has old.
    await controlReads(app, "core:renameDocument", { hold: 1 });
    await allItem(first, "Harbour").getByTestId("all-open").focus();
    await first.keyboard.press("F2");
    await allPage(first).getByTestId("all-rename").fill("Estuary");
    await first.keyboard.press("Enter");

    await expect(allItem(first, "Estuary")).toHaveCount(1);
    await expect(allItem(second, "Harbour")).toHaveCount(1);

    // Release rename: window 1 stays steady (no duplicate, no flicker) and window 2 updates.
    await controlReads(app, "core:renameDocument", { settle: "resolve" });
    await expect(allItem(second, "Estuary")).toHaveCount(1);
    await expect(allItem(first, "Estuary")).toHaveCount(1);
    await expect(documentsInAll(first)).toHaveCount(1);
    await expect(documentsInAll(second)).toHaveCount(1);

    // Delete in window 1 removes immediately in window 1 and syncs to window 2; Undo brings back in both.
    await allItem(first, "Estuary").getByTestId("all-open").focus();
    await first.keyboard.press("ControlOrMeta+Backspace");
    await expect(allItem(first, "Estuary")).toHaveCount(0);
    await expect(allItem(second, "Estuary")).toHaveCount(0);

    await first.keyboard.press("ControlOrMeta+z");
    await expect(allItem(first, "Estuary")).toHaveCount(1);
    await expect(allItem(second, "Estuary")).toHaveCount(1);
  } finally {
    await app.close();
  }
});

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

interface InputSample {
  type: string;
  at: number;
  phase: string;
}

interface TimerState {
  phase: string;
  mark: number;
  doneAt: number;
  inputs: InputSample[];
}

async function installInPageTimer(window: Page): Promise<void> {
  await window.evaluate(() => {
    const holder = globalThis as unknown as { libMutTimer?: TimerState };
    if (holder.libMutTimer) return;
    const state: TimerState = { phase: "setup", mark: 0, doneAt: 0, inputs: [] };
    holder.libMutTimer = state;
    const MODIFIERS = new Set(["Control", "Meta", "Shift", "Alt"]);
    globalThis.addEventListener(
      "keydown",
      (event) => {
        if (MODIFIERS.has(event.key)) return;
        state.inputs.push({ type: "keydown", at: event.timeStamp, phase: state.phase });
      },
      { capture: true, passive: true },
    );
    globalThis.addEventListener(
      "pointerdown",
      (event) => {
        state.inputs.push({ type: "pointerdown", at: event.timeStamp, phase: state.phase });
      },
      { capture: true, passive: true },
    );
  });
}

type VisibleCheck = { selector: string; count: number | "some"; text?: string };

/** Measures in-page from input event timestamp to the painted frame where `check` first holds. */
async function measureVisibleChange(
  window: Page,
  phase: string,
  act: () => Promise<void>,
  check: VisibleCheck,
): Promise<number> {
  await window.evaluate(
    ({ phase, selector, count, text }) => {
      const state = (globalThis as unknown as { libMutTimer: TimerState }).libMutTimer;
      state.phase = phase;
      const mark = performance.now();
      state.mark = mark;
      state.doneAt = 0;
      const holds = () => {
        const found = [...document.querySelectorAll(selector)].filter((each) =>
          (each.textContent ?? "").includes(text),
        ).length;
        return count === "some" ? found > 0 : found === count;
      };
      const frame = () => {
        if (state.mark !== mark || performance.now() - mark > 30_000) return;
        const begun = state.inputs.some((each) => each.phase === phase && each.at >= mark);
        if (!begun || !holds()) {
          requestAnimationFrame(frame);
          return;
        }
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          if (state.mark === mark) state.doneAt = performance.now();
        };
        channel.port2.postMessage(0);
      };
      requestAnimationFrame(frame);
    },
    { phase, ...check, text: check.text ?? "" },
  );
  await act();
  await window.waitForFunction(
    () => (globalThis as unknown as { libMutTimer: TimerState }).libMutTimer.doneAt > 0,
    undefined,
    { polling: "raf", timeout: 30_000 },
  );
  const { inputs, mark, doneAt } = await window.evaluate(
    () => (globalThis as unknown as { libMutTimer: TimerState }).libMutTimer,
  );
  const trigger = inputs.find((each) => each.phase === phase && each.at >= mark);
  if (!trigger) throw new Error(`No input recorded for ${phase}.`);
  return Math.max(0, doneAt - trigger.at);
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
    await installInPageTimer(window);

    // Queue 200 incoming files so the core is actively reading/indexing them while we mutate.
    await window.evaluate(async (files) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.addDocuments(files);
    }, arrivingPaths);
    await expect(documentsInAll(window).first()).toBeVisible();

    const folders = ["Finance", "Research"];
    const byAction = {
      open: [] as number[],
      rename: [] as number[],
      move: [] as number[],
      delete: [] as number[],
      undo: [] as number[],
      restore: [] as number[],
    };

    for (let turn = 0; turn < TURNS; turn++) {
      const { key, row } = await documentRow(window, turn + 2);

      // 0. Open Document viewer and return to All
      byAction.open.push(
        await measureVisibleChange(
          window,
          `open-${turn}`,
          () => row.getByTestId("all-open").click(),
          {
            selector: '[data-testid="viewer"]',
            count: "some",
          },
        ),
      );
      await window.keyboard.press("ControlOrMeta+w");
      await expect(allPage(window)).toBeVisible();

      // 1. Rename
      const renamed = `Harbour ${turn + 1} ${Date.now() % 10000}`;
      await row.locator("[data-row-main]").focus();
      await window.keyboard.press("F2");
      const field = window.getByTestId("all-rename");
      await expect(field).toBeFocused();
      await field.fill(renamed);
      byAction.rename.push(
        await measureVisibleChange(window, `rename-${turn}`, () => window.keyboard.press("Enter"), {
          selector: `${rowSelector(key)} [data-testid="all-open"]`,
          count: 1,
          text: renamed,
        }),
      );

      // 2. Move
      const targetFolder = folders[turn % folders.length] as string;
      await row.locator("[data-row-main]").focus();
      await window.keyboard.press("Shift+ControlOrMeta+m");
      const picker = window.getByTestId("move-to-picker");
      await expect(picker).toBeVisible();
      byAction.move.push(
        await measureVisibleChange(
          window,
          `move-${turn}`,
          () =>
            picker.getByTestId("move-to-option").filter({ hasText: targetFolder }).first().click(),
          {
            selector: `${rowSelector(key)} [data-testid="all-folder"]`,
            count: 1,
            text: targetFolder,
          },
        ),
      );

      // 3. Delete
      await row.locator("[data-row-main]").focus();
      byAction.delete.push(
        await measureVisibleChange(
          window,
          `delete-${turn}`,
          () => window.keyboard.press("ControlOrMeta+Backspace"),
          { selector: rowSelector(key), count: 0 },
        ),
      );

      // 4. Undo delete
      byAction.undo.push(
        await measureVisibleChange(
          window,
          `undo-${turn}`,
          () => window.keyboard.press("ControlOrMeta+z"),
          { selector: rowSelector(key), count: 1 },
        ),
      );
    }

    // 5. Restore from Recently deleted + Undo restore (2 turns)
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
    await expect(deletedRow).toBeVisible();

    byAction.restore.push(
      await measureVisibleChange(
        window,
        "restore-0",
        () => deletedRow.getByTestId("deleted-restore").click(),
        { selector: '[data-testid="recently-deleted"] [data-testid="deleted-item"]', count: 0 },
      ),
    );
    byAction.undo.push(
      await measureVisibleChange(
        window,
        "undo-restore-0",
        () => window.keyboard.press("ControlOrMeta+z"),
        { selector: '[data-testid="recently-deleted"] [data-testid="deleted-item"]', count: 1 },
      ),
    );

    const allSamples = Object.values(byAction).flat();
    const overallP95 = percentile(allSamples, 95);
    const summary = Object.entries(byAction)
      .map(
        ([kind, ms]) =>
          `${kind}: p50=${percentile(ms, 50).toFixed(1)}ms p95=${percentile(ms, 95).toFixed(1)}ms max=${Math.max(...ms).toFixed(1)}ms`,
      )
      .join(" | ");
    console.log(`[libraryMutations 2000-doc] ${summary} | overall p95=${overallP95.toFixed(1)}ms`);

    expect(overallP95).toBeLessThanOrEqual(100);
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

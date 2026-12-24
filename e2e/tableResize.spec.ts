import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor, JSONContent } from "@tiptap/core";
import type { CoreBridge } from "../src/core";
import type { Language } from "../src/core/language";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import { wordFile } from "../tests/helpers/word";
import { allItems, openAll } from "./all";
import {
  addDocuments,
  afterEditorFocus,
  checkNote,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  importWordFile,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  runCommandNamed,
  setLanguage,
  setWindowSize,
  slideSelect,
} from "./app";
import { measureFrameCpu } from "./frameBudget";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * Resizing tables and pictures by hand (#4045):
 * - Hover column edge (col-resize cursor + guide), drag interior border (trades width, table keeps
 *   width), drag outer right edge (changes last column & table width), double-click edge (fits
 *   column to content), min column width & max page text width caps.
 * - Lower-right corner handle on hover scales whole table keeping column shares.
 * - Row lower edge (row-resize cursor) dragged to set minimum height (atLeast); double-click resets.
 * - Table menu: Fit to content, Fit to page width, Make columns equal, Table size… (exact typing in
 *   region units); Picture size… exact typing with proportion lock & text-width clamp.
 * - Undo/redo one step per drag, restart persistence, Word round trip both ways + dragging imported
 *   Word table, merged cells, table in a list item, table in a Note tab, narrow-window sideways
 *   scroll, check marks/comments/Citations anchored during drag, and 300-row drag smoothness (<50ms).
 * Set INCARNAMIND_SCREENSHOTS to a folder to capture full-window light/dark en/zh-CN stills.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

let dataDir: string;
let sources: string;
let home: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  home = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
  await removeDataFolder(scenarioDir);
});

async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(
    (theme) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        device: { appearance: theme },
      }),
    appearance,
  );
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

async function shot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`), animations: "disabled" });
}

async function captureLightDark(
  window: Page,
  name: string,
  language: Language,
  restore?: () => Promise<void>,
): Promise<void> {
  if (!SCREENSHOTS) return;
  await setAppearance(window, "light");
  if (restore) await restore();
  await shot(window, `${name}-${language}-light`);
  await setAppearance(window, "dark");
  if (restore) await restore();
  await shot(window, `${name}-${language}-dark`);
  await setAppearance(window, "light");
}

async function pasteSamplePng(window: Page, width = 360, height = 140): Promise<void> {
  await window.evaluate(
    async ({ w, h }) => {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("No canvas context");
      ctx.fillStyle = "#e8eef5";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#2b4263";
      ctx.fillRect(20, 72, Math.round(w * 0.5), 36);
      ctx.fillStyle = "#334155";
      ctx.font = "15px system-ui, sans-serif";
      ctx.fillText("Harbour gauge 4.2 mm/yr", 20, 40);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("PNG creation failed");
      const editor = document.querySelector('[data-testid="mind-editor"]');
      if (!editor) throw new Error("No editor");
      const data = new DataTransfer();
      data.items.add(new File([blob], "gauge.png", { type: "image/png" }));
      editor.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    },
    { w: width, h: height },
  );
}

const columnWidthsOf = (table: Locator) =>
  table.evaluate((el) => {
    const firstRow = el.querySelector("tr");
    if (!firstRow) return [] as number[];
    return Array.from(firstRow.children, (cell) => cell.getBoundingClientRect().width);
  });

const tableBoxOf = (table: Locator) =>
  table.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
  });

const rowHeightOf = (table: Locator, rowIndex: number) =>
  table
    .locator("tr")
    .nth(rowIndex)
    .evaluate((el) => el.getBoundingClientRect().height);

const cellBoxOf = (table: Locator, rowIndex: number, colIndex: number) =>
  table
    .locator("tr")
    .nth(rowIndex)
    .locator("th, td")
    .nth(colIndex)
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    });

async function setMindJson(window: Page, content: JSONContent[]): Promise<string> {
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await expect(editor).toBeVisible();
  await editor.evaluate(
    (dom, doc) => {
      (dom as unknown as { editor: Editor }).editor.commands.setContent(doc);
    },
    { type: "doc", content } as JSONContent,
  );
  const core = await coreOf(window);
  return core.evaluate(async (c) => (await c.listMinds())[0]?.id ?? "");
}

const at = (values: readonly number[], index: number): number => values[index] ?? 0;

const COPY = {
  en: {
    slash: "/table",
    cells: [
      "Station",
      "Rise (mm/yr)",
      "Observation notes on the pier",
      "Harbour",
      "4.2",
      "Recorded every morning at high tide",
      "Estuary",
      "3.8",
      "Checked against the southern buoy",
    ],
    fitToContent: "Fit to content",
    fitToPage: "Fit to page width",
    equalColumns: "Make columns equal",
    tableSize: "Table size…",
  },
  "zh-CN": {
    slash: "/表格",
    cells: [
      "站点",
      "上升（毫米/年）",
      "码头观测备注记录",
      "港口",
      "4.2",
      "每天高潮位定时记录一次",
      "河口",
      "3.8",
      "与南侧浮标数据核对一致",
    ],
    fitToContent: "根据内容调整",
    fitToPage: "适应页面宽度",
    equalColumns: "平均分布各列",
    tableSize: "表格尺寸…",
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`tables and pictures resize by hand, menu and keyboard, undo in one step and persist across restart (${language})`, async () => {
    const words = COPY[language];
    const first = await launchApp(dataDir, { home });
    const { app, window } = first;
    await assertNoBuiltInChatModel(window);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1320, 820);
    await newMind(window);

    const editor = window.getByTestId("mind-editor");
    await pointAndClick(window, editor);
    await window.keyboard.type(words.slash);
    await expect(window.getByTestId("slash-item-table")).toHaveAttribute("aria-selected", "true");
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("table-grid-picker")).toBeVisible();
    await window.keyboard.press("Enter");

    const table = editor.locator("table").first();
    await expect(table.locator("tr")).toHaveCount(3);
    for (const [i, text] of words.cells.entries()) {
      if (i > 0) await window.keyboard.press("Tab");
      await window.keyboard.type(text);
    }

    // Rest state screenshot (light & dark).
    await captureLightDark(window, "table-resize-rest", language);

    // 1. Hover interior column edge -> col-resize cursor, guide line, corner handle.
    const initialWidths = await columnWidthsOf(table);
    const initialTable = await tableBoxOf(table);
    const c0 = await cellBoxOf(table, 0, 0);
    await window.mouse.move(c0.right, c0.top + c0.height / 2);
    await expect(editor).toHaveAttribute("data-table-resize-cursor", "col");
    await expect(window.getByTestId("table-resize-guide")).toBeVisible();
    await expect(window.getByTestId("table-resize-corner")).toBeVisible();
    await captureLightDark(window, "table-resize-hover", language, async () => {
      const box = await cellBoxOf(table, 0, 0);
      await window.mouse.move(box.right, box.top + box.height / 2);
      await expect(window.getByTestId("table-resize-guide")).toBeVisible();
    });

    // 2. Drag interior border +64px: col 0 widens, col 1 narrows by ~64px, total table width stays unchanged.
    const hoverBox = await cellBoxOf(table, 0, 0);
    await window.mouse.move(hoverBox.right, hoverBox.top + hoverBox.height / 2);
    await window.mouse.down();
    await window.mouse.move(hoverBox.right + 64, hoverBox.top + hoverBox.height / 2, { steps: 8 });
    await expect(window.getByTestId("table-resize-badge")).toBeVisible();
    await shot(window, `table-resize-dragging-${language}-light`);
    if (SCREENSHOTS) {
      await setAppearance(window, "dark");
      await shot(window, `table-resize-dragging-${language}-dark`);
      await setAppearance(window, "light");
    }
    await window.mouse.up();
    await expect(window.getByTestId("table-resize-badge")).toHaveCount(0);

    const afterInterior = await columnWidthsOf(table);
    const afterInteriorTable = await tableBoxOf(table);
    expect(at(afterInterior, 0) - at(initialWidths, 0)).toBeGreaterThan(50);
    expect(at(initialWidths, 1) - at(afterInterior, 1)).toBeGreaterThan(50);
    expect(Math.abs(afterInteriorTable.width - initialTable.width)).toBeLessThan(3);

    // Undo restores in ONE step; Redo re-applies in ONE step.
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => Math.abs(at(await columnWidthsOf(table), 0) - at(initialWidths, 0)))
      .toBeLessThan(3);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect
      .poll(async () => Math.abs(at(await columnWidthsOf(table), 0) - at(afterInterior, 0)))
      .toBeLessThan(3);

    // 3. Drag outer right edge inward (-80px): last column shrinks and total table width shrinks.
    const lastCell = await cellBoxOf(table, 0, 2);
    const beforeOuter = await columnWidthsOf(table);
    const beforeOuterTotal = (await tableBoxOf(table)).width;
    await window.mouse.move(lastCell.right, lastCell.top + lastCell.height / 2);
    await expect(editor).toHaveAttribute("data-table-resize-cursor", "col");
    await window.mouse.down();
    await window.mouse.move(lastCell.right - 80, lastCell.top + lastCell.height / 2, { steps: 6 });
    await window.mouse.up();
    const afterOuter = await columnWidthsOf(table);
    const afterOuterTotal = (await tableBoxOf(table)).width;
    expect(at(beforeOuter, 2) - at(afterOuter, 2)).toBeGreaterThan(60);
    expect(beforeOuterTotal - afterOuterTotal).toBeGreaterThan(60);
    expect(Math.abs(at(afterOuter, 0) - at(beforeOuter, 0))).toBeLessThan(3);

    // 4. Drag outer right edge far past page text width: caps at page text width (exportWidth).
    const maxAllowed = await window
      .locator(".mind-editor-frame")
      .first()
      .evaluate((el) => Number(el.getAttribute("data-export-width")) || 602);
    const lastCell2 = await cellBoxOf(table, 0, 2);
    await window.mouse.move(lastCell2.right, lastCell2.top + lastCell2.height / 2);
    await window.mouse.down();
    await window.mouse.move(lastCell2.right + 400, lastCell2.top + lastCell2.height / 2, {
      steps: 8,
    });
    await window.mouse.up();
    expect((await tableBoxOf(table)).width).toBeLessThanOrEqual(maxAllowed + 2);

    // 5. Minimum column width cap: dragging col 0 far left never collapses below one char + padding.
    const col0Edge = await cellBoxOf(table, 0, 0);
    await window.mouse.move(col0Edge.right, col0Edge.top + col0Edge.height / 2);
    await window.mouse.down();
    await window.mouse.move(col0Edge.left - 80, col0Edge.top + col0Edge.height / 2, { steps: 6 });
    await window.mouse.up();
    const afterMin = await columnWidthsOf(table);
    expect(at(afterMin, 0)).toBeGreaterThanOrEqual(24);
    expect(at(afterMin, 0)).toBeLessThan(70);

    // 6. Double-click column 0 edge fits column 0 to its content.
    const narrowCol0 = await cellBoxOf(table, 0, 0);
    await window.mouse.dblclick(narrowCol0.right, narrowCol0.top + narrowCol0.height / 2);
    await expect
      .poll(async () => at(await columnWidthsOf(table), 0))
      .toBeGreaterThan(at(afterMin, 0) + 10);

    // 7. Lower-right corner handle scales whole table keeping column shares.
    const beforeCorner = await columnWidthsOf(table);
    const beforeCornerTotal = beforeCorner.reduce((a, b) => a + b, 0);
    const sharesBefore = beforeCorner.map((w) => w / beforeCornerTotal);
    const someCell = await cellBoxOf(table, 1, 1);
    await window.mouse.move(someCell.left + 10, someCell.top + 10);
    const corner = window.getByTestId("table-resize-corner");
    await expect(corner).toBeVisible();
    const cornerBox = await corner.boundingBox();
    if (!cornerBox) throw new Error("Missing table-resize-corner");
    await window.mouse.move(cornerBox.x + cornerBox.width / 2, cornerBox.y + cornerBox.height / 2);
    await window.mouse.down();
    await window.mouse.move(
      cornerBox.x + cornerBox.width / 2 - 120,
      cornerBox.y + cornerBox.height / 2,
      { steps: 8 },
    );
    await window.mouse.up();
    const afterCorner = await columnWidthsOf(table);
    const afterCornerTotal = afterCorner.reduce((a, b) => a + b, 0);
    expect(beforeCornerTotal - afterCornerTotal).toBeGreaterThan(90);
    const sharesAfter = afterCorner.map((w) => w / afterCornerTotal);
    for (let i = 0; i < sharesBefore.length; i++) {
      expect(Math.abs(at(sharesAfter, i) - at(sharesBefore, i))).toBeLessThan(0.05);
    }

    // 8. Row lower edge drag sets minimum height (atLeast); double-click resets to auto.
    const r0Before = await rowHeightOf(table, 0);
    const r0Cell = await cellBoxOf(table, 0, 0);
    await window.mouse.move(r0Cell.left + 20, r0Cell.bottom);
    await expect(editor).toHaveAttribute("data-table-resize-cursor", "row");
    await window.mouse.down();
    await window.mouse.move(r0Cell.left + 20, r0Cell.bottom + 44, { steps: 6 });
    await window.mouse.up();
    const r0After = await rowHeightOf(table, 0);
    expect(r0After - r0Before).toBeGreaterThan(34);
    const r0TallCell = await cellBoxOf(table, 0, 0);
    await window.mouse.dblclick(r0TallCell.left + 20, r0TallCell.bottom);
    await expect.poll(() => rowHeightOf(table, 0)).toBeLessThan(r0After - 20);
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => rowHeightOf(table, 0)).toBeGreaterThan(r0Before + 30);

    // 9. Table menu: Make columns equal, Fit to content, Fit to page width, Table size…
    const openTableMenu = async () => {
      await pointAndClick(window, table.locator("th").first());
      const btn = window.getByTestId("table-menu");
      await expect(btn).toBeVisible();
      await pointAndClick(window, btn);
      await expect(window.getByTestId("table-actions")).toBeVisible();
    };
    const menu = window.getByTestId("table-actions");
    await openTableMenu();
    await expect(menu.getByTestId("table.fitToContent")).toContainText(words.fitToContent);
    await expect(menu.getByTestId("table.fitToPage")).toContainText(words.fitToPage);
    await expect(menu.getByTestId("table.equalColumns")).toContainText(words.equalColumns);
    await expect(menu.getByTestId("table.size")).toContainText(words.tableSize);

    const expectWidths = async (expected: number[]) => {
      await expect
        .poll(async () => {
          const actual = await columnWidthsOf(table);
          return Math.max(...actual.map((width, i) => Math.abs(width - at(expected, i))));
        })
        .toBeLessThan(3);
    };
    const beforeEqual = await columnWidthsOf(table);
    await pointAndClick(window, menu.getByTestId("table.equalColumns"));
    const equalW = await columnWidthsOf(table);
    expect(Math.max(...equalW) - Math.min(...equalW)).toBeLessThan(3);
    await window.keyboard.press("ControlOrMeta+z");
    await expectWidths(beforeEqual);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expectWidths(equalW);

    await openTableMenu();
    await pointAndClick(window, menu.getByTestId("table.fitToPage"));
    expect((await tableBoxOf(table)).width).toBeGreaterThan(maxAllowed - 10);
    const pageWidths = await columnWidthsOf(table);
    await window.keyboard.press("ControlOrMeta+z");
    await expectWidths(equalW);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expectWidths(pageWidths);

    await openTableMenu();
    await pointAndClick(window, menu.getByTestId("table.fitToContent"));
    const fittedTotal = (await tableBoxOf(table)).width;
    expect(fittedTotal).toBeLessThan(maxAllowed - 20);
    const fittedWidths = await columnWidthsOf(table);
    await window.keyboard.press("ControlOrMeta+z");
    await expectWidths(pageWidths);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expectWidths(fittedWidths);

    // Exact size typing via keyboard in Table size… popover:
    // never covers the column or row it edits and stays inside the page area at 1,100 px and 900 px.
    await setWindowSize(app, window, 1100, 820);
    await openTableMenu();
    await pointAndClick(window, menu.getByTestId("table.size"));
    const tablePopover = window.getByTestId("table-size-popover");
    await expect(tablePopover).toBeVisible();
    const checkPopoverClearOfTable = async () => {
      await expect
        .poll(async () =>
          tablePopover.evaluate((pop) => {
            const p = pop.getBoundingClientRect();
            const tbl = document.querySelector('[data-testid="mind-editor"] table');
            const page = tbl?.closest(".mind-scroller");
            if (!tbl || !page) return { clear: false, insidePage: false };
            const t = tbl.getBoundingClientRect();
            const a = page.getBoundingClientRect();
            const clear =
              p.top >= t.bottom - 1 ||
              p.bottom <= t.top + 1 ||
              p.left >= t.right - 1 ||
              p.right <= t.left + 1;
            const insidePage = p.left >= a.left - 1 && p.right <= a.right + 1;
            return { clear, insidePage };
          }),
        )
        .toEqual({ clear: true, insidePage: true });
    };
    const unit = await window
      .locator(".mind-editor-frame")
      .first()
      .getAttribute("data-length-unit");
    const targetColInput = unit === "in" ? "1.5" : "4";
    const expectedColPx = unit === "in" ? 1.5 * 96 : (4 * 96) / 2.54;
    const targetRowInput = unit === "in" ? "0.7" : "1.8";
    const expectedRowPx = unit === "in" ? 0.7 * 96 : (1.8 * 96) / 2.54;
    const beforeSizedWidth = await columnWidthsOf(table);
    const beforeSizedHeight = await rowHeightOf(table, 0);
    await tablePopover.getByTestId("table-size-col-width").fill(targetColInput);
    await tablePopover.getByTestId("table-size-row-height").fill(targetRowInput);
    await checkPopoverClearOfTable();
    await captureLightDark(window, "table-size-popover", language);
    await setWindowSize(app, window, 900, 760);
    await checkPopoverClearOfTable();
    await captureLightDark(window, "table-size-popover-900", language);
    await setWindowSize(app, window, 1320, 820);
    await tablePopover.getByTestId("table-size-row-height").press("Enter");
    await expect(tablePopover).toBeHidden();
    await expect
      .poll(async () => Math.abs(at(await columnWidthsOf(table), 0) - expectedColPx))
      .toBeLessThan(4);
    await expect
      .poll(async () => Math.abs((await rowHeightOf(table, 0)) - expectedRowPx))
      .toBeLessThan(6);
    const savedTableWidths = await columnWidthsOf(table);
    const savedRowHeight = await rowHeightOf(table, 0);
    await window.keyboard.press("ControlOrMeta+z");
    await expectWidths(beforeSizedWidth);
    await expect
      .poll(async () => Math.abs((await rowHeightOf(table, 0)) - beforeSizedHeight))
      .toBeLessThan(3);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expectWidths(savedTableWidths);
    await expect
      .poll(async () => Math.abs((await rowHeightOf(table, 0)) - savedRowHeight))
      .toBeLessThan(3);

    // Escape and pressing back on the table itself (its virtual anchor's contextElement) dismiss Table size….
    await openTableMenu();
    await pointAndClick(window, menu.getByTestId("table.size"));
    await expect(tablePopover).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(tablePopover).toHaveCount(0);
    await openTableMenu();
    await pointAndClick(window, menu.getByTestId("table.size"));
    await expect(tablePopover).toBeVisible();
    await pointAndClick(window, table.locator("td, th").first());
    await expect(tablePopover).toHaveCount(0);

    // Table size… by the pointer: from column to column, the whole width typed, Cancel, and Apply.
    const inUnit = (px: number) => (unit === "in" ? px / 96 : (px * 2.54) / 96);
    const typedWidth = tablePopover.getByTestId("table-size-table-width");
    const shownColumn = async (px: number) =>
      expect
        .poll(async () =>
          Math.abs(
            Number(await tablePopover.getByTestId("table-size-col-width").inputValue()) -
              inUnit(px),
          ),
        )
        .toBeLessThan(0.1);
    const wholeWidth = unit === "in" ? "4.5" : "12";
    const wholePx = (Number(wholeWidth) * 96) / (unit === "in" ? 1 : 2.54);
    await openTableMenu();
    await pointAndClick(window, menu.getByTestId("table.size"));
    await pointAndClick(window, tablePopover.getByTestId("table-size-col-next"));
    await shownColumn(at(savedTableWidths, 1));
    await pointAndClick(window, tablePopover.getByTestId("table-size-col-prev"));
    await shownColumn(at(savedTableWidths, 0));
    await typedWidth.fill(wholeWidth);
    await pointAndClick(
      window,
      tablePopover.getByRole("button", { name: translate(language, "editor.table.sizeCancel") }),
    );
    await expect(tablePopover).toHaveCount(0);
    await expectWidths(savedTableWidths);
    await openTableMenu();
    await pointAndClick(window, menu.getByTestId("table.size"));
    await typedWidth.fill(wholeWidth);
    await pointAndClick(window, tablePopover.getByTestId("table-size-apply"));
    await expect(tablePopover).toHaveCount(0);
    await expect
      .poll(async () => Math.abs((await tableBoxOf(table)).width - wholePx))
      .toBeLessThan(4);
    await window.keyboard.press("ControlOrMeta+z");
    await expectWidths(savedTableWidths);

    // 10. Picture exact size typing in region units (Enter on handle -> popover), keeps proportions & clamps.
    await pointAndClick(window, editor.locator("p").last());
    await afterEditorFocus(window);
    await pasteSamplePng(window, 360, 140);
    const picture = editor.getByTestId("mind-picture").first();
    const image = editor.getByTestId("mind-picture-image").first();
    await expect(picture).toBeVisible();
    await pointAndClick(window, image);
    const seHandle = picture.getByTestId("picture-resize-se");
    await expect(seHandle).toBeVisible();
    await seHandle.focus();
    await window.keyboard.press("Enter");
    const picPopover = window.getByTestId("picture-size-popover");
    await expect(picPopover).toBeVisible();
    const picTarget = unit === "in" ? "2.5" : "6";
    const expectedPicW = Math.round(unit === "in" ? 2.5 * 96 : (6 * 96) / 2.54);
    const beforePicW = await image.evaluate((el) => el.getBoundingClientRect().width);
    await picPopover.getByTestId("picture-size-width").fill(picTarget);
    await captureLightDark(window, "picture-size-popover", language);
    await picPopover.getByTestId("picture-size-width").press("Enter");
    await expect(picPopover).toBeHidden();
    await expect
      .poll(() => image.evaluate((el) => Number(el.getAttribute("width"))))
      .toBeCloseTo(expectedPicW, -1);
    const savedPicW = await image.evaluate((el) => Number(el.getAttribute("width")));
    const savedPicH = await image.evaluate((el) => Number(el.getAttribute("height")));
    expect(savedPicW / savedPicH).toBeCloseTo(360 / 140, 1);
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () =>
        Math.abs((await image.evaluate((el) => el.getBoundingClientRect().width)) - beforePicW),
      )
      .toBeLessThan(3);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect
      .poll(async () =>
        Math.abs((await image.evaluate((el) => el.getBoundingClientRect().width)) - savedPicW),
      )
      .toBeLessThan(3);

    // Escape and pressing elsewhere in the Note both dismiss Picture size….
    await pointAndClick(window, image);
    await seHandle.focus();
    await window.keyboard.press("Enter");
    await expect(picPopover).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(picPopover).toHaveCount(0);
    await seHandle.focus();
    await window.keyboard.press("Enter");
    await expect(picPopover).toBeVisible();
    await pointAndClick(window, editor.locator("p").last());
    await expect(picPopover).toHaveCount(0);

    // Keep proportions: a height sets the width, unticked it stands alone, ticked again it follows.
    const openPictureSize = async () => {
      await pointAndClick(window, image);
      await seHandle.focus();
      await window.keyboard.press("Enter");
      await expect(picPopover).toBeVisible();
    };
    const sizeOf = () =>
      image.evaluate((el) => [Number(el.getAttribute("width")), Number(el.getAttribute("height"))]);
    const saved = [savedPicW, savedPicH];
    const picWidth = picPopover.getByTestId("picture-size-width");
    const picHeight = picPopover.getByTestId("picture-size-height");
    const lock = picPopover.getByTestId("picture-size-lock");
    const heightTyped = unit === "in" ? "1.2" : "3";
    const proportion = async () =>
      Number(await picWidth.inputValue()) / Number(await picHeight.inputValue());
    await openPictureSize();
    await picHeight.fill(heightTyped);
    expect(await proportion()).toBeCloseTo(360 / 140, 1);
    const widthSet = await picWidth.inputValue();
    await pointAndClick(window, lock);
    await expect(lock).not.toBeChecked();
    await picHeight.fill(unit === "in" ? "2" : "5");
    await expect(picWidth).toHaveValue(widthSet);
    await pointAndClick(window, lock);
    await expect(lock).toBeChecked();
    expect(await proportion()).toBeCloseTo(360 / 140, 1);
    await pointAndClick(
      window,
      picPopover.getByRole("button", { name: translate(language, "editor.table.sizeCancel") }),
    );
    await expect(picPopover).toHaveCount(0);
    expect(await sizeOf()).toEqual(saved);
    await openPictureSize();
    await pointAndClick(window, lock);
    await picHeight.fill(heightTyped);
    await pointAndClick(window, picPopover.getByTestId("picture-size-apply"));
    await expect(picPopover).toHaveCount(0);
    const stretched = Math.round((Number(heightTyped) * 96) / (unit === "in" ? 1 : 2.54));
    await expect.poll(sizeOf).toEqual([savedPicW, stretched]);
    await expect(editor).toBeFocused();
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(sizeOf).toEqual(saved);

    // The selected picture's sizes from ⌘K, each with one Undo.
    const widthNow = async () => (await sizeOf())[0] ?? 0;
    for (const [id, name, changed] of [
      ["picture.larger", "editor.picture.larger", (width: number) => width > savedPicW],
      ["picture.smaller", "editor.picture.smaller", (width: number) => width < savedPicW],
      ["picture.fitWidth", "editor.picture.fitWidth", (width: number) => width > 360],
      ["picture.actualSize", "editor.picture.actualSize", (width: number) => width === 360],
    ] as const) {
      await pointAndClick(window, image);
      await runCommandNamed(window, id, name);
      await expect.poll(async () => changed(await widthNow()), { message: id }).toBe(true);
      await expect(editor).toBeFocused();
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(sizeOf, { message: `${id}, undone` }).toEqual(saved);
    }
    await pointAndClick(window, image);
    await runCommandNamed(window, "picture.size", "editor.picture.sizeMenu");
    await expect(picPopover).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(picPopover).toHaveCount(0);

    // 11. Restart persistence: table column widths, row height, and picture size all survive restart.
    await app.close();
    const second = await launchApp(dataDir, { home });
    await openAll(second.window);
    await allItems(second.window).first().getByTestId("all-open").click();
    const reopenedEditor = second.window.getByTestId("mind-editor");
    const reopenedTable = reopenedEditor.locator("table").first();
    await expect(reopenedTable).toBeVisible();
    const reopenedWidths = await columnWidthsOf(reopenedTable);
    for (let i = 0; i < savedTableWidths.length; i++) {
      expect(Math.abs(at(reopenedWidths, i) - at(savedTableWidths, i))).toBeLessThan(3);
    }
    expect(Math.abs((await rowHeightOf(reopenedTable, 0)) - savedRowHeight)).toBeLessThan(4);
    const reopenedImg = reopenedEditor.getByTestId("mind-picture-image").first();
    expect(await reopenedImg.evaluate((el) => Number(el.getAttribute("width")))).toBe(savedPicW);
    expect(await reopenedImg.evaluate((el) => Number(el.getAttribute("height")))).toBe(savedPicH);
    await second.app.close();
  });
}

test("merged cells, list-item tables, Note tabs, narrow-window scroll, Word round trip, and check/comment/citation alignment while dragging", async () => {
  const tidesPdf = join(sources, "Tides.pdf");
  await writeFile(
    tidesPdf,
    buildPdf([{ lines: ["Spring tides happen at new moon and at full moon."] }]),
  );
  const { app, window } = await launchWithOwnAi(dataDir, {
    home,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1760, 900);
  await connectOwnAiStandIn(window);
  await addDocuments(window, [tidesPdf]);
  const docId = await documentIdOf(window, "Tides");

  // Write a Note with: tab 1 ("Overview") holding a centred merged-cell table and a list-item table,
  // and tab 2 ("Appendix") holding another table.
  const mindId = await setMindJson(window, [
    {
      type: "noteTab",
      attrs: { id: "tab-overview", title: "Overview" },
    },
    {
      type: "table",
      attrs: { align: "center" },
      content: [
        {
          type: "tableRow",
          attrs: { height: 48 },
          content: [
            {
              type: "tableHeader",
              attrs: { colspan: 2, rowspan: 1, colwidth: [140, 120] },
              content: [{ type: "paragraph", content: [{ type: "text", text: "Merged heading" }] }],
            },
            {
              type: "tableHeader",
              attrs: { colspan: 1, rowspan: 1, colwidth: [140] },
              content: [{ type: "paragraph", content: [{ type: "text", text: "Status" }] }],
            },
          ],
        },
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              attrs: { colspan: 1, rowspan: 1, colwidth: [140] },
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Spring tides happen at new and full moon." }],
                },
              ],
            },
            {
              type: "tableCell",
              attrs: { colspan: 1, rowspan: 1, colwidth: [120] },
              content: [{ type: "paragraph", content: [{ type: "text", text: "Comment target" }] }],
            },
            {
              type: "tableCell",
              attrs: { colspan: 1, rowspan: 1, colwidth: [140] },
              content: [{ type: "paragraph", content: [{ type: "text", text: "Active" }] }],
            },
          ],
        },
      ],
    },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Nested table item:" }] },
            {
              type: "table",
              content: [
                {
                  type: "tableRow",
                  content: [
                    {
                      type: "tableHeader",
                      attrs: { colspan: 1, rowspan: 1 },
                      content: [{ type: "paragraph", content: [{ type: "text", text: "Key" }] }],
                    },
                    {
                      type: "tableHeader",
                      attrs: { colspan: 1, rowspan: 1 },
                      content: [{ type: "paragraph", content: [{ type: "text", text: "Value" }] }],
                    },
                  ],
                },
                {
                  type: "tableRow",
                  content: [
                    {
                      type: "tableCell",
                      attrs: { colspan: 1, rowspan: 1 },
                      content: [{ type: "paragraph", content: [{ type: "text", text: "Depth" }] }],
                    },
                    {
                      type: "tableCell",
                      attrs: { colspan: 1, rowspan: 1 },
                      content: [{ type: "paragraph", content: [{ type: "text", text: "12 m" }] }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "noteTab",
      attrs: { id: "tab-appendix", title: "Appendix" },
    },
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              attrs: { colspan: 1, rowspan: 1 },
              content: [{ type: "paragraph", content: [{ type: "text", text: "Tab col A" }] }],
            },
            {
              type: "tableHeader",
              attrs: { colspan: 1, rowspan: 1 },
              content: [{ type: "paragraph", content: [{ type: "text", text: "Tab col B" }] }],
            },
          ],
        },
      ],
    },
  ]);

  const editor = window.getByTestId("mind-editor");
  const overviewTab = window.getByTestId("note-tab").filter({ hasText: "Overview" });
  if (!(await overviewTab.isVisible().catch(() => false))) {
    const toggle = window.getByTestId("outline-button");
    if (await toggle.isVisible().catch(() => false)) await toggle.click();
  }
  await expect(overviewTab).toBeVisible();
  await overviewTab.click();
  const mergedTable = editor.locator("table:visible").first();
  await expect(mergedTable).toBeVisible();

  // Run Check on the claim in cell (1,0), and add a comment on "Comment target" in cell (1,1).
  await checkNote(window);
  const targetCell = mergedTable.locator("tr").nth(1).locator("td").nth(1);
  await slideSelect(window, targetCell.locator("p"), "Comment target");
  await pointAndClick(window, window.getByTestId("selection-comment"));
  const commentField = window.locator("textarea.comment-field");
  await expect(commentField).toBeVisible();
  await commentField.fill("Verify reading");
  await pointAndClick(window, window.getByTestId("comment-save"));
  await expect(window.locator('[data-testid^="comment-card-"]')).toContainText("Verify reading");

  // 1. Drag border between col 0 and col 1 inside the merged-cell table while holding mouse down:
  //    verify merged cell spans columns 0+1, and check/comment marks stay anchored on their cells.
  const c0Row1 = await cellBoxOf(mergedTable, 1, 0);
  const c1Row1Before = await cellBoxOf(mergedTable, 1, 1);
  await window.mouse.move(c0Row1.right, c0Row1.top + c0Row1.height / 2);
  await window.mouse.down();
  await window.mouse.move(c0Row1.right + 40, c0Row1.top + c0Row1.height / 2, { steps: 6 });
  // Mid-drag: comment card stays visible and vertically aligned beside the table row.
  const commentCard = window.locator("[data-comment-card]").first();
  if (await commentCard.isVisible().catch(() => false)) {
    const cardBox = await commentCard.boundingBox();
    const rowBox = await cellBoxOf(mergedTable, 1, 1);
    expect(cardBox).not.toBeNull();
    expect(Math.abs((cardBox?.y ?? 0) - rowBox.top)).toBeLessThan(120);
  }
  await window.mouse.up();
  const c0Row1After = await cellBoxOf(mergedTable, 1, 0);
  const c1Row1After = await cellBoxOf(mergedTable, 1, 1);
  const mergedHeaderAfter = await cellBoxOf(mergedTable, 0, 0);
  expect(c0Row1After.width - c0Row1.width).toBeGreaterThan(28);
  expect(c1Row1Before.width - c1Row1After.width).toBeGreaterThan(28);
  expect(Math.abs(mergedHeaderAfter.width - (c0Row1After.width + c1Row1After.width))).toBeLessThan(
    4,
  );

  // 2. Drag column border of the table inside a bullet list item.
  const listTable = editor.locator("li table").first();
  await expect(listTable).toBeVisible();
  const listC0Before = await cellBoxOf(listTable, 0, 0);
  await window.mouse.move(listC0Before.right, listC0Before.top + listC0Before.height / 2);
  await window.mouse.down();
  await window.mouse.move(listC0Before.right + 48, listC0Before.top + listC0Before.height / 2, {
    steps: 6,
  });
  await window.mouse.up();
  const listC0After = await cellBoxOf(listTable, 0, 0);
  expect(listC0After.width - listC0Before.width).toBeGreaterThan(36);

  // 3. Switch to the Note tab ("Appendix") and drag its table's column border.
  const appendixTab = window.getByTestId("note-tab").filter({ hasText: "Appendix" });
  if (!(await appendixTab.isVisible().catch(() => false))) {
    const toggle = window.getByTestId("outline-button");
    if (await toggle.isVisible().catch(() => false)) await toggle.click();
  }
  await expect(appendixTab).toBeVisible();
  await appendixTab.click();
  const tabTable = editor.locator("table:visible").first();
  await expect(tabTable).toContainText("Tab col A");
  const tabC0Before = await cellBoxOf(tabTable, 0, 0);
  await window.mouse.move(tabC0Before.right, tabC0Before.top + tabC0Before.height / 2);
  await window.mouse.down();
  await window.mouse.move(tabC0Before.right + 44, tabC0Before.top + tabC0Before.height / 2, {
    steps: 6,
  });
  await window.mouse.up();
  expect((await cellBoxOf(tabTable, 0, 0)).width - tabC0Before.width).toBeGreaterThan(32);

  // 4. Word round trip: export Note to .docx, re-import, verify narrow centred table & widths survive,
  //    AND drag the imported Word table by hand!
  const core = await coreOf(window);
  const docxBytes = await core.evaluate(async (c, id) => {
    const out = await c.exportMind(id, { format: "docx" });
    return Array.from(out.data);
  }, mindId);
  await importWordFile(app, window, sources, "ComplexTables.docx", Buffer.from(docxBytes));
  const importedTable = editor.locator("table").first();
  await expect(importedTable).toBeVisible();
  const impC0Before = await cellBoxOf(importedTable, 1, 0);
  expect(Math.abs(impC0Before.width - c0Row1After.width)).toBeLessThan(20);
  // Drag imported Word table's interior border by hand.
  await window.mouse.move(impC0Before.right, impC0Before.top + impC0Before.height / 2);
  await window.mouse.down();
  await window.mouse.move(impC0Before.right - 36, impC0Before.top + impC0Before.height / 2, {
    steps: 6,
  });
  await window.mouse.up();
  const impC0After = await cellBoxOf(importedTable, 1, 0);
  expect(impC0Before.width - impC0After.width).toBeGreaterThan(24);

  // 4b. Imported Word table with a long unbroken identifier: untouched import keeps automatic
  //     layout; narrowing column 0 by hand switches to fixed layout so the drawn column width
  //     matches the stored width instead of expanding for the unbroken word.
  const longIdDocx = wordFile({
    body:
      '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
      "<w:tr>" +
      '<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>SUPERCALIFRAGILISTICEXPIALIDOCIOUS_LONG_IDENTIFIER_2026</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Notes</w:t></w:r></w:p></w:tc>' +
      "</w:tr></w:tbl>",
  });
  await importWordFile(app, window, sources, "LongIdentifier.docx", longIdDocx);
  const longIdTable = editor.locator("table:visible").first();
  await expect(longIdTable).toBeVisible();
  const untouchedStyle = await longIdTable.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      colWidthsAttr: el.getAttribute("data-col-widths"),
      tableLayout: cs.tableLayout,
    };
  });
  expect(untouchedStyle.colWidthsAttr).toBeNull();
  expect(untouchedStyle.tableLayout).toBe("auto");

  const longC0Before = await cellBoxOf(longIdTable, 0, 0);
  await window.mouse.move(longC0Before.right, longC0Before.top + longC0Before.height / 2);
  await window.mouse.down();
  await window.mouse.move(longC0Before.left + 90, longC0Before.top + longC0Before.height / 2, {
    steps: 8,
  });
  await window.mouse.up();

  const narrowedCheck = await editor.evaluate((dom) => {
    const ed = (dom as unknown as { editor?: Editor }).editor;
    const tableEl = dom.querySelector<HTMLTableElement>("table");
    if (!ed || !tableEl) return null;
    const cs = getComputedStyle(tableEl);
    const cell = tableEl.rows[0]?.cells[0];
    let storedCol0: number | null = null;
    ed.state.doc.descendants((node) => {
      if (node.type.name === "table") {
        const firstCell = node.firstChild?.firstChild;
        const cw = firstCell?.attrs.colwidth as number[] | null | undefined;
        storedCol0 = cw?.[0] ?? null;
        return false;
      }
      return true;
    });
    const probe = document.createElement("span");
    probe.style.width = "calc(var(--table-px, 1px) * 100)";
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    tableEl.appendChild(probe);
    const scale = probe.getBoundingClientRect().width / 100 || 1;
    probe.remove();
    return {
      tableLayout: cs.tableLayout,
      maxWidth: cs.maxWidth,
      storedCol0,
      scale,
      drawnWidth: cell ? cell.getBoundingClientRect().width : 0,
    };
  });
  expect(narrowedCheck).not.toBeNull();
  expect(narrowedCheck?.tableLayout).toBe("fixed");
  expect(narrowedCheck?.maxWidth).toBe("none");
  expect(narrowedCheck?.storedCol0).not.toBeNull();
  expect(
    Math.abs(
      (narrowedCheck?.drawnWidth ?? 0) -
        (narrowedCheck?.storedCol0 ?? 0) * (narrowedCheck?.scale ?? 1),
    ),
  ).toBeLessThan(2.5);

  // 5. Narrow window: a wide table scrolls sideways inside .tableWrapper without scrolling the page.
  await setWindowSize(app, window, 900, 700);
  const wideCheck = await longIdTable.evaluate((el) => {
    const wrapper = el.closest(".tableWrapper") as HTMLElement;
    const scroller = el.closest(".mind-scroller") as HTMLElement;
    return {
      wrapperRight: wrapper.getBoundingClientRect().right,
      scrollerRight: scroller.getBoundingClientRect().right,
      pageScrolls: scroller.scrollWidth > scroller.clientWidth + 2,
    };
  });
  expect(wideCheck.wrapperRight).toBeLessThanOrEqual(wideCheck.scrollerRight + 2);
  expect(wideCheck.pageScrolls).toBe(false);

  // 6. Verify a Citation inside a table cell stays intact after dragging the cell's border.
  await newMind(window);
  await pointAndClick(window, editor);
  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "note",
    entries: [
      {
        docId,
        quoteMatch: "Spring tides happen at new moon",
        text: "| Claim | Where |\n| --- | --- |\n| Spring tides happen {{H}} | p. 1 |",
      },
    ],
  });
  await askNoteOwnAi(window, "When do spring tides happen? Answer as a table.");
  const citedTable = editor.locator("table:visible").first();
  await expect(citedTable).toBeVisible();
  await expect(citedTable.getByTestId("citation")).toHaveCount(1);
  const citedC0 = await cellBoxOf(citedTable, 0, 0);
  await window.mouse.move(citedC0.right, citedC0.top + citedC0.height / 2);
  await window.mouse.down();
  await window.mouse.move(citedC0.right - 40, citedC0.top + citedC0.height / 2, { steps: 6 });
  await window.mouse.up();
  await expect(citedTable.locator("td").first().getByTestId("citation")).toHaveAttribute(
    "data-check",
    "found",
  );

  await app.close();
});

test("dragging a column edge stays smooth on a 300-row table (< 50 ms per frame)", async () => {
  const { app, window } = await launchApp(dataDir, { home });
  await assertNoBuiltInChatModel(window);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1280, 820);

  const rows = [
    {
      type: "tableRow",
      content: ["Region", "Metric", "Baseline", "Notes"].map((text) => ({
        type: "tableHeader",
        attrs: { colspan: 1, rowspan: 1 },
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      })),
    },
    ...Array.from({ length: 299 }, (_, idx) => ({
      type: "tableRow",
      content: [
        `Station ${idx + 1}`,
        `${(3.1 + (idx % 10) * 0.1).toFixed(1)}`,
        `${100 + idx}`,
        `Observed gauge row ${idx + 1}`,
      ].map((text) => ({
        type: "tableCell",
        attrs: { colspan: 1, rowspan: 1 },
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      })),
    })),
  ];

  await setMindJson(window, [{ type: "table", content: rows }]);
  const editor = window.getByTestId("mind-editor");
  const table = editor.locator("table").first();
  await expect(table.locator("tr")).toHaveCount(300);

  const c0 = await cellBoxOf(table, 0, 0);
  // Measure renderer main-thread CPU work per frame during a 24-step live drag: wall-clock rAF
  // deltas quantize to 16.67 ms vsyncs and flake at 50 ms under shared CI preemption (#1741).
  const budget = await measureFrameCpu(window, async () => {
    await window.mouse.move(c0.right, c0.top + c0.height / 2);
    await window.mouse.down();
    for (let i = 1; i <= 24; i++) {
      await window.mouse.move(c0.right + i * 3, c0.top + c0.height / 2);
    }
  });
  await window.mouse.up();

  console.log(
    `[300-row table drag] frames=${budget.frameCount} tasks=${budget.taskCount} p50Cpu=${budget.p50FrameCpuMs.toFixed(1)}ms p95Cpu=${budget.p95FrameCpuMs.toFixed(1)}ms maxFrameCpu=${budget.maxFrameCpuMs.toFixed(1)}ms maxTaskCpu=${budget.maxTaskCpuMs.toFixed(1)}ms`,
  );

  expect((await cellBoxOf(table, 0, 0)).width - c0.width).toBeGreaterThan(50);
  expect(budget.frameCount).toBeGreaterThan(0);
  expect(budget.p50FrameCpuMs).toBeLessThan(50);
  expect(budget.p95FrameCpuMs).toBeLessThan(50);
  expect(budget.maxTaskCpuMs).toBeLessThan(50);

  // Single undo step restores all 300 rows at once.
  await window.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(async () => Math.abs((await cellBoxOf(table, 0, 0)).width - c0.width))
    .toBeLessThan(3);

  await app.close();
});

test("double-click auto-fit works with 1 px and sub-pixel pointer jitter, and dragging selects no text", async () => {
  const { app, window } = await launchApp(dataDir, { home });
  await assertNoBuiltInChatModel(window);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1280, 820);

  await setMindJson(window, [
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: ["Quarterly regional summary", "Observed metric", "Harbour notes"].map(
            (text) => ({
              type: "tableHeader",
              attrs: { colspan: 1, rowspan: 1 },
              content: [{ type: "paragraph", content: [{ type: "text", text }] }],
            }),
          ),
        },
        {
          type: "tableRow",
          content: ["North harbour station total", "142.8 tonnes", "Verified against ledger"].map(
            (text) => ({
              type: "tableCell",
              attrs: { colspan: 1, rowspan: 1 },
              content: [{ type: "paragraph", content: [{ type: "text", text }] }],
            }),
          ),
        },
      ],
    },
  ]);

  const editor = window.getByTestId("mind-editor");
  const table = editor.locator("table").first();
  await expect(table.locator("tr")).toHaveCount(2);

  const narrowCol0 = async () => {
    const edge = await cellBoxOf(table, 0, 0);
    await window.mouse.move(edge.right, edge.top + edge.height / 2);
    await window.mouse.down();
    await window.mouse.move(edge.left - 80, edge.top + edge.height / 2, { steps: 6 });
    await window.mouse.up();
    const widths = await columnWidthsOf(table);
    expect(at(widths, 0)).toBeLessThan(70);
    return at(widths, 0);
  };

  // 1. Double-click with a 1 px move between down and up on the FIRST click.
  const narrowForClick1 = await narrowCol0();
  const edge1 = await cellBoxOf(table, 0, 0);
  const y1 = edge1.top + edge1.height / 2;
  await window.mouse.move(edge1.right, y1);
  await window.mouse.down({ clickCount: 1 });
  await window.mouse.move(edge1.right + 1, y1);
  await window.mouse.up({ clickCount: 1 });
  await window.mouse.down({ clickCount: 2 });
  await window.mouse.up({ clickCount: 2 });
  await window.waitForTimeout(250);
  const afterClick1 = at(await columnWidthsOf(table), 0);

  // 2. Double-click with a 1 px move between down and up on the SECOND click.
  const narrowForClick2 = await narrowCol0();
  const edge2a = await cellBoxOf(table, 0, 0);
  const y2a = edge2a.top + edge2a.height / 2;
  await window.mouse.move(edge2a.right, y2a);
  await window.mouse.down({ clickCount: 1 });
  await window.mouse.up({ clickCount: 1 });
  await window.mouse.down({ clickCount: 2 });
  await window.mouse.move(edge2a.right + 1, y2a);
  await window.mouse.up({ clickCount: 2 });
  await window.waitForTimeout(250);
  const afterClick2 = at(await columnWidthsOf(table), 0);

  // 3. Double-click with a sub-pixel (0.5 px) move between down and up on the SECOND click via CDP.
  const narrowForSubPx = await narrowCol0();
  const edge2 = await cellBoxOf(table, 0, 0);
  const x2 = Math.floor(edge2.right);
  const y2 = Math.round(edge2.top + edge2.height / 2);
  await window.evaluate(() => {
    const seen: number[] = [];
    let startX: number | null = null;
    const onDown = (e: PointerEvent) => {
      startX = e.clientX;
    };
    const onMove = (e: PointerEvent) => {
      if (startX !== null && e.buttons === 1) seen.push(e.clientX - startX);
    };
    globalThis.addEventListener("pointerdown", onDown, true);
    globalThis.addEventListener("pointermove", onMove, true);
    (globalThis as unknown as Record<string, unknown>).__readSubPxProbe = () => {
      globalThis.removeEventListener("pointerdown", onDown, true);
      globalThis.removeEventListener("pointermove", onMove, true);
      return seen;
    };
  });
  const cdp = await window.context().newCDPSession(window);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x2, y: y2 });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: x2,
    y: y2,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: x2,
    y: y2,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: x2,
    y: y2,
    button: "left",
    buttons: 1,
    clickCount: 2,
  });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: x2 + 0.5,
    y: y2,
    button: "left",
    buttons: 1,
  });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: x2 + 0.5,
    y: y2,
    button: "left",
    buttons: 0,
    clickCount: 2,
  });
  await cdp.detach();
  await window.waitForTimeout(250);
  const afterSubPx = at(await columnWidthsOf(table), 0);
  const subPxDeltas = await window.evaluate(() => {
    const read = (globalThis as unknown as Record<string, () => number[]>).__readSubPxProbe;
    return read ? read() : [];
  });

  // 4. Dragging from the first pixel selects no text in the table, before or after any shield mounts.
  await window.evaluate(() => globalThis.getSelection()?.removeAllRanges());
  const edge3 = await cellBoxOf(table, 0, 0);
  const y3 = edge3.top + edge3.height / 2;
  await window.mouse.move(edge3.right, y3);
  await window.mouse.down();
  const selectionsDuringDrag: Array<{ dx: number; text: string }> = [];
  for (const dx of [1, 2, 3, 4, 8, 24, 48]) {
    await window.mouse.move(edge3.right + dx, y3);
    const text = await window.evaluate(() => globalThis.getSelection()?.toString() ?? "");
    selectionsDuringDrag.push({ dx, text });
  }
  await window.mouse.up();
  const selectionAfterUp = await window.evaluate(() => globalThis.getSelection()?.toString() ?? "");
  const afterDragWidth = at(await columnWidthsOf(table), 0);

  console.log(
    `[dblclick-jitter-probe] ${JSON.stringify({
      narrowForClick1,
      afterClick1,
      narrowForClick2,
      afterClick2,
      narrowForSubPx,
      afterSubPx,
      subPxDeltas,
      selectionsDuringDrag,
      selectionAfterUp,
      dragDelta: afterDragWidth - edge3.width,
    })}`,
  );

  expect(
    afterClick1,
    `click-1 1 px jitter double-click did not auto-fit (${narrowForClick1} -> ${afterClick1})`,
  ).toBeGreaterThan(narrowForClick1 + 10);
  expect(
    afterClick2,
    `click-2 1 px jitter double-click did not auto-fit (${narrowForClick2} -> ${afterClick2})`,
  ).toBeGreaterThan(narrowForClick2 + 10);
  expect(
    subPxDeltas.some((d) => !Number.isInteger(d) && Math.abs(d) > 0 && Math.abs(d) < 1),
    `expected a fractional sub-pixel pointermove delta, got ${JSON.stringify(subPxDeltas)}`,
  ).toBe(true);
  expect(
    afterSubPx,
    `click-2 sub-pixel jitter double-click did not auto-fit (${narrowForSubPx} -> ${afterSubPx}, deltas=${JSON.stringify(subPxDeltas)})`,
  ).toBeGreaterThan(narrowForSubPx + 10);
  expect(selectionsDuringDrag.every((s) => s.text === "")).toBe(true);
  expect(selectionAfterUp).toBe("");
  expect(
    Math.abs(afterDragWidth - edge3.width - 48),
    `expected +48 px drag to widen column 0 by about 48 px, got ${afterDragWidth - edge3.width}`,
  ).toBeLessThan(3);

  await app.close();
});

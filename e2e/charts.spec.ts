import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { footnotesOf, paragraphsOf, part, unzip } from "../tests/helpers/docx";
import {
  clickEditItem,
  createDataFolder,
  dismissChatSetup,
  focusEditor,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  ACME_REPORT,
  askForCitedTable,
  boxOf,
  CHART_WORDS,
  type ChartLanguage,
  chartPoint,
  expectApart,
  expectInside,
  hoverChartValue,
  pointAtSlice,
  returnToMindTab,
  returnToMindTabByKey,
  tabInto,
} from "./figureHelpers";
import { connectOwnAiStandIn, installOwnAiDriverShim } from "./ownAiStandIn";

/*
 * Charts in a Note (#436, #578, #4670): a bar chart made from a cited table written by the User's
 * own AI via the Note's box; hovering a value shows its card with its Citation and Open; column
 * toggles, kind switches (bar/line/pie/scatter), and Undo; Show as table; keyboard-only workflow;
 * pie value card geometry; 500-value cut; and Word export as a PNG picture with source caption.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function screenshot(window: Page, name: string): Promise<void> {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

let dataDir: string;
let sources: string;
let home: string;
let binDir: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  home = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});

async function openWithOwnAi(language: ChartLanguage, width: number) {
  const acmePath = join(sources, "Acme.pdf");
  await writeFile(acmePath, ACME_REPORT);
  const claudeBin = await installOwnAiDriverShim(binDir);
  const running = await launchApp(dataDir, {
    home,
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await dismissChatSetup(running.window);
  await connectOwnAiStandIn(running.window);
  await setLanguage(running.window, language);
  await setWindowSize(running.app, running.window, width, 660);
  return { ...running, acmePath };
}

for (const [language, width] of [
  ["en", 1600],
  ["zh-CN", 1100],
] as const) {
  test(`a bar chart from a cited table: hover a value for its Citation, open its page, change a column, show it as a table (${language}, ${width}px)`, async () => {
    test.setTimeout(180_000);
    const words = CHART_WORDS[language];
    const { app, window, acmePath } = await openWithOwnAi(language, width);
    try {
      const { editor, table } = await askForCitedTable(window, scenarioDir, acmePath, language);

      await pointAndClick(window, table.locator("td").filter({ hasText: /^Q2$/ }));
      await pointAndClick(window, table.locator("td").filter({ hasText: /^Q2$/ }), {
        button: "right",
      });
      const chartItem = window.getByTestId("block-actions").getByTestId("chart.fromTable");
      await expect(chartItem).toHaveText(words.chartFromTable);
      await pointAndClick(window, chartItem);
      const chart = editor.getByTestId("chart");
      await expect(chart).toHaveCount(1);
      await expect(chart.getByTestId("chart-title")).toHaveText(words.chart);
      await expect(chart.getByTestId("chart-kind")).toContainText(words.bar);
      const plot = chart.getByTestId("chart-plot");
      await expect(plot).toHaveAttribute("data-kind", "bar");
      await expect(chart.getByTestId("chart-point")).toHaveCount(8);

      const column = await boxOf(editor);
      const drawn = await boxOf(plot);
      expect(drawn.x).toBeGreaterThanOrEqual(column.x);
      expect(drawn.x + drawn.width).toBeLessThanOrEqual(column.x + column.width + 1);
      await expect(chart.locator(".chart-axis").first()).toHaveCSS("font-size", "12px");

      // Rename in place: double-click, type, Enter; F2 opens the same field, Esc leaves it.
      await chart.getByTestId("chart-title").dblclick();
      const field = chart.getByTestId("chart-title-field");
      await expect(field).toBeFocused();
      await window.keyboard.type(words.title);
      await window.keyboard.press("Enter");
      await expect(chart.getByTestId("chart-title")).toHaveText(`${words.chart} · ${words.title}`);
      await chart.getByTestId("chart-show-table").focus();
      await window.keyboard.press("F2");
      await expect(field).toHaveValue(words.title);
      await window.keyboard.press("Escape");
      await expect(chart.getByTestId("chart-title")).toHaveText(`${words.chart} · ${words.title}`);
      await expect(window.locator("dialog[open]")).toHaveCount(0);

      // Right-click menu: its own actions, Rename, then Delete last.
      await chart.locator(".chart-head").click({ button: "right", position: { x: 4, y: 4 } });
      const actions = window.getByTestId("chart-actions");
      await expect(actions).toBeVisible();
      await expect(actions.getByRole("menuitem")).toHaveText(
        words.menu.map((label) => new RegExp(`^${label}`)),
      );
      await pointAndClick(window, actions.getByTestId("chart.rename"));
      await expect(actions).toBeHidden();
      await expect(field).toBeFocused();
      await expect(field).toHaveValue(words.title);
      await window.keyboard.press("Escape");
      await expect(field).toHaveCount(0);

      await expect(chart.getByTestId("chart-legend")).toHaveText(/2024\s*2025/);
      await expect(chart.getByTestId("chart-source")).toContainText(words.source);
      await expect(chart.getByTestId("chart-source")).toContainText(words.uncited);

      // Hovering a value shows its card with its Citation and Open, apart from head and foot.
      const q3 = chartPoint(chart, 2, 1);
      await q3.hover();
      const card = window.getByTestId("chart-card");
      await expect(card).toBeVisible();
      await expect(card.getByTestId("chart-card-value")).toHaveText("377.9");
      await expect(card.getByTestId("chart-card-source")).toContainText("Acme");
      await expect(card.getByTestId("chart-check")).toHaveAttribute("data-check", "found");
      await expect(q3).toHaveAttribute("data-active", "true");
      await expectApart(card, chart.getByTestId("chart-kind"));
      await expectApart(card, chart.getByTestId("chart-foot"));
      await screenshot(window, `chart-point-${language}-${width}`);

      // The uncited tallest value says so quietly, with nothing to open.
      await hoverChartValue(window, chartPoint(chart, 3, 1));
      await expect(card.getByTestId("chart-card-value")).toHaveText("401.2");
      await expectApart(card, chart.getByTestId("chart-kind"));
      await expectApart(card, chart.getByTestId("chart-show-table"));
      await expectApart(card, chart.getByTestId("chart-foot"));
      await expect(card.getByTestId("chart-card-source")).toHaveText(words.noCitation);
      await expect(card.getByTestId("chart-card-open")).toHaveCount(0);

      // Open shows the cited page with the quote highlighted.
      await hoverChartValue(window, q3);
      await expect(card.getByTestId("chart-card-value")).toHaveText("377.9");
      await card.getByTestId("chart-card-open").click();
      await expect(card).toHaveCount(0);
      await expect(window.getByTestId("viewer-title")).toHaveText("Acme");
      await expect(
        window.getByTestId("viewer").locator("[data-quote-highlight]").first(),
      ).toBeVisible();
      if (!(await chart.isVisible())) await returnToMindTab(window);

      // Toggle a column off, undo with ⌘Z and with Edit › Undo.
      await pointAndClick(window, chart.getByTestId("chart-kind"));
      const menu = window.getByTestId("chart-kind-menu");
      await expect(menu.getByTestId("chart-series")).toHaveText([/2024/, /2025/]);
      await pointAndClick(window, menu.getByTestId("chart-series").first());
      await expect(chart.getByTestId("chart-point")).toHaveCount(4);
      await expect(chart.getByTestId("chart-legend")).toHaveCount(0);
      await expect(chart.getByTestId("chart-kind")).toBeFocused();
      await window.keyboard.press("ControlOrMeta+z");
      await expect(chart.getByTestId("chart-point")).toHaveCount(8);
      await pointAndClick(window, chart.getByTestId("chart-kind"));
      await pointAndClick(window, menu.getByTestId("chart-series").first());
      await expect(chart.getByTestId("chart-point")).toHaveCount(4);
      await expect(chart.getByTestId("chart-kind")).toBeFocused();
      await clickEditItem(app, "edit.undo");
      await expect(chart.getByTestId("chart-point")).toHaveCount(8);

      // Line chart and Undo.
      await pointAndClick(window, chart.getByTestId("chart-kind"));
      await pointAndClick(window, menu.getByTestId("chart-kind-line"));
      await expect(plot).toHaveAttribute("data-kind", "line");
      await expect(chart.getByTestId("chart-kind")).toContainText(words.line);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(plot).toHaveAttribute("data-kind", "bar");

      // Pie and scatter charts: pie counts one column's cells, scatter matches bar.
      const foot = (await chart.getByTestId("chart-source").textContent()) ?? "";
      await pointAndClick(window, chart.getByTestId("chart-kind"));
      await pointAndClick(window, menu.getByTestId("chart-kind-pie"));
      await expect(plot).toHaveAttribute("data-kind", "pie");
      await expect(chart.getByTestId("chart-source")).toContainText(words.pieValues);
      await pointAtSlice(window, chartPoint(chart, 2, 1));
      await expect(card.getByTestId("chart-card-body")).toContainText("Q3 · 2025");
      await expect(card.getByTestId("chart-card-body")).toContainText(words.share);
      await expectApart(card, chart.getByTestId("chart-kind"));
      await expectApart(card, chart.getByTestId("chart-foot"));
      await pointAndClick(window, chart.getByTestId("chart-kind"));
      await pointAndClick(window, menu.getByTestId("chart-kind-scatter"));
      await expect(plot).toHaveAttribute("data-kind", "scatter");
      await expect(chart.getByTestId("chart-source")).toHaveText(foot);
      await hoverChartValue(window, chartPoint(chart, 3, 1));
      await expect(card.getByTestId("chart-card-value")).toContainText("401.2");
      await expectApart(card, chart.getByTestId("chart-kind"));
      await expectApart(card, chart.getByTestId("chart-foot"));
      await window.mouse.move(0, 0);
      await window.keyboard.press("ControlOrMeta+z");
      await window.keyboard.press("ControlOrMeta+z");
      await expect(plot).toHaveAttribute("data-kind", "bar");

      // Show as table: every value as written, with its check.
      const toggle = chart.getByTestId("chart-show-table");
      await expect(toggle).toHaveText(words.showAsTable);
      await pointAndClick(window, toggle);
      await expect(toggle).toHaveText(words.showAsChart);
      const values = chart.getByTestId("chart-table");
      await expect(values.locator("tbody tr")).toHaveCount(4);
      await expect(values.getByTestId("chart-value")).toHaveCount(8);
      await expect(values.locator('[data-check="found"]')).toHaveCount(7);
      await expect(values.locator('[data-check="none"]')).toHaveCount(1);
      await hoverChartValue(window, values.getByTestId("chart-value").nth(5));
      await expect(card.getByTestId("chart-card-value")).toHaveText("377.9");
      await screenshot(window, `chart-table-${language}-${width}`);
    } finally {
      await app.close();
    }
  });
}

// A pie's card (#578): stays in the Mind, off its key, the slice in focus, head and foot.
for (const [language, width] of [
  ["en", 1100],
  ["zh-CN", 1100],
  ["en", 1600],
  ["zh-CN", 1600],
] as const) {
  test(`a pie's value card stays in the Mind, off its key and the slice in focus (${language}, ${width}px)`, async () => {
    test.setTimeout(180_000);
    const { app, window, acmePath } = await openWithOwnAi(language, width);
    try {
      const { editor, table } = await askForCitedTable(window, scenarioDir, acmePath, language, {
        chineseQuarters: language === "zh-CN",
        prompt: language === "zh-CN" ? "分季度营业收入 revenue quarter" : CHART_WORDS.en.question,
      });
      await pointAndClick(window, table.locator("td").nth(3));
      await pointAndClick(window, table.locator("td").nth(3), { button: "right" });
      await pointAndClick(
        window,
        window.getByTestId("block-actions").getByTestId("chart.fromTable"),
      );
      const chart = editor.getByTestId("chart");
      await pointAndClick(window, chart.getByTestId("chart-kind"));
      await pointAndClick(window, window.getByTestId("chart-kind-pie"));
      await expect(chart.getByTestId("chart-plot")).toHaveAttribute("data-kind", "pie");
      await chart.evaluate((element) => element.scrollIntoView({ block: "center" }));

      const pane = window.getByTestId("mind-pane");
      const key = chart.getByTestId("chart-key");
      const card = window.getByTestId("chart-card");
      const slices = chart.getByTestId("chart-point");
      await expect(slices).toHaveCount(4);
      const keep = async (slice: Locator) => {
        await expect(card).toBeVisible();
        await expectInside(card, pane);
        await expectApart(card, key);
        await expectApart(card, slice);
        await expectApart(card, chart.getByTestId("chart-kind"));
        await expectApart(card, chart.getByTestId("chart-show-table"));
        await expectApart(card, chart.getByTestId("chart-foot"));
      };
      for (let index = 0; index < 4; index++) {
        await pointAtSlice(window, slices.nth(index));
        await keep(slices.nth(index));
        if (index === 2) await screenshot(window, `chart-pie-card-${language}-${width}`);
      }
      await window.mouse.move(0, 0);
      await slices.first().focus();
      await keep(slices.first());
      await window.keyboard.press("ArrowRight");
      await expect(slices.nth(1)).toBeFocused();
      await keep(slices.nth(1));
    } finally {
      await app.close();
    }
  });
}

test("a chart cut at 500 values lists every row of its table in Show as table, and says how many it draws", async () => {
  await writeFile(join(sources, "Acme.pdf"), ACME_REPORT);
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await dismissChatSetup(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1100, 660);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await pointAndClick(window, editor);
    const rows = Array.from(
      { length: 260 },
      (_, index) =>
        `<tr><td>Day ${index + 1}</td><td>${100 + index}</td><td>${200 + index}</td></tr>`,
    );
    await window.evaluate(
      (html) => {
        const data = new DataTransfer();
        data.setData("text/html", html);
        data.setData("text/plain", "table");
        const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true });
        (document.activeElement ?? document.body).dispatchEvent(event);
      },
      `<table><tr><th>Day</th><th>2024</th><th>2025</th></tr>${rows.join("")}</table>`,
    );
    const table = editor.locator("table");
    await expect(table.locator("tr")).toHaveCount(261);
    await pointAndClick(window, table.locator("td").filter({ hasText: /^Day 2$/ }));
    await pointAndClick(window, table.locator("td").filter({ hasText: /^Day 2$/ }), {
      button: "right",
    });
    await pointAndClick(window, window.getByTestId("block-actions").getByTestId("chart.fromTable"));
    const chart = editor.getByTestId("chart");
    await expect(chart.getByTestId("chart-point")).toHaveCount(500);
    await expect(chart.getByTestId("chart-cut")).toHaveText(
      "The first 250 of 260 rows: a chart holds up to 500 values",
    );
    await pointAndClick(window, chart.getByTestId("chart-show-table"));
    const listed = chart.getByTestId("chart-table").locator("tbody tr");
    await expect(listed).toHaveCount(260);
    await expect(listed.last()).toContainText("Day 260");
    await expect(listed.last().getByTestId("chart-value")).toHaveCount(2);
    await expect(chart.getByTestId("chart-cut")).toBeVisible();
  } finally {
    await app.close();
  }
});

for (const [language, width] of [
  ["en", 1100],
  ["zh-CN", 1600],
] as const) {
  test(`the same with the keyboard only (${language}, ${width}px)`, async () => {
    test.setTimeout(180_000);
    const words = CHART_WORDS[language];
    const { app, window, acmePath } = await openWithOwnAi(language, width);
    try {
      const { editor } = await askForCitedTable(window, scenarioDir, acmePath, language);

      // Focus the Note editor and jump to the end of the Note (the table's last row) by keyboard.
      await window.keyboard.press("Escape");
      await focusEditor(window, editor);
      await expect(editor).toBeFocused();
      await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
      let inCell = false;
      for (let press = 0; press < 12; press++) {
        inCell = await window.evaluate(() => {
          const anchor = document.getSelection()?.anchorNode;
          const el = anchor instanceof Element ? anchor : anchor?.parentElement;
          return Boolean(el?.closest("td, th"));
        });
        if (inCell) break;
        await window.keyboard.press("ArrowUp");
      }
      expect(inCell, "Caret did not reach a table cell before opening the table menu").toBe(true);
      await expect(window.getByTestId("table-menu")).toBeVisible();
      await window.keyboard.press("Shift+F10");
      const chartItem = window.getByTestId("block-actions").getByTestId("chart.fromTable");
      await expect(chartItem).toBeVisible();
      for (let press = 0; press < 12; press++) {
        if (await chartItem.evaluate((element) => element === document.activeElement)) break;
        await window.keyboard.press("ArrowDown");
      }
      await window.keyboard.press("Enter");
      const chart = editor.getByTestId("chart");
      await expect(chart.getByTestId("chart-point")).toHaveCount(8);

      // Tab reaches the chart's controls, then its values as one stop.
      await tabInto(window, chart);
      await expect(chart.getByTestId("chart-kind")).toBeFocused();
      await window.keyboard.press("Tab");
      await expect(chart.getByTestId("chart-show-table")).toBeFocused();
      await window.keyboard.press("Tab");
      const first = chartPoint(chart, 0, 0);
      await expect(first).toBeFocused();
      const card = window.getByTestId("chart-card");
      await expect(card.getByTestId("chart-card-value")).toHaveText("289.4");
      await expect(first).toHaveAttribute("aria-label", /Q1 · 2024.*289\.4.*Acme/);

      await window.keyboard.press("ArrowRight");
      await window.keyboard.press("ArrowRight");
      await expect(chartPoint(chart, 2, 0)).toBeFocused();
      await window.keyboard.press("ArrowDown");
      await expect(chartPoint(chart, 2, 1)).toBeFocused();
      await expect(card.getByTestId("chart-card-value")).toHaveText("377.9");

      // Enter opens its cited page with the quote highlighted.
      await window.keyboard.press("Enter");
      await expect(window.getByTestId("viewer-title")).toHaveText("Acme");
      await expect(
        window.getByTestId("viewer").locator("[data-quote-highlight]").first(),
      ).toBeVisible();
      if (!(await chart.isVisible())) await returnToMindTabByKey(window);
      if (await chartPoint(chart, 2, 1).evaluate((element) => element === document.activeElement)) {
        await window.keyboard.press("Escape");
        await window.keyboard.press("Shift+Tab");
        await window.keyboard.press("Shift+Tab");
      } else {
        await tabInto(window, editor);
        await window.keyboard.press("ArrowDown");
        await tabInto(window, chart);
      }
      await expect(chart.getByTestId("chart-kind")).toBeFocused();

      // Kind menu by keyboard: toggle a column off, then undo.
      await window.keyboard.press("Enter");
      for (let press = 0; press < 4; press++) await window.keyboard.press("ArrowDown");
      const series = window.getByTestId("chart-kind-menu").getByTestId("chart-series");
      await expect(series).toHaveCount(2);
      await expect(series.first()).toBeFocused();
      await window.keyboard.press("Enter");
      await expect(chart.getByTestId("chart-point")).toHaveCount(4);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(chart.getByTestId("chart-point")).toHaveCount(8);

      // Show as table by keyboard; arrows walk cells; Escape hides the card.
      await expect(chart.getByTestId("chart-kind")).toBeFocused();
      await window.keyboard.press("Tab");
      await expect(chart.getByTestId("chart-show-table")).toBeFocused();
      await window.keyboard.press("Enter");
      await expect(chart.getByTestId("chart-show-table")).toHaveText(words.showAsChart);
      await window.keyboard.press("Tab");
      const values = chart.getByTestId("chart-value");
      await expect(values.first()).toBeFocused();
      await window.keyboard.press("ArrowDown");
      await window.keyboard.press("ArrowRight");
      await expect(values.nth(3)).toBeFocused();
      await expect(card.getByTestId("chart-card-value")).toHaveText("362.0");
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}

test("a chart exports to Word as a picture the app draws, with its caption naming its sources", async () => {
  test.setTimeout(180_000);
  const { app, window, acmePath } = await openWithOwnAi("en", 1600);
  try {
    const { editor, table } = await askForCitedTable(window, scenarioDir, acmePath, "en");
    await pointAndClick(window, table.locator("td").filter({ hasText: /^Q1$/ }));
    await pointAndClick(window, table.locator("td").filter({ hasText: /^Q1$/ }), {
      button: "right",
    });
    await pointAndClick(window, window.getByTestId("block-actions").getByTestId("chart.fromTable"));
    await expect(editor.getByTestId("chart").getByTestId("chart-point")).toHaveCount(8);

    const bytes = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const [mind] = await bridge.listMinds();
      if (!mind) throw new Error("No Mind.");
      const exported = await bridge.exportMind(mind.id, { format: "docx" });
      return Array.from(exported.data);
    });
    const files = unzip(Uint8Array.from(bytes));
    const picture = files.get("word/media/image1.png");
    if (!picture) throw new Error("The Word file has no picture.");
    expect(picture.readUInt32BE(0)).toBe(0x89504e47);
    expect(picture.readUInt32BE(16)).toBe(1200);
    expect(picture.length).toBeGreaterThan(5_000);
    if (SCREENSHOTS) await writeFile(join(SCREENSHOTS, "chart-word-picture.png"), picture);
    const document = part(files, "word/document.xml");
    expect(document).toContain('descr="Bar chart"');
    const captions = paragraphsOf(document).filter((paragraph) => paragraph.style === "Caption");
    expect(captions.map((paragraph) => paragraph.text)).toEqual([
      "Chart",
      "Source: Acme, p. 1; Acme, p. 2. 1 value has no Citation.",
    ]);
    const footnotes = Object.values(footnotesOf(part(files, "word/footnotes.xml")));
    expect(footnotes).toContain("Acme, p. 1");
    expect(footnotes).toContain("Acme, p. 2");
  } finally {
    await app.close();
  }
});

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  pointAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  ACME_REPORT,
  askForCitedTable,
  buildRegionalSalesTable,
  CHART_WORDS,
  type ChartLanguage,
  chartPoint,
  expectApart,
  insertIntoEditor,
  REGIONAL_SALES_REGIONS,
  REGIONAL_SALES_XLSX,
  tabInto,
} from "./figureHelpers";
import { connectOwnAiStandIn, installOwnAiDriverShim } from "./ownAiStandIn";

/*
 * Chart sources, missing units, uncited-value navigation, and charts of calculated figures
 * (#503, #579, #2307, #4670):
 * - A bare number typed without its column's unit isn't drawn, and the foot and Show as table say why.
 * - The foot's "N with no Citation" finds every uncited value in bar, line, pie, scatter, and
 *   Show as table, and works from the keyboard alone with Esc returning focus to the foot's button.
 * - A chart drawn from a table of calculated figures shows each bar's formula and cited Inputs,
 *   never a single cell's Citation, and counts values as calculated from cells in the foot.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function screenshot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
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
  test(`a number typed without its unit isn't drawn, and the foot and Show as table say so (${language}, ${width}px)`, async () => {
    test.setTimeout(180_000);
    const words = CHART_WORDS[language];
    const { app, window, acmePath } = await openWithOwnAi(language, width);
    try {
      const { editor, table } = await askForCitedTable(window, scenarioDir, acmePath, language, {
        inMillions: true,
        prompt: `${words.question} in millions`,
      });
      await expect(table.locator("td").nth(1)).toContainText("$289.4 million");
      await pointAndClick(window, table.locator("td").filter({ hasText: /^Q4$/ }));
      await pointAndClick(window, table.locator("td").filter({ hasText: /^Q4$/ }), {
        button: "right",
      });
      await pointAndClick(
        window,
        window.getByTestId("block-actions").getByTestId("chart.fromTable"),
      );
      const chart = editor.getByTestId("chart");
      await pointAndClick(window, chart.getByTestId("chart-kind"));
      await pointAndClick(window, window.getByTestId("chart-kind-pie"));
      const slices = chart.getByTestId("chart-point");
      await expect(slices).toHaveCount(4);

      // A fifth quarter, its 2025 typed in without "$" or "million"; then Update.
      await pointAndClick(window, table.locator("td").filter({ hasText: /^Q4$/ }));
      await pointAndClick(window, window.getByTestId("table-menu"));
      await pointAndClick(
        window,
        window.getByTestId("table-actions").getByTestId("table.rowBelow"),
      );
      await expect(table.locator("tr")).toHaveCount(6);
      await pointAndClick(window, table.locator("tr").last().locator("td").first());
      await window.keyboard.type("Q5");
      await window.keyboard.press("Tab");
      await window.keyboard.press("Tab");
      await window.keyboard.type("120.0");
      await chart
        .getByTestId("chart-update")
        .evaluate((element) => element.scrollIntoView({ block: "center" }));
      await pointAndClick(window, chart.getByTestId("chart-update"));
      await expect(chart.getByTestId("chart-changed")).toHaveCount(0);

      // Still four slices, as many shares as before; the foot says why Q5 isn't one.
      await expect(slices).toHaveCount(4);
      await expect(chart.getByTestId("chart-key")).not.toContainText("Q5");
      const foot = chart.getByTestId("chart-foot");
      await expect(foot).toContainText(words.noUnit);
      await expect(foot).toContainText(words.uncited);
      await screenshot(window, `chart-no-unit-${language}-${width}`);

      // Show as table lists it, marked, and its card says it isn't drawn.
      await pointAndClick(window, chart.getByTestId("chart-show-table"));
      const values = chart.getByTestId("chart-table").getByTestId("chart-value");
      const bare = values.filter({ hasText: "120.0" });
      await expect(bare.getByTestId("chart-value-no-unit")).toHaveText(words.noUnitNote);
      await expect(chart.getByTestId("chart-value-no-unit")).toHaveCount(1);
      await pointAt(window, bare);
      await expect(window.getByTestId("chart-card")).toContainText(words.noUnitCard);
      await expect(window.getByTestId("chart-card")).not.toContainText(words.share);
      await screenshot(window, `chart-no-unit-table-${language}-${width}`);
    } finally {
      await app.close();
    }
  });
}

for (const [language, width] of [
  ["en", 1600],
  ["zh-CN", 1100],
] as const) {
  test(`the foot finds each value with no Citation, in every kind and in Show as table (${language}, ${width}px)`, async () => {
    test.setTimeout(180_000);
    const words = CHART_WORDS[language];
    const { app, window, acmePath } = await openWithOwnAi(language, width);
    try {
      const { editor, table } = await askForCitedTable(window, scenarioDir, acmePath, language);
      await pointAndClick(window, table.locator("td").filter({ hasText: /^Q2$/ }));
      await pointAndClick(window, table.locator("td").filter({ hasText: /^Q2$/ }), {
        button: "right",
      });
      await pointAndClick(
        window,
        window.getByTestId("block-actions").getByTestId("chart.fromTable"),
      );
      const chart = editor.getByTestId("chart");
      const find = chart.getByTestId("chart-find-uncited");
      const card = window.getByTestId("chart-card");
      await expect(find).toHaveText(words.uncited);

      const kind = async (name: "bar" | "line" | "pie" | "scatter") => {
        if ((await chart.getAttribute("data-kind")) === name) return;
        await pointAndClick(window, chart.getByTestId("chart-kind"));
        await pointAndClick(window, window.getByTestId(`chart-kind-${name}`));
        await expect(chart).toHaveAttribute("data-kind", name);
      };
      const fromMenu = async (command: string) => {
        await chart.locator(".chart-head").click({ button: "right", position: { x: 4, y: 4 } });
        await pointAndClick(window, window.getByTestId("chart-actions").getByTestId(command));
      };
      for (const name of ["bar", "line", "pie", "scatter"] as const) {
        await kind(name);
        await window.mouse.move(0, 0);
        await find.evaluate((element) => element.scrollIntoView({ block: "center" }));
        await pointAndClick(window, find);
        await expect(window.getByTestId("check-card"), name).toHaveCount(0);
        await expect(chartPoint(chart, 3, 1)).toBeFocused();
        await expect(card).toContainText("Q4");
        await expect(card.getByTestId("chart-card-source")).toHaveText(words.noCitation);
        await expect(card.getByTestId("chart-card-position")).toHaveCount(0);
        await expectApart(card, chart.getByTestId("chart-kind"));
        await expectApart(card, chart.getByTestId("chart-show-table"));
        if (name === "bar") await screenshot(window, `chart-find-${language}-${width}`);
        if (name === "pie") {
          await expect(chart.getByTestId("chart-source")).toContainText(words.pieValues);
          await pointAndClick(window, chart.getByTestId("chart-kind"));
          const series = window.getByTestId("chart-kind-menu").getByTestId("chart-series");
          await expect(series).toHaveCount(2);
          for (const each of await series.all())
            await expect(each).toHaveAttribute("role", "menuitemradio");
          // The other year is one press away: four slices in place of three, and back.
          await expect(series.nth(1)).toHaveAttribute("aria-checked", "true");
          await pointAndClick(window, series.nth(0));
          await expect(window.getByTestId("chart-kind-menu")).toHaveCount(0);
          await expect(chart.getByTestId("chart-point")).toHaveCount(4);
          await expect(chart.getByTestId("chart-source")).not.toContainText(words.pieValues);
          await pointAndClick(window, chart.getByTestId("chart-kind"));
          await expect(series.nth(0)).toHaveAttribute("aria-checked", "true");
          await pointAndClick(window, series.nth(1));
          await expect(chart.getByTestId("chart-source")).toContainText(words.pieValues);
        }
      }

      // In Show as table, it scrolls to the cell, which shows a quiet ○, and puts it in focus.
      for (const name of ["bar", "scatter", "bar"] as const) {
        await fromMenu(`chart.kind.${name}`);
        await expect(chart).toHaveAttribute("data-kind", name);
      }
      await pointAndClick(window, chart.getByTestId("chart-show-table"));
      await window.mouse.move(0, 0);
      await find.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await pointAndClick(window, find);
      const values = chart.getByTestId("chart-table").getByTestId("chart-value");
      const q4 = values.and(chart.locator('[data-point="3:1"]'));
      await expect(q4).toBeFocused();
      await expect(q4.locator('[data-check="none"]')).toBeVisible();
      await expect(card.getByTestId("chart-card-source")).toHaveText(words.noCitation);
      await pointAndClick(window, chart.getByTestId("chart-show-table"));

      // A fifth quarter with no Citations: three to find, one after another and round again.
      await pointAndClick(window, table.locator("td").filter({ hasText: /^Q4$/ }));
      await pointAndClick(window, window.getByTestId("table-menu"));
      await pointAndClick(
        window,
        window.getByTestId("table-actions").getByTestId("table.rowBelow"),
      );
      await pointAndClick(window, table.locator("tr").last().locator("td").first());
      await window.keyboard.type("Q5");
      await window.keyboard.press("Tab");
      await window.keyboard.type("350.0");
      await window.keyboard.press("Tab");
      await window.keyboard.type("420.0");
      await chart
        .getByTestId("chart-kind")
        .evaluate((element) => element.scrollIntoView({ block: "center" }));
      await fromMenu("chart.update");
      await expect(find).toHaveText(words.uncitedSeveral);
      for (const [index, at] of [
        [1, chartPoint(chart, 3, 1)],
        [2, chartPoint(chart, 4, 0)],
        [3, chartPoint(chart, 4, 1)],
        [1, chartPoint(chart, 3, 1)],
      ] as const) {
        await find.evaluate((element) => element.scrollIntoView({ block: "center" }));
        await pointAndClick(window, find);
        await expect(at).toBeFocused();
        await expect(card.getByTestId("chart-card-position")).toHaveText(words.position(index));
        await expect(card.getByTestId("chart-card-source")).toHaveText(words.noCitation);
        if (index === 2) await screenshot(window, `chart-find-several-${language}-${width}`);
      }
    } finally {
      await app.close();
    }
  });
}

test("the foot's button works from the keyboard alone, and Esc goes back to it", async () => {
  test.setTimeout(180_000);
  const { app, window, acmePath } = await openWithOwnAi("en", 1100);
  try {
    const { editor, table } = await askForCitedTable(window, scenarioDir, acmePath, "en");
    await pointAndClick(window, table.locator("td").filter({ hasText: /^Q2$/ }));
    await pointAndClick(window, table.locator("td").filter({ hasText: /^Q2$/ }), {
      button: "right",
    });
    await pointAndClick(window, window.getByTestId("block-actions").getByTestId("chart.fromTable"));
    const chart = editor.getByTestId("chart");
    const find = chart.getByTestId("chart-find-uncited");
    const card = window.getByTestId("chart-card");
    await window.mouse.move(0, 0);
    await tabInto(window, chart);
    await expect(chart.getByTestId("chart-kind")).toBeFocused();
    for (let press = 0; press < 3; press++) await window.keyboard.press("Tab");
    await expect(find).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(chartPoint(chart, 3, 1)).toBeFocused();
    await expect(card.getByTestId("chart-card-source")).toHaveText(CHART_WORDS.en.noCitation);
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(find).toBeFocused();
    await window.keyboard.press(" ");
    await expect(chartPoint(chart, 3, 1)).toBeFocused();
    await expect(card).toBeVisible();
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  test(`each bar of a chart of calculated figures shows its formula and every cited Input (${language})`, async () => {
    test.setTimeout(180_000);
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const salesPath = join(sources, "Regional sales 2026.xlsx");
    await writeFile(salesPath, REGIONAL_SALES_XLSX);
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await addDocuments(window, [salesPath]);
      await setLanguage(window, language);
      await newMind(window);

      const editor = window.getByTestId("mind-editor");
      const tableNode = await buildRegionalSalesTable(window, "Regional sales 2026", language);
      await insertIntoEditor(editor, [tableNode]);

      const table = editor.locator("table");
      await expect(table).toHaveCount(1);
      await expect(editor.getByTestId("calculated-figure")).toHaveCount(8);

      await pointAndClick(window, table.locator("td").filter({ hasText: /^North$/ }));
      await pointAndClick(window, table.locator("td").filter({ hasText: /^North$/ }), {
        button: "right",
      });
      await pointAndClick(
        window,
        window.getByTestId("block-actions").getByTestId("chart.fromTable"),
      );

      const chart = editor.getByTestId("chart");
      await expect(chart).toHaveCount(1);
      await expect(chart.getByTestId("chart-point")).toHaveCount(8);

      // The foot counts values as calculated from the 12 cells they read, not as quoted.
      const cells = t("chart.inputs.cells.other", { count: 12 });
      await expect(chart.getByTestId("chart-source")).toHaveText(
        t("chart.source.calculated.other", {
          count: 8,
          inputs: cells,
          document: "Regional sales 2026",
        }),
      );

      // Each bar's card shows its figure's formula and every Input with its own Citation.
      const card = window.getByTestId("chart-card");
      for (const [series, inputs] of [
        [0, 3],
        [1, 2],
      ] as const) {
        for (const [row, region] of REGIONAL_SALES_REGIONS.entries()) {
          const bar = chartPoint(chart, row, series);
          await expect(bar).toHaveAttribute(
            "aria-label",
            new RegExp(
              t("chart.point.calculated", {
                inputs: t("chart.inputs.cells.other", { count: inputs }),
                document: "Regional sales 2026",
              }),
            ),
          );
          await pointAndClick(window, bar);
          await expect(card).toBeVisible();
          await expect(card.getByTestId("chart-card-body")).toContainText(region);
          const figure = card.getByTestId("chart-card-figure");
          await expect(figure).toContainText(t("figures.calculated"));
          await expect(figure.locator(".calculated-figure-formula")).toBeVisible();
          await expect(figure.locator(".calculated-figure-input")).toHaveCount(inputs);
          // Never one cell's Citation with a check, as if it held the figure.
          await expect(card.getByTestId("chart-card-source")).toHaveCount(0);
          await expect(card.getByTestId("chart-card-open")).toHaveCount(0);
          if (row === 3) await screenshot(window, `chart-calculated-${series}-${language}`);
          await window.keyboard.press("Escape");
          await expect(card).toHaveCount(0);
        }
      }

      // The card marks the figure itself: its mark is on the figure in the table too.
      await pointAndClick(window, chartPoint(chart, 0, 0));
      const mark = card.getByTestId("sign-off-toggle");
      await expect(mark).toHaveAttribute("aria-pressed", "false");
      await pointAndClick(window, mark);
      await expect(mark).toHaveAttribute("aria-pressed", "true");
      await expect(card.getByTestId("sign-off-line")).toHaveAttribute("data-state", "checked");
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await pointAndClick(window, editor.getByTestId("calculated-figure-marker").first());
      await expect(
        window.locator(".calculated-figure-card").getByTestId("sign-off-line"),
      ).toHaveAttribute("data-state", "checked");
    } finally {
      await app.close();
    }
  });
}

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";

/** Acme's quarterly revenue, a year a page. */
const REPORT = buildPdf([
  { lines: ["Revenue by quarter, 2024", "Quarterly revenue was 289.4, 301.2, 309.8 and 330.6."] },
  { lines: ["Revenue by quarter, 2025", "Quarterly revenue was 341.5, 362.0 and 377.9."] },
]);

const WORDS = {
  en: {
    question: "Revenue by quarter?",
    chart: "Chart",
    chartFromTable: "Chart from table",
    bar: "Bar",
    line: "Line",
    showAsTable: "Show as table",
    showAsChart: "Show as chart",
    title: "Revenue by quarter ($ million)",
    menu: [
      "Show as table",
      "Show as line chart",
      "Show as pie chart",
      "Show as scatter chart",
      "Switch rows and columns",
      "Rename",
      "Delete",
    ],
    share: "of 2025",
    source: "values, each quoted from Acme",
    uncited: "1 with no Citation",
    noCitation: "No Citation",
    noUnit: "1 cell has no unit, so it isn’t drawn",
    noUnitCard: "No unit, so not drawn",
    noUnitNote: "no unit",
    uncitedSeveral: "3 with no Citation",
    position: (index: number) => `${index} of 3`,
    pieValues: "3 values, each quoted from Acme",
  },
  "zh-CN": {
    question: "按季度列出营业收入 revenue quarter",
    chart: "图表",
    chartFromTable: "用表格生成图表",
    bar: "柱状图",
    line: "折线图",
    showAsTable: "以表格显示",
    showAsChart: "以图表显示",
    title: "分季度营业收入（百万美元）",
    menu: [
      "以表格显示",
      "显示为折线图",
      "显示为饼图",
      "显示为散点图",
      "行列互换",
      "重命名",
      "删除",
    ],
    share: "占 2025 的",
    source: "个数值，均引自“Acme”",
    uncited: "1 个数值没有引用",
    noCitation: "没有引用",
    noUnit: "1 个单元格没有单位，未绘制",
    noUnitCard: "没有单位，未绘制",
    noUnitNote: "无单位",
    uncitedSeveral: "3 个数值没有引用",
    position: (index: number) => `第 ${index} 个，共 3 个`,
    pieValues: "3 个数值，均引自“Acme”",
  },
} as const;

type Language = keyof typeof WORDS;

let dataDir: string;
let sources: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  home = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
});

const setLanguage = (window: Page, language: Language) =>
  window.evaluate(
    (value) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: value },
      }),
    language,
  );

/** The app, in the language and at the width given, with the report to cite added once a model is set. */
async function openApp(language: Language, width: number) {
  await writeFile(join(sources, "Acme.pdf"), REPORT);
  const running = await launchApp(dataDir, { fakeChat: true, home });
  await dismissChatSetup(running.window);
  await setLanguage(running.window, language);
  await setWindowSize(running.app, running.window, width, 660);
  return running;
}

test("a chart cut at 500 values lists every row of its table in Show as table, and says how many it draws", async () => {
  const { app, window } = await openApp("en", 1100);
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
  await app.close();
});

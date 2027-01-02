/**
 * Shared setup, geometry, and workbook-tracing helpers for the Note figure, chart, and table
 * end-to-end specs (#4670). Uses the scripted stand-in for the User's own AI and the core's own
 * workbook engine rather than the removed assistant panel.
 */

import { expect, type Locator, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CalculatedFigure, Citation, CoreBridge, FigureInput } from "../src/core/api";
import { extractXlsx } from "../src/core/documents/formats/xlsx";
import type { Language } from "../src/core/language";
import { nameFormula, type WorkbookModel, workbookModel } from "../src/core/workbooks/model";
import { placeKey, WorkbookEngine } from "../src/core/workbooks/recalculate";
import { calculatedFigureNode } from "../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../src/shared/formula";
import { plainNumber } from "../src/shared/plainFigures";
import { parseCellRef } from "../src/shared/units";
import { WorkbookBuilder } from "../tests/helpers/financeWorkbooks";
import { xlsxOf } from "../tests/helpers/office";
import { buildPdf } from "../tests/helpers/pdf";
import { type ChainCell, traceChain, whatIf } from "../tests/helpers/workbookTrace";
import { addDocuments, documentIdOf, newMind, pointAndClick } from "./app";
import { askNoteOwnAi, writeOwnAiScenario } from "./ownAiStandIn";

/** Acme's quarterly revenue, a year a page. */
export const ACME_REPORT = buildPdf([
  { lines: ["Revenue by quarter, 2024", "Quarterly revenue was 289.4, 301.2, 309.8 and 330.6."] },
  { lines: ["Revenue by quarter, 2025", "Quarterly revenue was 341.5, 362.0 and 377.9."] },
]);

export const CHART_WORDS = {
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

export type ChartLanguage = keyof typeof CHART_WORDS;

/**
 * Adds Acme.pdf, opens a new Note, types a request into the Note's own box, and waits for the
 * scripted own AI to write the cited quarterly table (7 cited cells + 1 uncited Q4 2025 cell).
 */
export async function askForCitedTable(
  window: Page,
  scenarioDir: string,
  acmePath: string,
  language: ChartLanguage,
  options: { inMillions?: boolean; chineseQuarters?: boolean; prompt?: string } = {},
) {
  await addDocuments(window, [acmePath]);
  const acmeId = await documentIdOf(window, "Acme");
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await pointAndClick(window, editor);

  const fmt = (value: string) => (options.inMillions ? `$${value} million` : value);
  const entries = options.chineseQuarters
    ? [
        {
          docId: acmeId,
          quoteMatch: "289.4",
          text: "| 季度 | 2024 | 2025 |\n| --- | --- | --- |\n| 一季度 | 28,410.55 {{H}} | ",
        },
        { docId: acmeId, quoteMatch: "341.5", text: "35,120.08 {{H}} |\n" },
        { docId: acmeId, quoteMatch: "289.4", text: "| 二季度 | 29,876.31 {{H}} | " },
        { docId: acmeId, quoteMatch: "341.5", text: "37,005.62 {{H}} |\n" },
        { docId: acmeId, quoteMatch: "289.4", text: "| 三季度 | 30,615.90 {{H}} | " },
        { docId: acmeId, quoteMatch: "341.5", text: "38,770.43 {{H}} |\n" },
        { docId: acmeId, quoteMatch: "289.4", text: "| 四季度 | 32,980.44 {{H}} | 41,444.43 |" },
      ]
    : [
        {
          docId: acmeId,
          quoteMatch: "289.4",
          text: `| Quarter | 2024 | 2025 |\n| --- | --- | --- |\n| Q1 | ${fmt("289.4")} {{H}} | `,
        },
        { docId: acmeId, quoteMatch: "341.5", text: `${fmt("341.5")} {{H}} |\n` },
        { docId: acmeId, quoteMatch: "289.4", text: `| Q2 | ${fmt("301.2")} {{H}} | ` },
        { docId: acmeId, quoteMatch: "341.5", text: `${fmt("362.0")} {{H}} |\n` },
        { docId: acmeId, quoteMatch: "289.4", text: `| Q3 | ${fmt("309.8")} {{H}} | ` },
        { docId: acmeId, quoteMatch: "341.5", text: `${fmt("377.9")} {{H}} |\n` },
        {
          docId: acmeId,
          quoteMatch: "289.4",
          text: `| Q4 | ${fmt("330.6")} {{H}} | ${fmt("401.2")} |`,
        },
      ];

  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "note",
    join: "inline",
    entries,
  });
  await askNoteOwnAi(window, options.prompt ?? CHART_WORDS[language].question);
  const table = editor.locator("table");
  await expect(table.locator("tr")).toHaveCount(5);
  await expect(table.getByTestId("citation")).toHaveCount(7);
  return { editor, table };
}

/** The value of the chart at this row and column of its data. */
export const chartPoint = (chart: Locator, row: number, series: number) =>
  chart.locator(`[data-testid="chart-point"][data-point="${row}:${series}"]`);

/** Moves off any open chart card before hovering the next value. */
export async function hoverChartValue(window: Page, value: Locator): Promise<void> {
  await window.mouse.move(0, 0);
  await expect(window.getByTestId("chart-card")).toHaveCount(0);
  await value.hover();
}

/** Points inside a pie's slice: the middle of its box can lie in a neighbour. */
export async function pointAtSlice(window: Page, slice: Locator): Promise<void> {
  await window.mouse.move(0, 0);
  await expect(window.getByTestId("chart-card")).toHaveCount(0);
  const at = await slice.evaluate((element) => {
    const path = element as SVGPathElement;
    const centre = path.getPointAtLength(0);
    const arc = path.getPointAtLength(path.getTotalLength() / 2);
    const screen = path.getScreenCTM();
    if (!screen) return null;
    const inside = new DOMPoint(
      centre.x + (arc.x - centre.x) * 0.6,
      centre.y + (arc.y - centre.y) * 0.6,
    ).matrixTransform(screen);
    return { x: inside.x, y: inside.y };
  });
  if (!at) throw new Error("The slice isn't drawn.");
  await window.mouse.move(at.x, at.y, { steps: 5 });
}

/** Waits until the two boxes don't overlap: a card that grows in place settles first. */
export async function expectApart(a: Locator, b: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const [one, two] = [await a.boundingBox(), await b.boundingBox()];
      if (!one || !two) return "not on screen";
      const apart =
        one.x + one.width <= two.x ||
        two.x + two.width <= one.x ||
        one.y + one.height <= two.y ||
        two.y + two.height <= one.y;
      return apart ? "apart" : "overlapping";
    })
    .toBe("apart");
}

/** Waits until the first box lies inside the second: a card that grows in place settles first. */
export async function expectInside(inner: Locator, outer: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const [one, two] = [await inner.boundingBox(), await outer.boundingBox()];
      if (!one || !two) return "not on screen";
      const inside =
        one.x >= two.x - 1 &&
        one.x + one.width <= two.x + two.width + 1 &&
        one.y >= two.y - 1 &&
        one.y + one.height <= two.y + two.height + 1;
      return inside ? "inside" : "outside";
    })
    .toBe("inside");
}

export async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("It isn't on screen.");
  return box;
}

/** Presses Tab until focus is inside `within`, at most `tries` times. */
export async function tabInto(window: Page, within: Locator, tries = 40): Promise<void> {
  for (let press = 0; press < tries; press++) {
    if (await within.evaluate((element) => element.contains(document.activeElement))) return;
    await window.keyboard.press("Tab");
  }
  throw new Error("Tab never reached it.");
}

/** Inserts TipTap JSON blocks into the open Note editor (same path `e2e/signOff.spec.ts` uses). */
export async function insertIntoEditor(editor: Locator, blocks: unknown[]): Promise<void> {
  await editor.evaluate((dom, content) => {
    (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
  }, blocks);
}

/** Switches back to the Note's tab when a narrow window opened a Document in its place. */
export async function returnToMindTab(window: Page): Promise<void> {
  const tab = window.locator('[role="tab"][data-kind="mind"]').first();
  if ((await tab.count()) > 0) await pointAndClick(window, tab);
}

/**
 * Switches to the Note's tab via `ControlOrMeta+<index>` when a narrow window replaced it, keeping
 * the keyboard-only flow purely keyboard-driven.
 */
export async function returnToMindTabByKey(window: Page): Promise<void> {
  const index = await window
    .locator('[role="tab"]')
    .evaluateAll((tabs) => tabs.findIndex((tab) => tab.getAttribute("data-kind") === "mind"));
  if (index >= 0) await window.keyboard.press(`ControlOrMeta+${index + 1}`);
}

const quarterRows = (rows: [string, number, number][]) => [
  ["Region", "Units sold", "Revenue (USD)"],
  ...rows,
];

export const REGIONAL_SALES_REGIONS = ["North", "South", "East", "West"] as const;

const REGIONAL_QUARTERS: readonly {
  name: string;
  quarter: 1 | 2 | 3;
  rows: [string, number, number][];
}[] = [
  {
    name: "Q1 2026",
    quarter: 1,
    rows: [
      ["North", 1240, 22940],
      ["South", 980, 18130],
      ["East", 1415, 25330],
      ["West", 760, 14590],
    ],
  },
  {
    name: "Q2 2026",
    quarter: 2,
    rows: [
      ["North", 1270, 23510],
      ["South", 1065, 19720],
      ["East", 1390, 25010],
      ["West", 905, 17330],
    ],
  },
  {
    name: "Q3 2026",
    quarter: 3,
    rows: [
      ["North", 1250, 24010],
      ["South", 1090, 21000],
      ["East", 1420, 26200],
      ["West", 1030, 20610],
    ],
  },
];

export const REGIONAL_SALES_XLSX = xlsxOf(
  REGIONAL_QUARTERS.map((q) => ({ name: q.name, rows: quarterRows(q.rows) })),
);

/**
 * Builds the 4-region × 2-column TipTap table of calculated figures (totals from 3 quarterly cells,
 * growth from Q1 & Q3 cells) with real Citations against the added `Regional sales 2026.xlsx`.
 */
export async function buildRegionalSalesTable(
  window: Page,
  docName: string,
  language: Language,
): Promise<Record<string, unknown>> {
  const citedByKey = await window.evaluate(
    async ({ name, quarters }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const doc = (await core.listDocuments()).find((d) => d.name === name);
      if (!doc) throw new Error(`Document not found: ${name}`);
      const results = await core.searchPassages("North", {
        documentIds: [doc.id],
        limit: 50,
      });
      const out: Record<string, Citation> = {};
      for (const q of quarters) {
        for (const [region, units, revenue] of q.rows) {
          const line = `${region}\t${units}\t${revenue}`;
          const hit =
            results.find((r) => r.text.includes(line) && r.pageFrom === q.quarter) ??
            results.find((r) => r.text.includes(line));
          if (!hit) throw new Error(`Passage not found for ${q.name} ${region}`);
          const citation = await core.citePassage({ passageId: hit.passageId, text: line });
          if (!citation) throw new Error(`Citation failed for ${q.name} ${region}`);
          out[`${q.quarter}:${region}`] = citation;
        }
      }
      return out;
    },
    { name: docName, quarters: REGIONAL_QUARTERS },
  );

  const inputFor = (
    quarter: 1 | 2 | 3,
    region: string,
    rowIndex: number,
    revenue: number,
  ): FigureInput => {
    const sheet = REGIONAL_QUARTERS.find((q) => q.quarter === quarter)?.name ?? `Q${quarter} 2026`;
    const citation = citedByKey[`${quarter}:${region}`];
    if (!citation) throw new Error(`Missing citation for ${quarter}:${region}`);
    const chars = String(revenue);
    const at = citation.quote.lastIndexOf(chars);
    return {
      name: `q${quarter}`,
      label: `${region} revenue Q${quarter} 2026`,
      citation,
      number: {
        chars,
        at: at >= 0 ? at : 0,
        value: revenue,
        scale: 1,
        scaleWord: null,
        unit: { kind: "currency", code: "USD" },
        decimals: 0,
        approximate: false,
        reading: null,
      },
      cell: { sheet, ref: `C${rowIndex + 2}`, stored: revenue },
      unitStatement: null,
    };
  };

  const citeNode = (citation: Citation) => ({ type: "citation", attrs: citation });
  const headerCell = (label: string) => ({
    type: "tableHeader",
    content: [{ type: "paragraph", content: [{ type: "text", text: label }] }],
  });

  const rows = REGIONAL_SALES_REGIONS.map((region, rowIndex) => {
    const qValues = REGIONAL_QUARTERS.map((q) => {
      const found = q.rows.find(([r]) => r === region);
      if (!found) throw new Error(`Missing ${region} in ${q.name}`);
      return { quarter: q.quarter, revenue: found[2] };
    });
    const allInputs = qValues.map((q) => inputFor(q.quarter, region, rowIndex, q.revenue));
    const total = qValues.reduce((sum, q) => sum + q.revenue, 0);
    const totalFigure: CalculatedFigure = {
      label: `${region} total revenue Q1–Q3 2026 (USD)`,
      formula: "q1 + q2 + q3",
      inputs: allInputs,
      value: total,
      unit: { kind: "currency", code: "USD" },
      approximate: false,
      shown: `$${plainNumber(total)}`,
      show: { language, as: null, decimals: 0, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
    };

    const [q1, , q3] = qValues;
    if (!q1 || !q3) throw new Error(`Missing Q1/Q3 values for ${region}`);
    const growthInputs = [
      inputFor(q1.quarter, region, rowIndex, q1.revenue),
      inputFor(q3.quarter, region, rowIndex, q3.revenue),
    ];
    const growthValue = (q3.revenue - q1.revenue) / q1.revenue;
    const growthFigure: CalculatedFigure = {
      label: `${region} growth Q1 to Q3 2026 (%)`,
      formula: "(q3 - q1) / q1",
      inputs: growthInputs,
      value: growthValue,
      unit: { kind: "plain" },
      approximate: false,
      shown: `${(growthValue * 100).toFixed(1)}%`,
      show: { language, as: "percent", decimals: 1, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
    };

    return {
      type: "tableRow",
      content: [
        {
          type: "tableCell",
          content: [{ type: "paragraph", content: [{ type: "text", text: region }] }],
        },
        {
          type: "tableCell",
          content: [
            {
              type: "paragraph",
              content: [
                calculatedFigureNode(totalFigure, `total-${region}`),
                { type: "text", text: " " },
                ...allInputs.map((i) => citeNode(i.citation)),
              ],
            },
          ],
        },
        {
          type: "tableCell",
          content: [
            {
              type: "paragraph",
              content: [
                calculatedFigureNode(growthFigure, `growth-${region}`),
                { type: "text", text: " " },
                ...growthInputs.map((i) => citeNode(i.citation)),
              ],
            },
          ],
        },
      ],
    };
  });

  const headers =
    language === "zh-CN" ? ["地区", "总收入", "增长"] : ["Region", "Total revenue", "Growth"];
  return {
    type: "table",
    content: [{ type: "tableRow", content: headers.map(headerCell) }, ...rows],
  };
}

/**
 * Compact rental-property workbook whose Year 1 DSCR covenant formula returns text ("Breach"),
 * exercising `Operations!B18 = IF(B17>=MinDSCR,"OK","Breach")` and `Assumptions!B15`.
 */
export function rentalCovenantWorkbook(): WorkbookBuilder {
  const book = new WorkbookBuilder();
  const a = book.sheet("Assumptions");
  a.text("A1", "Assumption").text("B1", "Value");
  a.text("A3", "Purchase price").number("B3", 1_100_000, "money");
  a.text("A4", "Down payment %").number("B4", 0.25, "percent");
  a.text("A5", "Mortgage rate").number("B5", 0.07, "percent");
  a.text("A6", "Loan term (years)").number("B6", 25, "general");
  a.text("A7", "Number of units").number("B7", 8, "general");
  a.text("A8", "Monthly rent per unit").number("B8", 1_300, "money");
  a.text("A9", "Vacancy rate").number("B9", 0.07, "percent");
  a.text("A11", "Property tax % of price").number("B11", 0.012, "percent");
  a.text("A12", "Insurance per year").number("B12", 6_800, "money");
  a.text("A13", "Repairs % of rent collected").number("B13", 0.06, "percent");
  a.text("A15", "Minimum DSCR (lender)").number("B15", 1.35, "multiple");
  book
    .name("PurchasePrice", "Assumptions!$B$3")
    .name("MortgageRate", "Assumptions!$B$5")
    .name("Vacancy", "Assumptions!$B$9")
    .name("MinDSCR", "Assumptions!$B$15");

  const price = a.n("B3");
  const rate = a.n("B5");
  const loan = price * (1 - a.n("B4"));
  const payment = (loan * rate) / (1 - (1 + rate) ** -a.n("B6"));
  const l = book.sheet("Loan");
  l.text("A1", "Loan");
  l.text("A3", "Loan amount").formula("B3", "PurchasePrice*(1-Assumptions!B4)", loan, "money");
  l.text("A4", "Annual payment").formula(
    "B4",
    "PMT(MortgageRate,Assumptions!B6,-B3)",
    payment,
    "money",
  );

  const rent = a.n("B7") * a.n("B8") * 12;
  const vacancy = rent * a.n("B9");
  const collected = rent - vacancy;
  const tax = price * a.n("B11");
  const insurance = a.n("B12");
  const repairs = collected * a.n("B13");
  const expenses = tax + insurance + repairs;
  const noi = collected - expenses;
  const dscr = noi / payment;

  const o = book.sheet("Operations");
  o.text("A1", "Operating cash flow");
  o.text("A5", "Year").text("B5", "Year 1");
  o.text("A6", "Gross potential rent").formula(
    "B6",
    "Assumptions!B7*Assumptions!B8*12",
    rent,
    "money",
  );
  o.text("A7", "Vacancy loss").formula("B7", "B6*Vacancy", vacancy, "money");
  o.text("A8", "Rent collected").formula("B8", "B6-B7", collected, "money");
  o.text("A9", "Property tax").formula("B9", "PurchasePrice*Assumptions!B11", tax, "money");
  o.text("A10", "Insurance").formula("B10", "Assumptions!B12", insurance, "money");
  o.text("A11", "Repairs").formula("B11", "B8*Assumptions!$B$13", repairs, "money");
  o.text("A13", "Operating expenses").formula("B13", "SUM(B9:B11)", expenses, "money");
  o.text("A14", "Net operating income").formula("B14", "B8-B13", noi, "money");
  o.text("A15", "Debt service").formula("B15", "Loan!$B$4", payment, "money");
  o.text("A17", "DSCR").formula("B17", "B14/B15", dscr, "multiple");
  o.text("A18", "Covenant").formula(
    "B18",
    'IF(B17>=MinDSCR,"OK","Breach")',
    dscr >= a.n("B15") ? "OK" : "Breach",
  );
  return book;
}

export type WorkbookToolCall =
  | { tool: "trace_formulas"; cell: string; label: string }
  | {
      tool: "what_if";
      cell: string;
      label: string;
      changes: { input: string; value: string }[];
    };

function resolveWorkbookCell(model: WorkbookModel, ref: string): number {
  const bang = ref.indexOf("!");
  if (bang > 0) {
    const sheetName = ref.slice(0, bang).replace(/^'|'$/g, "");
    const parsed = parseCellRef(ref.slice(bang + 1));
    const sheet = model.byName.get(sheetName.toUpperCase());
    if (sheet && parsed) return placeKey(sheet, parsed.row, parsed.column);
  }
  const named = model.names.find((each) => each.name.toUpperCase() === ref.toUpperCase());
  if (named) {
    const parsed = nameFormula(named);
    if (parsed.kind === "reference") {
      const sheetName = parsed.sheet ?? named.sheet ?? "";
      const sheet = model.byName.get(sheetName.toUpperCase());
      if (sheet) return placeKey(sheet, parsed.range.top, parsed.range.left);
    }
  }
  throw new Error(`Workbook cell or name not found: ${ref}`);
}

function parseWhatIfValue(raw: string): { value: number; shown: string } {
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const num = Number(trimmed.slice(0, -1));
    if (!Number.isFinite(num)) throw new Error(`Invalid percent value: ${raw}`);
    return { value: num / 100, shown: `${num.toFixed(1)}%` };
  }
  const num = Number(trimmed.replace(/,/g, ""));
  if (!Number.isFinite(num)) throw new Error(`Invalid numeric value: ${raw}`);
  return { value: num, shown: trimmed };
}

function rowQuoteForCell(model: WorkbookModel, cell: ChainCell): string {
  const unit = cell.cell.unit;
  const sheet = model.byName.get(cell.sheet.toUpperCase());
  const firstInRow = sheet?.rowCells.get(cell.row)?.[0]?.shown ?? "";
  if (unit) {
    const lines = unit.text.split("\n");
    const exact =
      lines.find(
        (line) => line.includes(cell.shown) && (!firstInRow || line.includes(firstInRow)),
      ) ?? lines.find((line) => line.includes(cell.shown));
    if (exact) return exact;
  }
  return cell.shown;
}

/**
 * Runs IncarnaMind's real workbook formula engine (`workbookModel`, `traceChain`, `whatIf`) on an
 * added workbook using its live Document metadata and Citations, returning authentic
 * `CalculatedFigure` objects for Note insertion.
 */
export async function traceWorkbookFigures(
  window: Page,
  docName: string,
  bytes: Uint8Array,
  language: Language,
  calls: readonly WorkbookToolCall[],
): Promise<CalculatedFigure[]> {
  const { units } = await extractXlsx(bytes);
  const queries = [
    ...new Set(
      units.map((u) => {
        const line = u.text
          .split("\n")
          .map((l) => l.trim())
          .find((l) => l.length > 2);
        return line?.slice(0, 60) ?? u.label?.sheet ?? "a";
      }),
    ),
  ];

  const live = await window.evaluate(
    async ({ name, searchQueries }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const doc = (await core.listDocuments()).find((d) => d.name === name);
      if (!doc) throw new Error(`Workbook Document not found: ${name}`);
      const pageToPassage: Record<number, string> = {};
      for (const query of searchQueries) {
        const hits = await core.searchPassages(query, { documentIds: [doc.id], limit: 50 });
        for (const hit of hits) {
          const from = hit.pageFrom ?? 1;
          const to = hit.pageTo ?? from;
          for (let page = from; page <= to; page++) {
            pageToPassage[page] ??= hit.passageId;
          }
        }
      }
      return {
        documentId: doc.id,
        documentName: doc.name,
        contentHash: doc.contentHash,
        pageToPassage,
      };
    },
    { name: docName, searchQueries: queries },
  );

  const firstPassageId = Object.values(live.pageToPassage)[0];
  if (!firstPassageId) throw new Error(`No passages found for ${docName}`);
  const model = workbookModel(live.documentId, live.contentHash, units);
  if (!model) throw new Error(`Workbook kept no formulas: ${docName}`);
  const engine = new WorkbookEngine(model);

  const citeRequests = new Map<string, { passageId: string; text: string }>();
  const citeKeyOf = (cell: ChainCell) => `${cell.sheet}!${cell.ref}`;
  const queueCite = (cell: ChainCell) => {
    const key = citeKeyOf(cell);
    if (citeRequests.has(key)) return;
    const page = cell.cell.unit?.page ?? 1;
    const passageId = live.pageToPassage[page] ?? firstPassageId;
    citeRequests.set(key, { passageId, text: rowQuoteForCell(model, cell) });
  };

  const tracedCalls = await Promise.all(
    calls.map(async (call) => {
      const targetKey = resolveWorkbookCell(model, call.cell);
      const chain = await traceChain(engine, targetKey);
      queueCite(chain.target);
      for (const input of chain.inputs) queueCite(input);
      if (call.tool === "trace_formulas") return { call, chain, whatIfResult: null };
      const parsedChanges = call.changes.map((change) => {
        const inputKey = resolveWorkbookCell(model, change.input);
        const parsed = parseWhatIfValue(change.value);
        return { inputKey, ...parsed };
      });
      const outcome = await whatIf(
        engine,
        targetKey,
        parsedChanges.map((c) => ({ input: c.inputKey, value: c.value })),
      );
      if (!outcome.ok) {
        throw new Error(`what_if(${call.cell}) refused: ${outcome.why.kind}`);
      }
      return { call, chain, whatIfResult: { outcome, parsedChanges } };
    }),
  );

  const citationsByKey = await window.evaluate(
    async (entries) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const out: Record<string, Citation> = {};
      for (const [key, req] of entries) {
        const cited = await core.citePassage(req);
        if (!cited) throw new Error(`Failed to cite workbook cell ${key} (${req.text})`);
        out[key] = cited;
      }
      return out;
    },
    [...citeRequests.entries()],
  );

  const labelFor = (cell: ChainCell) =>
    cell.names.length > 0 ? `${cell.label} (${cell.names[0]})` : cell.label;

  const toFigureInput = (cell: ChainCell): FigureInput => {
    const key = citeKeyOf(cell);
    const citation = citationsByKey[key];
    if (!citation) throw new Error(`Missing citation for ${key}`);
    const isPercent = cell.shown.includes("%");
    const numValue = typeof cell.saved === "number" ? cell.saved : Number(cell.shown);
    const at = citation.quote.lastIndexOf(cell.shown);
    return {
      name: `${cell.sheet}_${cell.ref}`,
      label: labelFor(cell),
      citation,
      number: {
        chars: cell.shown,
        at: at >= 0 ? at : 0,
        value: numValue,
        scale: 1,
        scaleWord: null,
        unit: isPercent ? { kind: "percent" } : { kind: "plain" },
        decimals: cell.shown.includes(".")
          ? (cell.shown.split(".")[1]?.replace(/\D/g, "").length ?? 0)
          : 0,
        approximate: false,
        reading: null,
      },
      cell: { sheet: cell.sheet, ref: cell.ref, stored: numValue },
      unitStatement: null,
    };
  };

  return tracedCalls.map(({ call, chain, whatIfResult }): CalculatedFigure => {
    const target = chain.target;
    const isText = typeof target.value === "string";
    const targetKey = citeKeyOf(target);
    const targetCitation = citationsByKey[targetKey];
    if (!targetCitation) throw new Error(`Missing citation for target ${targetKey}`);
    const inputs = chain.inputs.map(toFigureInput);
    const steps = chain.steps
      .filter((s): s is ChainCell & { formula: string } => s.formula !== null)
      .map((s) => ({
        sheet: s.sheet,
        ref: s.ref,
        label: s.label,
        formula: s.formula,
        value: typeof s.value === "number" || typeof s.value === "string" ? s.value : s.shown,
      }));
    const changes = whatIfResult
      ? whatIfResult.parsedChanges.map((c) => {
          const matched = chain.inputs.find((i) => {
            const sheet = model.byName.get(i.sheet.toUpperCase());
            return sheet !== undefined && placeKey(sheet, i.row, i.column) === c.inputKey;
          });
          if (!matched) throw new Error(`Changed input not in traced inputs for ${call.cell}`);
          return {
            input: `${matched.sheet}_${matched.ref}`,
            value: c.value,
            shown: c.shown,
          };
        })
      : [];
    const value = whatIfResult
      ? whatIfResult.outcome.after
      : typeof target.value === "number" || typeof target.value === "string"
        ? target.value
        : target.shown;
    const shown = whatIfResult ? whatIfResult.outcome.after.toFixed(1) : target.shown;
    return {
      label: call.label,
      formula: "",
      inputs,
      value,
      unit: { kind: "plain" },
      approximate: false,
      shown,
      show: { language, as: null, decimals: 1, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
      workbook: {
        cell: {
          sheet: target.sheet,
          ref: target.ref,
          label: target.label,
          formula: target.formula ?? "",
          value,
          input: isText ? null : toFigureInput(target),
        },
        steps,
        formulaCells: whatIfResult ? whatIfResult.outcome.formulaCells : chain.formulaCells,
        moreInputs: chain.moreInputs,
        saved:
          typeof target.saved === "number" || typeof target.saved === "string"
            ? target.saved
            : target.shown,
        savedShown: target.shown,
        text: isText ? { value: String(target.value), citation: targetCitation } : null,
        changes,
        kept: [],
        engine: 1,
      },
    };
  });
}

/**
 * Combination charts (columns + line with right secondary value axis), irregular time-axis charts
 * (`c:dateAx`), and unsupported combo fallback boxes rendered identically on slides (.pptx) and
 * spreadsheets (.xlsx) in English and Simplified Chinese, light and dark themes (#4908).
 */
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { xlsxPackage } from "../tests/helpers/office";
import { pptxOf } from "../tests/helpers/pptx";
import { documentInAll, openAll, openDocumentFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  linkFolderFromSidebar,
  motionSettled,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

async function snap(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`), animations: "disabled" });
}

async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(async (value) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: value } });
  }, appearance);
  await expect
    .poll(() =>
      window.evaluate(
        () => document.documentElement.dataset.theme ?? document.documentElement.className,
      ),
    )
    .toContain(appearance === "dark" ? "dark" : "");
  await motionSettled(window);
}

const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const rel = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const relsXml = (items: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL_NS}">${items}</Relationships>`;

const titleXml = (t: string) =>
  `<c:title><c:tx><c:rich><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>${t}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;

const strCache = (items: readonly string[]) =>
  `<c:strCache><c:ptCount val="${items.length}"/>${items
    .map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)
    .join("")}</c:strCache>`;

const numCache = (items: readonly number[], fmt?: string) =>
  `<c:numCache>${fmt ? `<c:formatCode>${fmt}</c:formatCode>` : ""}<c:ptCount val="${items.length}"/>${items
    .map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)
    .join("")}</c:numCache>`;

const anchor = (c1: number, r1: number, c2: number, r2: number, id: number, rId: string) =>
  `<xdr:twoCellAnchor><xdr:from><xdr:col>${c1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${c2}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r2}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="Chart ${id}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${rId}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;

const sheetDrawing = (anchors: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">${anchors}</xdr:wsDr>`;

const frame = (x: number, y: number, cx: number, cy: number, id: number, rId: string) =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Chart ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rId}"/></a:graphicData></a:graphic></p:graphicFrame>`;

/** Columns at the month ends of 2024, and a table whose third row says "Forecast" instead of a date. */
function monthEndFixtures(lang: "en" | "zh"): { xlsx: Buffer; pptx: Buffer } {
  const words =
    lang === "zh"
      ? {
          date: "月末",
          sales: "销售额",
          monthEnds: "各月末销售额",
          withForecast: "销售额（含预测）",
          forecast: "预测",
          format: "yyyy&quot;年&quot;m&quot;月&quot;",
        }
      : {
          date: "Month end",
          sales: "Sales",
          monthEnds: "Sales at each month end",
          withForecast: "Sales with a forecast",
          forecast: "Forecast",
          format: "mmm-yy",
        };
  const sales = [42, 47, 51, 49, 58, 63];
  const dates = [45322, 45351, 45382, 45412, 45443, 45473];
  const mixed = [45322, 45351, words.forecast, 45412];
  const chart = (title: string, column: string, categories: readonly (number | string)[]) => {
    const last = categories.length + 1;
    const cells = categories
      .map((value, at) => `<c:pt idx="${at}"><c:v>${value}</c:v></c:pt>`)
      .join("");
    return `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml(title)}<c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Data!$B$1</c:f>${strCache([words.sales])}</c:strRef></c:tx><c:cat><c:numRef><c:f>Data!$${column}$2:$${column}$${last}</c:f><c:numCache><c:formatCode>${words.format}</c:formatCode><c:ptCount val="${categories.length}"/>${cells}</c:numCache></c:numRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$${last}</c:f>${numCache(sales.slice(0, categories.length))}</c:numRef></c:val></c:ser><c:axId val="10"/><c:axId val="20"/></c:barChart><c:dateAx><c:axId val="10"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:numFmt formatCode="${words.format}" sourceLinked="1"/><c:baseTimeUnit val="months"/></c:dateAx><c:valAx><c:axId val="20"/><c:axPos val="l"/><c:majorGridlines/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;
  };
  const charts = [
    { name: "chart1.xml", data: chart(words.monthEnds, "A", dates) },
    { name: "chart2.xml", data: chart(words.withForecast, "C", mixed) },
  ];
  const chartRels =
    rel("rId1", "chart", "../charts/chart1.xml") + rel("rId2", "chart", "../charts/chart2.xml");
  const text = (ref: string, value: string) =>
    `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const day = (ref: string, value: number | string | undefined) =>
    typeof value === "number"
      ? `<c r="${ref}" s="1"><v>${value}</v></c>`
      : value
        ? text(ref, value)
        : "";
  const rows = dates
    .map(
      (date, at) =>
        `<row r="${at + 2}">${day(`A${at + 2}`, date)}<c r="B${at + 2}"><v>${sales[at]}</v></c>${day(`C${at + 2}`, mixed[at])}</row>`,
    )
    .join("");
  const xlsx = xlsxPackage({
    sheets: [
      {
        name: "Data",
        xml: `<sheetData><row r="1">${text("A1", words.date)}${text("B1", words.sales)}${text("C1", words.date)}</row>${rows}</sheetData><drawing r:id="rId1"/>`,
        rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
      },
    ],
    styles: `<numFmts count="1"><numFmt numFmtId="170" formatCode="${words.format}"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="170" applyNumberFormat="1"/></cellXfs>`,
    parts: [
      {
        name: "xl/drawings/drawing1.xml",
        data: sheetDrawing(anchor(0, 8, 5, 24, 2, "rId1") + anchor(6, 8, 11, 24, 3, "rId2")),
      },
      { name: "xl/drawings/_rels/drawing1.xml.rels", data: relsXml(chartRels) },
      ...charts.map(({ name, data }) => ({ name: `xl/charts/${name}`, data })),
    ],
  });
  const pptx = pptxOf({
    slides: [
      {
        shapes:
          frame(250000, 500000, 4200000, 3900000, 2, "rId1") +
          frame(4650000, 500000, 4200000, 3900000, 3, "rId2"),
        rels: chartRels,
      },
    ],
    parts: charts.map(({ name, data }) => ({ name: `ppt/charts/${name}`, data })),
  });
  return { xlsx, pptx };
}

function buildFixtures(lang: "en" | "zh"): { xlsx: Buffer; pptx: Buffer } {
  const labels =
    lang === "zh"
      ? {
          periodCol: "季度",
          dateCol: "日期",
          comboTitle: "营收与利润率",
          rev: "营收",
          margin: "利润率",
          quarters: ["第一季", "第二季", "第三季", "第四季"],
          dateTitle: "不规则日期走势",
          reading: "水位读数",
          barDateTitle: "不规则日期柱图",
          calls: "靠泊次数",
          unsupportedTitle: "混合散点（不支持）",
        }
      : {
          periodCol: "Period",
          dateCol: "Date",
          comboTitle: "Revenue and Margin",
          rev: "Revenue",
          margin: "Margin",
          quarters: ["Q1", "Q2", "Q3", "Q4"],
          dateTitle: "Irregular Date Trend",
          reading: "Gauge level",
          barDateTitle: "Irregular Date Bars",
          calls: "Ship calls",
          unsupportedTitle: "Mixed Scatter (Unsupported)",
        };

  const revVals = [120, 180, 240, 300];
  const marginVals = [0.12, 0.18, 0.22, 0.28];
  // 1900 serials: 2024-03-01 = 45352, 2024-01-01 = 45292, 2024-01-02 = 45293 (out of order in data).
  const dateSerials = [45352, 45292, 45293];
  const dateVals = [280, 100, 150];

  const comboXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml(labels.comboTitle)}<c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Data!$B$1</c:f>${strCache([labels.rev])}</c:strRef></c:tx><c:cat><c:strRef><c:f>Data!$A$2:$A$5</c:f>${strCache(labels.quarters)}</c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$5</c:f>${numCache(revVals)}</c:numRef></c:val></c:ser><c:axId val="10"/><c:axId val="20"/></c:barChart><c:lineChart><c:grouping val="standard"/><c:ser><c:idx val="1"/><c:tx><c:strRef><c:f>Data!$C$1</c:f>${strCache([labels.margin])}</c:strRef></c:tx><c:val><c:numRef><c:f>Data!$C$2:$C$5</c:f>${numCache(marginVals)}</c:numRef></c:val></c:ser><c:axId val="30"/><c:axId val="40"/></c:lineChart><c:catAx><c:axId val="10"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/></c:catAx><c:catAx><c:axId val="30"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="1"/><c:axPos val="t"/></c:catAx><c:valAx><c:axId val="20"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/><c:max val="300"/></c:scaling><c:axPos val="l"/><c:majorGridlines/><c:numFmt formatCode="&quot;$&quot;#,##0" sourceLinked="0"/></c:valAx><c:valAx><c:axId val="40"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/><c:max val="0.3"/></c:scaling><c:axPos val="r"/><c:numFmt formatCode="0%" sourceLinked="0"/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;

  const dateLineXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml(labels.dateTitle)}<c:plotArea><c:lineChart><c:grouping val="standard"/><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Data!$F$1</c:f>${strCache([labels.reading])}</c:strRef></c:tx><c:cat><c:numRef><c:f>Data!$E$2:$E$4</c:f>${numCache(dateSerials, "yyyy-mm-dd")}</c:numRef></c:cat><c:val><c:numRef><c:f>Data!$F$2:$F$4</c:f>${numCache(dateVals)}</c:numRef></c:val></c:ser><c:axId val="10"/><c:axId val="20"/></c:lineChart><c:dateAx><c:axId val="10"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:numFmt formatCode="yyyy-mm-dd" sourceLinked="0"/></c:dateAx><c:valAx><c:axId val="20"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/><c:max val="300"/></c:scaling><c:axPos val="l"/><c:majorGridlines/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;

  const dateBarXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml(labels.barDateTitle)}<c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Data!$F$1</c:f>${strCache([labels.calls])}</c:strRef></c:tx><c:cat><c:numRef><c:f>Data!$E$2:$E$4</c:f>${numCache(dateSerials, "yyyy-mm-dd")}</c:numRef></c:cat><c:val><c:numRef><c:f>Data!$F$2:$F$4</c:f>${numCache(dateVals)}</c:numRef></c:val></c:ser><c:axId val="10"/><c:axId val="20"/></c:barChart><c:dateAx><c:axId val="10"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:numFmt formatCode="yyyy-mm-dd" sourceLinked="0"/></c:dateAx><c:valAx><c:axId val="20"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/><c:max val="300"/></c:scaling><c:axPos val="l"/><c:majorGridlines/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;

  const unsupportedComboXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml(labels.unsupportedTitle)}<c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:strRef>${strCache([labels.rev])}</c:strRef></c:tx><c:cat><c:strRef>${strCache(labels.quarters)}</c:strRef></c:cat><c:val><c:numRef>${numCache(revVals)}</c:numRef></c:val></c:ser></c:barChart><c:scatterChart><c:ser><c:idx val="1"/><c:tx><c:strRef>${strCache([labels.margin])}</c:strRef></c:tx><c:xVal><c:numRef>${numCache([1, 2, 3, 4])}</c:numRef></c:xVal><c:yVal><c:numRef>${numCache(marginVals)}</c:numRef></c:yVal></c:ser></c:scatterChart><c:catAx/><c:valAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;

  const sheetXml = [
    `<sheetData>`,
    `<row r="1"><c r="A1" t="inlineStr"><is><t>${labels.periodCol}</t></is></c><c r="B1" t="inlineStr"><is><t>${labels.rev}</t></is></c><c r="C1" t="inlineStr"><is><t>${labels.margin}</t></is></c><c r="E1" t="inlineStr"><is><t>${labels.dateCol}</t></is></c><c r="F1" t="inlineStr"><is><t>${labels.reading}</t></is></c></row>`,
    `<row r="2"><c r="A2" t="inlineStr"><is><t>${labels.quarters[0]}</t></is></c><c r="B2"><v>120</v></c><c r="C2"><v>0.12</v></c><c r="E2" s="1"><v>45352</v></c><c r="F2"><v>280</v></c></row>`,
    `<row r="3"><c r="A3" t="inlineStr"><is><t>${labels.quarters[1]}</t></is></c><c r="B3"><v>180</v></c><c r="C3"><v>0.18</v></c><c r="E3" s="1"><v>45292</v></c><c r="F3"><v>100</v></c></row>`,
    `<row r="4"><c r="A4" t="inlineStr"><is><t>${labels.quarters[2]}</t></is></c><c r="B4"><v>240</v></c><c r="C4"><v>0.22</v></c><c r="E4" s="1"><v>45293</v></c><c r="F4"><v>150</v></c></row>`,
    `<row r="5"><c r="A5" t="inlineStr"><is><t>${labels.quarters[3]}</t></is></c><c r="B5"><v>300</v></c><c r="C5"><v>0.28</v></c></row>`,
    `</sheetData><drawing r:id="rId1"/>`,
  ].join("");

  const drawing = sheetDrawing(
    anchor(0, 6, 5, 19, 2, "rId1") +
      anchor(6, 6, 11, 19, 3, "rId2") +
      anchor(0, 20, 5, 32, 4, "rId3"),
  );

  const xlsx = xlsxPackage({
    sheets: [
      { name: "Data", xml: sheetXml, rels: rel("rId1", "drawing", "../drawings/drawing1.xml") },
    ],
    styles: `<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs>`,
    parts: [
      { name: "xl/drawings/drawing1.xml", data: drawing },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: relsXml(
          rel("rId1", "chart", "../charts/chart1.xml") +
            rel("rId2", "chart", "../charts/chart2.xml") +
            rel("rId3", "chart", "../charts/chart3.xml"),
        ),
      },
      { name: "xl/charts/chart1.xml", data: comboXml },
      { name: "xl/charts/chart2.xml", data: dateLineXml },
      { name: "xl/charts/chart3.xml", data: dateBarXml },
    ],
  });

  const pptx = pptxOf({
    slides: [
      {
        shapes:
          frame(250000, 500000, 4200000, 3900000, 2, "rId1") +
          frame(4650000, 500000, 4200000, 3900000, 3, "rId2"),
        rels:
          rel("rId1", "chart", "../charts/chart1.xml") +
          rel("rId2", "chart", "../charts/chart2.xml"),
      },
      {
        shapes: frame(914400, 500000, 7315200, 3900000, 4, "rId3"),
        rels: rel("rId3", "chart", "../charts/chart3.xml"),
      },
    ],
    parts: [
      { name: "ppt/charts/chart1.xml", data: comboXml },
      { name: "ppt/charts/chart2.xml", data: dateLineXml },
      { name: "ppt/charts/chart3.xml", data: unsupportedComboXml },
    ],
  });

  return { xlsx, pptx };
}

let dataDir: string;
let linkedDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  linkedDir = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(linkedDir);
});

test("renders dual-axis combo charts, irregular time axes, and unsupported slide combo boxes across xlsx and pptx in EN and zh-CN, light and dark", async () => {
  test.setTimeout(180_000);
  const en = buildFixtures("en");
  const zh = buildFixtures("zh");
  await writeFile(join(linkedDir, "Combo Sheet EN.xlsx"), en.xlsx);
  await writeFile(join(linkedDir, "Combo Deck EN.pptx"), en.pptx);
  await writeFile(join(linkedDir, "Combo Sheet ZH.xlsx"), zh.xlsx);
  await writeFile(join(linkedDir, "Combo Deck ZH.pptx"), zh.pptx);

  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await linkFolderFromSidebar(app, window, linkedDir);

    await openAll(window);
    for (const name of ["Combo Sheet EN", "Combo Deck EN", "Combo Sheet ZH", "Combo Deck ZH"]) {
      await expect(documentInAll(window, name)).toBeVisible({ timeout: 30_000 });
    }

    // 1. English workbook: combo chart (columns + line + right % axis) beside irregular-date charts.
    await openDocumentFromAll(window, "Combo Sheet EN");
    const sheetCharts = window.getByTestId("viewer-sheet-chart");
    await expect(sheetCharts).toHaveCount(3, { timeout: 20_000 });
    const comboSheet = sheetCharts.first();
    await expect(comboSheet).toHaveAttribute("data-chart-kind", "combo");
    await expect(comboSheet.locator('rect[data-series-kind="column"]')).toHaveCount(4);
    await expect(comboSheet.locator('circle[data-series-kind="line"]')).toHaveCount(4);
    await expect(
      comboSheet.locator('text[data-axis="secondary"]', { hasText: "30%" }),
    ).toBeVisible();
    await snap(window, "sheet-combo-date-en-light");

    await setAppearance(window, "dark");
    await snap(window, "sheet-combo-date-en-dark");
    await setAppearance(window, "light");

    // 2. English slide: same combo chart beside irregular-date line chart + slide 2 unsupported box.
    await openDocumentFromAll(window, "Combo Deck EN");
    const slideCharts = window.locator(".slide-chart");
    await expect(slideCharts).toHaveCount(2, { timeout: 20_000 });
    await expect(slideCharts.first().locator('rect[data-series-kind="column"]')).toHaveCount(4);
    await expect(slideCharts.first().locator('circle[data-series-kind="line"]')).toHaveCount(4);
    await expect(
      slideCharts.first().locator('text[data-axis="secondary"]', { hasText: "30%" }),
    ).toBeVisible();
    await expect(
      slideCharts.nth(1).locator("text[data-date-tick]", { hasText: "2024-02-01" }),
    ).toBeVisible();
    // Slide 2 shows the fallback box for column + scatter (never half a chart).
    await expect(window.locator(".slide-chart-missing")).toHaveCount(1);
    await snap(window, "slide-combo-date-en-light");

    await setAppearance(window, "dark");
    await snap(window, "slide-combo-date-en-dark");
    await setAppearance(window, "light");

    // 3. Simplified Chinese workbook & slide (light and dark).
    await setLanguage(window, "zh-CN");
    await openDocumentFromAll(window, "Combo Sheet ZH");
    await expect(window.getByTestId("viewer-sheet-chart")).toHaveCount(3, { timeout: 20_000 });
    await snap(window, "sheet-combo-date-zh-light");
    await setAppearance(window, "dark");
    await snap(window, "sheet-combo-date-zh-dark");
    await setAppearance(window, "light");

    await openDocumentFromAll(window, "Combo Deck ZH");
    await expect(window.locator(".slide-chart")).toHaveCount(2, { timeout: 20_000 });
    await expect(window.locator(".slide-chart-missing")).toHaveCount(1);
    await snap(window, "slide-combo-date-zh-light");
    await setAppearance(window, "dark");
    await snap(window, "slide-combo-date-zh-dark");
  } finally {
    await app.close();
  }
});

// protects=in the app, columns at month ends have their own month's name under them and a "Forecast" row keeps its column, in sheets and slides, English and Chinese; fails_when=31 January is labelled Feb-24 or the Forecast column is missing
test("names month ends by their month and keeps a Forecast row's column, in xlsx and pptx, EN and zh-CN, light and dark", async () => {
  test.setTimeout(180_000);
  for (const lang of ["en", "zh"] as const) {
    const { xlsx, pptx } = monthEndFixtures(lang);
    await writeFile(join(linkedDir, `Month Sheet ${lang}.xlsx`), xlsx);
    await writeFile(join(linkedDir, `Month Deck ${lang}.pptx`), pptx);
  }
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await linkFolderFromSidebar(app, window, linkedDir);
    for (const lang of ["en", "zh"] as const) {
      const months =
        lang === "en"
          ? ["Jan-24", "Feb-24", "Mar-24", "Apr-24", "May-24", "Jun-24"]
          : ["2024年1月", "2024年2月", "2024年3月", "2024年4月", "2024年5月", "2024年6月"];
      if (lang === "zh") await setLanguage(window, "zh-CN");
      for (const kind of ["Sheet", "Deck"] as const) {
        const name = `Month ${kind} ${lang}`;
        await openAll(window);
        await expect(documentInAll(window, name)).toBeVisible({ timeout: 30_000 });
        await openDocumentFromAll(window, name);
        const charts =
          kind === "Sheet"
            ? window.getByTestId("viewer-sheet-chart")
            : window.locator(".slide-chart");
        await expect(charts).toHaveCount(2, { timeout: 20_000 });
        const named = charts.first().locator("text[data-date-tick]");
        const shown = await named.allTextContents();
        expect(shown[0]).toBe(months[0]);
        for (const label of shown) expect(months).toContain(label);
        await expect(charts.first().locator('rect[data-series-kind="column"]')).toHaveCount(6);
        await expect(charts.nth(1).locator('rect[data-series-kind="column"]')).toHaveCount(4);
        await expect(
          charts.nth(1).locator("text", { hasText: lang === "en" ? /^Forecast$/ : /^预测$/ }),
        ).toHaveCount(1);
        for (const theme of ["light", "dark"] as const) {
          await setAppearance(window, theme);
          await snap(window, `${kind.toLowerCase()}-month-ends-${lang}-${theme}`);
        }
        await setAppearance(window, "light");
      }
    }
  } finally {
    await app.close();
  }
});

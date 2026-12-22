/**
 * End-to-end tests for spreadsheet chart gaps (#4925):
 * - Daily dates under `yyyy-mm` show once per change (`c:catAx`) or refine to `yyyy-mm-dd` (`c:dateAx`).
 * - Narrow charts with `tickLblSkip = 1` skip labels instead of cutting "Q1 2023" to "Q1…".
 * - Pie percentages honour `0.0%` and show alongside values when both are enabled.
 * - Blank/shorter category ranges stay empty (no position numbers).
 * - Impossible ISO date `2024-02-31` stays literal text, and bare `<c:date1904/>` means on.
 * - A stack beside clustered columns, a deleted second axis, the file's own axis step and short dates.
 * - "Select source cells" moves keyboard focus to the selected cells when its own button scrolls away.
 */
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { xlsxPackage } from "../tests/helpers/office";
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

const titleXml = (text: string) =>
  `<c:title><c:tx><c:rich><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>${text}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;

const anchor = (
  rId: string,
  id: number,
  name: string,
  c0: number,
  r0: number,
  c1: number,
  r1: number,
) =>
  `<xdr:twoCellAnchor><xdr:from><xdr:col>${c0}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r0}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${c1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="${name}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${rId}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;

const wsDr = (items: string[]) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">${items.join("")}</xdr:wsDr>`;

function buildWorkbook(): Buffer {
  // Style 1: yyyy-mm, Style 2: "$"#,##0, Style 3: Excel's built-in short date
  const styles =
    `<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm"/><numFmt numFmtId="165" formatCode="&quot;$&quot;#,##0"/></numFmts>` +
    `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
    `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/></cellXfs>`;

  // Sheet 1: Daily dates (90 days Jan-Mar 2013 in A1:B90) + 8 quarters in C1:D8.
  const quarters = [
    ["Q1 2023", 12],
    ["Q2 2023", 18],
    ["Q3 2023", 15],
    ["Q4 2023", 24],
    ["Q1 2024", 21],
    ["Q2 2024", 29],
    ["Q3 2024", 26],
    ["Q4 2024", 34],
  ] as const;
  const sheet1Rows = Array.from({ length: 90 }, (_, i) => {
    const r = i + 1;
    const q = quarters[i];
    const qCells = q
      ? `<c r="C${r}" t="inlineStr"><is><t>${q[0]}</t></is></c><c r="D${r}"><v>${q[1]}</v></c>`
      : "";
    return `<row r="${r}"><c r="A${r}" s="1"><v>${41275 + i}</v></c><c r="B${r}"><v>${30 + (i % 17) * 3}</v></c>${qCells}</row>`;
  }).join("");

  // Chart 1: 90 daily points under yyyy-mm (c:catAx) -> shows 2013-01, 2013-02, 2013-03 once each.
  const chart1 = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml("Daily yyyy-mm (Months)")}<c:plotArea><c:lineChart><c:grouping val="standard"/><c:ser><c:idx val="0"/><c:tx><c:v>Daily</c:v></c:tx><c:cat><c:numRef><c:f>'Daily &amp; Narrow'!$A$1:$A$90</c:f></c:numRef></c:cat><c:val><c:numRef><c:f>'Daily &amp; Narrow'!$B$1:$B$90</c:f></c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:majorGridlines/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;

  // Chart 2: 20 daily points inside Jan 2013 under yyyy-mm (c:dateAx) -> refines to yyyy-mm-dd.
  const chart2 = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml("Daily yyyy-mm (One Month)")}<c:plotArea><c:lineChart><c:grouping val="standard"/><c:ser><c:idx val="0"/><c:tx><c:v>Jan</c:v></c:tx><c:cat><c:numRef><c:f>'Daily &amp; Narrow'!$A$1:$A$20</c:f></c:numRef></c:cat><c:val><c:numRef><c:f>'Daily &amp; Narrow'!$B$1:$B$20</c:f></c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart><c:dateAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/></c:dateAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:majorGridlines/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;

  // Chart 3: Narrow column chart with tickLblSkip=1 -> skips cleanly instead of "Q1…".
  const chart3 = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml("Narrow Quarters (skip=1)")}<c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:tx><c:v>Output</c:v></c:tx><c:cat><c:strRef><c:f>'Daily &amp; Narrow'!$C$1:$C$8</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>'Daily &amp; Narrow'!$D$1:$D$8</c:f></c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:tickLblSkip val="1"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:majorGridlines/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;

  // Sheet 2: Pie (0.0% + value & percent), blank/short names, impossible ISO date, bare date1904.
  const sheet2Rows = [
    `<row r="1"><c r="A1" t="inlineStr"><is><t>North</t></is></c><c r="B1" s="2"><v>100</v></c><c r="C1" t="inlineStr"><is><t>Jan</t></is></c><c r="D1"><v>12</v></c><c r="E1" t="d"><v>2024-02-29</v></c><c r="F1"><v>14</v></c></row>`,
    `<row r="2"><c r="A2" t="inlineStr"><is><t>South</t></is></c><c r="B2" s="2"><v>200</v></c><c r="D2"><v>24</v></c><c r="E2" t="d"><v>2024-02-31</v></c><c r="F2"><v>26</v></c></row>`,
    `<row r="3"><c r="C3" t="inlineStr"><is><t>Mar</t></is></c><c r="D3"><v>18</v></c></row>`,
    `<row r="4"><c r="D4"><v>30</v></c></row>`,
  ].join("");

  const chart4 = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml("Pie Value & 0.0%")}<c:plotArea><c:pieChart><c:ser><c:idx val="0"/><c:tx><c:v>Share</c:v></c:tx><c:cat><c:strRef><c:f>'Pie &amp; Dates'!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>'Pie &amp; Dates'!$B$1:$B$2</c:f></c:numRef></c:val></c:ser><c:dLbls><c:numFmt formatCode="0.0%" sourceLinked="0"/><c:showVal val="1"/><c:showPercent val="1"/></c:dLbls></c:pieChart></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;

  const chart5 = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml("Blank & Short Names")}<c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:tx><c:v>Units</c:v></c:tx><c:cat><c:strRef><c:f>'Pie &amp; Dates'!$C$1:$C$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>'Pie &amp; Dates'!$D$1:$D$4</c:f></c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:majorGridlines/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;

  const chart6 = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml("Impossible ISO Date")}<c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:tx><c:v>Count</c:v></c:tx><c:cat><c:strRef><c:f>'Pie &amp; Dates'!$E$1:$E$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>'Pie &amp; Dates'!$F$1:$F$2</c:f></c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:majorGridlines/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;

  const chart7 = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:date1904/><c:chart>${titleXml("Bare date1904")}<c:plotArea><c:lineChart><c:grouping val="standard"/><c:ser><c:idx val="0"/><c:tx><c:v>1904</c:v></c:tx><c:cat><c:numRef><c:numCache><c:formatCode>yyyy-mm-dd</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>0</c:v></c:pt><c:pt idx="1"><c:v>10</c:v></c:pt></c:numCache></c:numRef></c:cat><c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>15</c:v></c:pt><c:pt idx="1"><c:v>25</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:majorGridlines/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;

  // Sheet 3: Scatter placeholder at rows 2..15 whose source cells are far below at A120:B124.
  const sheet3Rows = [
    `<row r="1"><c r="A1" t="inlineStr"><is><t>Top</t></is></c><c r="B1"><v>1</v></c></row>`,
    ...Array.from({ length: 6 }, (_, i) => {
      const r = 120 + i;
      return `<row r="${r}"><c r="A${r}"><v>${(i + 1) * 10}</v></c><c r="B${r}"><v>${(i + 1) * 5}</v></c></row>`;
    }),
  ].join("");
  const scatterXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml("Far Source Scatter")}<c:plotArea><c:scatterChart><c:ser><c:idx val="0"/><c:xVal><c:numRef><c:f>'Source Focus'!$A$120:$A$124</c:f></c:numRef></c:xVal><c:yVal><c:numRef><c:f>'Source Focus'!$B$120:$B$124</c:f></c:numRef></c:yVal></c:ser></c:scatterChart></c:plotArea></c:chart></c:chartSpace>`;

  // Sheet 4: a stack beside clustered columns, a deleted second axis, majorUnit and short dates.
  const regions = [
    ["North", 42, 18, 12, 45292],
    ["South", 56, 24, 9, 45299],
    ["East", 38, 15, 20, 45306],
    ["West", 61, 27, 14, 45313],
  ] as const;
  const sheet4Rows = regions
    .map(
      ([name, plan, online, store, day], at) =>
        `<row r="${at + 1}"><c r="A${at + 1}" t="inlineStr"><is><t>${name}</t></is></c><c r="B${at + 1}"><v>${plan}</v></c><c r="C${at + 1}"><v>${online}</v></c><c r="D${at + 1}"><v>${store}</v></c><c r="E${at + 1}" s="3"><v>${day}</v></c></row>`,
    )
    .join("");
  const axisSer = (at: number, name: string, column: string, names = "A") =>
    `<c:ser><c:idx val="${at}"/><c:tx><c:v>${name}</c:v></c:tx><c:cat><c:strRef><c:f>'Axis Gaps'!$${names}$1:$${names}$4</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>'Axis Gaps'!$${column}$1:$${column}$4</c:f></c:numRef></c:val></c:ser>`;
  const columns = (grouping: string, series: string) =>
    `<c:barChart><c:barDir val="col"/><c:grouping val="${grouping}"/>${series}<c:axId val="1"/><c:axId val="2"/></c:barChart>`;
  const axisChart = (title: string, groups: string, valueAxis = "", more = "", names = "catAx") =>
    `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${titleXml(title)}<c:plotArea>${groups}<c:${names}><c:axId val="1"/><c:scaling/><c:axPos val="b"/></c:${names}><c:valAx><c:axId val="2"/><c:scaling/><c:axPos val="l"/><c:majorGridlines/>${valueAxis}</c:valAx>${more}</c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;
  const axisCharts = [
    axisChart(
      "Plan Beside Sales by Channel",
      columns("clustered", axisSer(0, "Plan", "B")) +
        columns("stacked", axisSer(1, "Online", "C") + axisSer(2, "Store", "D")),
    ),
    axisChart(
      "Second Axis Deleted",
      `${columns("clustered", axisSer(0, "Plan", "B"))}<c:lineChart><c:grouping val="standard"/>${axisSer(1, "Online", "C")}<c:axId val="3"/><c:axId val="4"/></c:lineChart>`,
      "",
      `<c:catAx><c:axId val="3"/><c:scaling/><c:delete val="1"/><c:axPos val="b"/></c:catAx><c:valAx><c:axId val="4"/><c:scaling/><c:delete val="1"/><c:axPos val="r"/></c:valAx>`,
    ),
    axisChart(
      "Steps of 25",
      columns("clustered", axisSer(0, "Plan", "B")),
      `<c:majorUnit val="25"/>`,
    ),
    axisChart("Weekly Dates", columns("clustered", axisSer(0, "Plan", "B", "E")), "", "", "dateAx"),
  ];

  return xlsxPackage({
    styles,
    sheets: [
      {
        name: "Daily & Narrow",
        xml: `<sheetData>${sheet1Rows}</sheetData><drawing r:id="rId1"/>`,
        rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
      },
      {
        name: "Pie & Dates",
        xml: `<sheetData>${sheet2Rows}</sheetData><drawing r:id="rId1"/>`,
        rels: rel("rId1", "drawing", "../drawings/drawing2.xml"),
      },
      {
        name: "Source Focus",
        xml: `<sheetData>${sheet3Rows}</sheetData><drawing r:id="rId1"/>`,
        rels: rel("rId1", "drawing", "../drawings/drawing3.xml"),
      },
      {
        name: "Axis Gaps",
        xml: `<sheetData>${sheet4Rows}</sheetData><drawing r:id="rId1"/>`,
        rels: rel("rId1", "drawing", "../drawings/drawing4.xml"),
      },
    ],
    parts: [
      {
        name: "xl/drawings/drawing1.xml",
        data: wsDr([
          anchor("rId1", 2, "DailyMonths", 4, 1, 9, 14),
          anchor("rId2", 3, "DailyOneMonth", 9, 1, 14, 14),
          anchor("rId3", 4, "NarrowQuarters", 4, 15, 8, 27),
        ]),
      },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: relsXml(
          [
            rel("rId1", "chart", "../charts/chart1.xml"),
            rel("rId2", "chart", "../charts/chart2.xml"),
            rel("rId3", "chart", "../charts/chart3.xml"),
          ].join(""),
        ),
      },
      { name: "xl/charts/chart1.xml", data: chart1 },
      { name: "xl/charts/chart2.xml", data: chart2 },
      { name: "xl/charts/chart3.xml", data: chart3 },
      {
        name: "xl/drawings/drawing2.xml",
        data: wsDr([
          anchor("rId1", 5, "PieBoth", 0, 5, 6, 18),
          anchor("rId2", 6, "BlankNames", 6, 5, 12, 18),
          anchor("rId3", 7, "BadIsoDate", 0, 19, 6, 31),
          anchor("rId4", 8, "Bare1904", 6, 19, 12, 31),
        ]),
      },
      {
        name: "xl/drawings/_rels/drawing2.xml.rels",
        data: relsXml(
          [
            rel("rId1", "chart", "../charts/chart4.xml"),
            rel("rId2", "chart", "../charts/chart5.xml"),
            rel("rId3", "chart", "../charts/chart6.xml"),
            rel("rId4", "chart", "../charts/chart7.xml"),
          ].join(""),
        ),
      },
      { name: "xl/charts/chart4.xml", data: chart4 },
      { name: "xl/charts/chart5.xml", data: chart5 },
      { name: "xl/charts/chart6.xml", data: chart6 },
      { name: "xl/charts/chart7.xml", data: chart7 },
      {
        name: "xl/drawings/drawing3.xml",
        data: wsDr([anchor("rId1", 9, "FarScatter", 3, 1, 9, 14)]),
      },
      {
        name: "xl/drawings/_rels/drawing3.xml.rels",
        data: relsXml(rel("rId1", "chart", "../charts/chart8.xml")),
      },
      { name: "xl/charts/chart8.xml", data: scatterXml },
      {
        name: "xl/drawings/drawing4.xml",
        data: wsDr([
          anchor("rId1", 10, "StackBeside", 0, 5, 6, 18),
          anchor("rId2", 11, "DeletedAxis", 6, 5, 12, 18),
          anchor("rId3", 12, "OwnStep", 0, 19, 6, 31),
          anchor("rId4", 13, "ShortDates", 6, 19, 12, 31),
        ]),
      },
      {
        name: "xl/drawings/_rels/drawing4.xml.rels",
        data: relsXml(
          axisCharts
            .map((_, at) => rel(`rId${at + 1}`, "chart", `../charts/chart${at + 9}.xml`))
            .join(""),
        ),
      },
      ...axisCharts.map((data, at) => ({ name: `xl/charts/chart${at + 9}.xml`, data })),
    ],
  });
}

test("spreadsheet chart gaps: daily yyyy-mm, narrow skip=1, pie 0.0%+value, blank names, bad ISO, bare date1904, and source-cells focus (#4925)", async () => {
  test.setTimeout(120_000);
  const dataDir = await createDataFolder();
  const sourceDir = await createDataFolder();
  await writeFile(join(sourceDir, "Chart Gaps.xlsx"), buildWorkbook());
  const linkedSource = await realpath(sourceDir);

  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1280, 860);
    await linkFolderFromSidebar(app, window, linkedSource);
    await openAll(window);
    await expect(documentInAll(window, "Chart Gaps")).toBeVisible({ timeout: 20_000 });
    await openDocumentFromAll(window, "Chart Gaps");

    const viewer = window.getByTestId("viewer-sheet");

    // Sheet 1: Daily & Narrow
    await expect(viewer.getByTestId("viewer-sheet-chart")).toHaveCount(3, { timeout: 15_000 });
    const chartTexts = async (index: number) =>
      viewer.getByTestId("viewer-sheet-chart").nth(index).locator("svg text").allTextContents();

    // Chart 1: daily yyyy-mm across Jan/Feb/Mar shows each month once.
    const c1 = await chartTexts(0);
    expect(c1.filter((t) => t === "2013-01")).toHaveLength(1);
    expect(c1.filter((t) => t === "2013-02")).toHaveLength(1);
    expect(c1.filter((t) => t === "2013-03")).toHaveLength(1);

    // Chart 2: single-month daily yyyy-mm refines to yyyy-mm-dd (zero duplicate 2013-01).
    const c2 = await chartTexts(1);
    expect(c2.filter((t) => t === "2013-01")).toHaveLength(0);
    expect(c2.filter((t) => /^2013-01-\d{2}$/.test(t)).length).toBeGreaterThanOrEqual(3);

    // Chart 3: narrow chart with tickLblSkip=1 skips quarterly labels without cutting to "Q1…".
    const c3 = await chartTexts(2);
    expect(c3.some((t) => t.includes("…"))).toBe(false);
    expect(c3.filter((t) => /^Q[1-4] 202[34]$/.test(t)).length).toBeGreaterThanOrEqual(2);

    await snap(window, "gaps-daily-narrow-en-light");
    if (SCREENSHOTS) {
      await setAppearance(window, "dark");
      await snap(window, "gaps-daily-narrow-en-dark");
      await setLanguage(window, "zh-CN");
      await snap(window, "gaps-daily-narrow-zh-dark");
      await setAppearance(window, "light");
      await snap(window, "gaps-daily-narrow-zh-light");
      await setLanguage(window, "en");
    }

    // Sheet 2: Pie, Blanks & Dates
    await window.getByRole("tab", { name: "Pie & Dates" }).click();
    await expect(viewer.getByTestId("viewer-sheet-chart")).toHaveCount(4, { timeout: 15_000 });

    const c4 = await chartTexts(0);
    expect(c4).toContain("$100, 33.3%");
    expect(c4).toContain("$200, 66.7%");

    const c5 = await chartTexts(1);
    expect(c5).toContain("Jan");
    expect(c5).toContain("Mar");
    expect(c5).not.toContain("2");
    expect(c5).not.toContain("4");

    const c6 = await chartTexts(2);
    expect(c6).toContain("2024-02-29");
    expect(c6).toContain("2024-02-31");
    expect(c6).not.toContain("2024-03-02");

    const c7 = await chartTexts(3);
    expect(c7).toContain("1904-01-01");

    await snap(window, "gaps-pie-dates-en-light");
    if (SCREENSHOTS) {
      await setAppearance(window, "dark");
      await snap(window, "gaps-pie-dates-en-dark");
      await setLanguage(window, "zh-CN");
      await snap(window, "gaps-pie-dates-zh-dark");
      await setAppearance(window, "light");
      await snap(window, "gaps-pie-dates-zh-light");
      await setLanguage(window, "en");
    }

    // Sheet 4: the stack is one column, the deleted axis is gone, the step and the short dates are the file's.
    await window.getByRole("tab", { name: "Axis Gaps" }).click();
    await expect(viewer.getByTestId("viewer-sheet-chart")).toHaveCount(4, { timeout: 15_000 });
    const lefts = await viewer
      .getByTestId("viewer-sheet-chart")
      .nth(0)
      .locator('svg rect[data-series-kind="column"]')
      .evaluateAll((rects) => rects.map((rect) => rect.getAttribute("x")));
    expect(lefts).toHaveLength(12);
    expect(lefts.slice(8)).toEqual(lefts.slice(4, 8));
    expect(new Set(lefts).size).toBe(8);
    await expect(
      viewer.getByTestId("viewer-sheet-chart").nth(1).locator('svg [data-axis="secondary"]'),
    ).toHaveCount(0);
    expect(await chartTexts(2)).toEqual(expect.arrayContaining(["0", "25", "50", "75"]));
    const shortDate = await viewer.locator('td[data-ref="E1"]').innerText();
    expect(await chartTexts(3)).toContain(shortDate.trim());

    await snap(window, "gaps-axes-en-light");
    if (SCREENSHOTS) {
      await setAppearance(window, "dark");
      await snap(window, "gaps-axes-en-dark");
      await setLanguage(window, "zh-CN");
      await snap(window, "gaps-axes-zh-dark");
      await setAppearance(window, "light");
      await snap(window, "gaps-axes-zh-light");
      await setLanguage(window, "en");
    }

    // Sheet 3: "Select source cells" scrolls its own button out of view and moves focus to selected cells.
    await window.getByRole("tab", { name: "Source Focus" }).click();
    const selectSource = viewer.getByTestId("viewer-sheet-chart-source");
    await expect(selectSource).toBeVisible({ timeout: 15_000 });
    await selectSource.focus();
    await window.keyboard.press("Enter");

    // Placeholder scrolled out of view and unmounted; target cells A120:B124 are selected.
    await expect(selectSource).toHaveCount(0);
    await expect(viewer.locator('td[data-ref="A120"]')).toHaveAttribute("data-selected", "");
    await expect(viewer.locator('td[data-ref="B124"]')).toHaveAttribute("data-selected", "");

    // Keyboard focus is on the grid's keyboard handler (not lost to document.body), so ArrowDown works immediately.
    const activeTestId = await window.evaluate(
      () => document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName,
    );
    expect(activeTestId).toBe("viewer-grid-keys");

    await window.keyboard.press("ArrowDown");
    await expect(viewer.locator('td[data-ref="B125"]')).toHaveAttribute("data-selected", "");
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
    await removeDataFolder(sourceDir);
  }
});

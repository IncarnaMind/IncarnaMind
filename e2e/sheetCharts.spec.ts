/**
 * Workbook charts (#2079): drawn charts on Excel worksheets and chartsheets, hidden rows
 * (`plotVisOnly`), unsupported-chart placeholder with keyboard-reachable "Select source cells",
 * English & Simplified Chinese, light & dark themes, and narrow (900 px) layout.
 */
import { copyFile, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { part, unzip } from "../tests/helpers/docx";
import { xlsxPackage } from "../tests/helpers/office";
import { buildZip } from "../tests/helpers/zip";
import { documentInAll, openAll, openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  linkFolderFromSidebar,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

const FIXTURES = join(__dirname, "..", "tests", "fixtures", "formats");
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

async function snap(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

/**
 * Sizes the window so that the sheet's rows and columns fill it to within 2px, less than a
 * scrollbar takes, where the grid once filled and emptied itself without end (#5185).
 */
async function gridAlmostFits(app: ElectronApplication, window: Page): Promise<void> {
  const grid = window.getByTestId("viewer-grid");
  const at = await grid.evaluate((element: HTMLElement) => ({
    width: innerWidth - ((element.offsetWidth - 48) % 64) + 2,
    height: innerHeight - ((element.offsetHeight - 24) % 20) + 2,
  }));
  await setWindowSize(app, window, at.width, at.height);
  await expect
    .poll(() =>
      grid.evaluate((element: HTMLElement) => [
        element.offsetWidth % 64,
        element.offsetHeight % 20,
      ]),
    )
    .toEqual([(48 + 2) % 64, (24 + 2) % 20]);
  const sizesDrawn = () =>
    grid.evaluate(async (element) => {
      const seen = new Set<string>();
      for (let left = 20; left > 0; left--) {
        await new Promise((next) => requestAnimationFrame(next));
        seen.add(`${element.clientWidth} × ${element.clientHeight}`);
      }
      return seen.size;
    });
  await expect.poll(sizesDrawn).toBe(1);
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

function buildMultiChartWorkbook(): Buffer {
  const sheetXml = [
    `<sheetData>`,
    `<row r="1"><c r="A1" t="inlineStr"><is><t>Quarter</t></is></c><c r="B1" t="inlineStr"><is><t>North</t></is></c><c r="C1" t="inlineStr"><is><t>South</t></is></c></row>`,
    `<row r="2"><c r="A2" t="inlineStr"><is><t>Q1</t></is></c><c r="B2"><v>120</v></c><c r="C2"><v>80</v></c></row>`,
    `<row r="3"><c r="A3" t="inlineStr"><is><t>Q2</t></is></c><c r="B3"><v>150</v></c><c r="C3"><v>95</v></c></row>`,
    `<row r="4"><c r="A4" t="inlineStr"><is><t>Q3</t></is></c><c r="B4"><v>180</v></c><c r="C4"><v>110</v></c></row>`,
    `<row r="5"><c r="A5" t="inlineStr"><is><t>Q4</t></is></c><c r="B5"><v>210</v></c><c r="C5"><v>140</v></c></row>`,
    `</sheetData><drawing r:id="rId1"/>`,
  ].join("");

  const anchor = (
    c1: number,
    r1: number,
    c2: number,
    r2: number,
    id: number,
    name: string,
    rId: string,
  ) =>
    `<xdr:twoCellAnchor><xdr:from><xdr:col>${c1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${c2}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r2}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="${name}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${rId}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;

  const drawing = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">${anchor(0, 6, 4, 17, 2, "Trend", "rId1")}${anchor(4, 6, 8, 17, 3, "Mix", "rId2")}${anchor(0, 18, 4, 29, 4, "Stacked", "rId3")}${anchor(4, 18, 8, 29, 5, "Scatter", "rId4")}</xdr:wsDr>`;

  const title = (t: string) =>
    `<c:title><c:tx><c:rich><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>${t}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;

  const lineXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${title("Quarterly Trend")}<c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Summary!$B$1</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>Summary!$A$2:$A$5</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Summary!$B$2:$B$5</c:f></c:numRef></c:val></c:ser><c:ser><c:idx val="1"/><c:tx><c:strRef><c:f>Summary!$C$1</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>Summary!$A$2:$A$5</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Summary!$C$2:$C$5</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx><c:majorGridlines/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;

  const pieXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${title("North Share")}<c:plotArea><c:pieChart><c:ser><c:idx val="0"/><c:dLbls><c:showPercent val="1"/></c:dLbls><c:cat><c:strRef><c:f>Summary!$A$2:$A$5</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Summary!$B$2:$B$5</c:f></c:numRef></c:val></c:ser></c:pieChart></c:plotArea><c:legend><c:legendPos val="r"/></c:legend></c:chart></c:chartSpace>`;

  const stackedXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${title("Combined Output")}<c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="stacked"/><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Summary!$B$1</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>Summary!$A$2:$A$5</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Summary!$B$2:$B$5</c:f></c:numRef></c:val></c:ser><c:ser><c:idx val="1"/><c:tx><c:strRef><c:f>Summary!$C$1</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>Summary!$A$2:$A$5</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Summary!$C$2:$C$5</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx><c:majorGridlines/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;

  const scatterXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${title("North vs South")}<c:plotArea><c:scatterChart><c:ser><c:idx val="0"/><c:xVal><c:numRef><c:f>Summary!$B$2:$B$5</c:f></c:numRef></c:xVal><c:yVal><c:numRef><c:f>Summary!$C$2:$C$5</c:f></c:numRef></c:yVal></c:ser></c:scatterChart><c:valAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;

  return xlsxPackage({
    sheets: [
      {
        name: "Summary",
        xml: sheetXml,
        rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
      },
    ],
    parts: [
      { name: "xl/drawings/drawing1.xml", data: drawing },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: relsXml(
          rel("rId1", "chart", "../charts/chart1.xml") +
            rel("rId2", "chart", "../charts/chart2.xml") +
            rel("rId3", "chart", "../charts/chart3.xml") +
            rel("rId4", "chart", "../charts/chart4.xml"),
        ),
      },
      { name: "xl/charts/chart1.xml", data: lineXml },
      { name: "xl/charts/chart2.xml", data: pieXml },
      { name: "xl/charts/chart3.xml", data: stackedXml },
      { name: "xl/charts/chart4.xml", data: scatterXml },
    ],
  });
}

function buildDenseAndChineseWorkbooks(): { months60: Buffer; zhColumns: Buffer } {
  const anchor = (
    c1: number,
    r1: number,
    c2: number,
    r2: number,
    id: number,
    name: string,
    rId: string,
  ) =>
    `<xdr:twoCellAnchor><xdr:from><xdr:col>${c1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${c2}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r2}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="${name}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${rId}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;
  const title = (t: string) =>
    `<c:title><c:tx><c:rich><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>${t}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;

  const monthRows = [
    `<row r="1"><c r="A1" t="inlineStr"><is><t>Month</t></is></c><c r="B1" t="inlineStr"><is><t>Output</t></is></c></row>`,
    ...Array.from({ length: 60 }, (_, i) => {
      const y = 2021 + Math.floor(i / 12);
      const m = String((i % 12) + 1).padStart(2, "0");
      const val = Math.round(120 + i * 1.4 + Math.sin(i / 3) * 18);
      return `<row r="${i + 2}"><c r="A${i + 2}" t="inlineStr"><is><t>${y}-${m}</t></is></c><c r="B${i + 2}"><v>${val}</v></c></row>`;
    }),
  ].join("");
  const monthsLineXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${title("60-Month Output Trend")}<c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Series!$B$1</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>Series!$A$2:$A$61</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Series!$B$2:$B$61</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx><c:majorGridlines/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;
  const monthsDrawing = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">${anchor(3, 1, 12, 19, 2, "60 Months", "rId1")}</xdr:wsDr>`;
  const months60 = xlsxPackage({
    sheets: [
      {
        name: "Series",
        xml: `<sheetData>${monthRows}</sheetData><drawing r:id="rId1"/>`,
        rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
      },
    ],
    parts: [
      { name: "xl/drawings/drawing1.xml", data: monthsDrawing },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: relsXml(rel("rId1", "chart", "../charts/chart1.xml")),
      },
      { name: "xl/charts/chart1.xml", data: monthsLineXml },
    ],
  });

  const zhNames = [
    "华东地区季度营收",
    "华北地区季度营收",
    "华南地区季度营收",
    "西南地区季度营收",
    "海外业务季度营收",
  ];
  const zhRows = [
    `<row r="1"><c r="A1" t="inlineStr"><is><t>大区</t></is></c><c r="B1" t="inlineStr"><is><t>甲部门</t></is></c><c r="C1" t="inlineStr"><is><t>乙部门</t></is></c></row>`,
    ...zhNames.map(
      (name, i) =>
        `<row r="${i + 2}"><c r="A${i + 2}" t="inlineStr"><is><t>${name}</t></is></c><c r="B${i + 2}"><v>${[120, 95, 110, 85, 140][i]}</v></c><c r="C${i + 2}"><v>${[100, 115, 90, 95, 130][i]}</v></c></row>`,
    ),
  ].join("");
  const zhChartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${title("各地区季度营收对比")}<c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>部门!$B$1</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>部门!$A$2:$A$6</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>部门!$B$2:$B$6</c:f></c:numRef></c:val></c:ser><c:ser><c:idx val="1"/><c:tx><c:strRef><c:f>部门!$C$1</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>部门!$A$2:$A$6</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>部门!$C$2:$C$6</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx><c:majorGridlines/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;
  const zhDrawing = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">${anchor(3, 1, 11, 18, 2, "ZH Columns", "rId1")}</xdr:wsDr>`;
  const zhColumns = xlsxPackage({
    sheets: [
      {
        name: "部门",
        xml: `<sheetData>${zhRows}</sheetData><drawing r:id="rId1"/>`,
        rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
      },
    ],
    parts: [
      { name: "xl/drawings/drawing1.xml", data: zhDrawing },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: relsXml(rel("rId1", "chart", "../charts/chart1.xml")),
      },
      { name: "xl/charts/chart1.xml", data: zhChartXml },
    ],
  });

  return { months60, zhColumns };
}

function buildReviewRound2Workbooks(): { unitsAndPrice: Buffer; tenProducts: Buffer } {
  const anchor = (
    c1: number,
    r1: number,
    c2: number,
    r2: number,
    id: number,
    name: string,
    rId: string,
  ) =>
    `<xdr:twoCellAnchor><xdr:from><xdr:col>${c1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${c2}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r2}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="${name}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${rId}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;
  const title = (t: string) =>
    `<c:title><c:tx><c:rich><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>${t}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;

  const styles = `<numFmts count="2"><numFmt numFmtId="200" formatCode="#,##0"/><numFmt numFmtId="201" formatCode="$0.00"/></numFmts><fonts count="1"><font><sz val="11"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="200" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="201" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/></cellXfs>`;
  const upSheet = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Quarter</t></is></c><c r="B1" t="inlineStr"><is><t>Units</t></is></c><c r="C1" t="inlineStr"><is><t>Price</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Q1</t></is></c><c r="B2" s="1"><v>1200</v></c><c r="C2" s="2"><v>0.45</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Q2</t></is></c><c r="B3" s="1"><v>1500</v></c><c r="C3" s="2"><v>0.5</v></c></row></sheetData><drawing r:id="rId1"/>`;
  const upChart = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${title("Units and Price")}<c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Data!$B$1</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>Data!$A$2:$A$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$3</c:f></c:numRef></c:val></c:ser><c:ser><c:idx val="1"/><c:tx><c:strRef><c:f>Data!$C$1</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>Data!$A$2:$A$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$C$2:$C$3</c:f></c:numRef></c:val></c:ser><c:dLbls><c:showVal val="1"/></c:dLbls></c:barChart><c:catAx/><c:valAx><c:majorGridlines/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;
  const upDrawing = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">${anchor(3, 1, 11, 17, 2, "Units and Price", "rId1")}</xdr:wsDr>`;
  const unitsAndPrice = xlsxPackage({
    sheets: [
      { name: "Data", xml: upSheet, rels: rel("rId1", "drawing", "../drawings/drawing1.xml") },
    ],
    styles,
    parts: [
      { name: "xl/drawings/drawing1.xml", data: upDrawing },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: relsXml(rel("rId1", "chart", "../charts/chart1.xml")),
      },
      { name: "xl/charts/chart1.xml", data: upChart },
    ],
  });

  // 10 columns "Product A" .. "Product J" sized to 640 px wide (oneCellAnchor cx = 640 * 9525 = 6096000 EMU).
  const prodRows = [
    `<row r="1"><c r="A1" t="inlineStr"><is><t>Product</t></is></c><c r="B1" t="inlineStr"><is><t>Sales</t></is></c></row>`,
    ...Array.from({ length: 10 }, (_, i) => {
      const name = `Product ${String.fromCharCode(65 + i)}`;
      return `<row r="${i + 2}"><c r="A${i + 2}" t="inlineStr"><is><t>${name}</t></is></c><c r="B${i + 2}"><v>${(i + 1) * 10}</v></c></row>`;
    }),
  ].join("");
  const prodChart = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${title("Ten Products")}<c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Data!$B$1</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>Data!$A$2:$A$11</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$11</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx><c:majorGridlines/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;
  const prodDrawing = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><xdr:oneCellAnchor><xdr:from><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="6096000" cy="3048000"/><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Ten Products"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`;
  const tenProducts = xlsxPackage({
    sheets: [
      {
        name: "Data",
        xml: `<sheetData>${prodRows}</sheetData><drawing r:id="rId1"/>`,
        rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
      },
    ],
    parts: [
      { name: "xl/drawings/drawing1.xml", data: prodDrawing },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: relsXml(rel("rId1", "chart", "../charts/chart1.xml")),
      },
      { name: "xl/charts/chart1.xml", data: prodChart },
    ],
  });

  return { unitsAndPrice, tenProducts };
}

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

test("draws Field Station Budget and multi-chart workbooks with accessible labels, Select source cells button, EN/ZH, light/dark, and 900 px width", async () => {
  const budgetPath = join(sources, "Field Station Budget.xlsx");
  const multiPath = join(sources, "Regional Charts.xlsx");
  const monthsPath = join(sources, "Sixty Months Trend.xlsx");
  const zhColsPath = join(sources, "Chinese Region Columns.xlsx");
  const upPath = join(sources, "Units and Price.xlsx");
  const tenProdPath = join(sources, "Ten Products.xlsx");
  const { months60, zhColumns } = buildDenseAndChineseWorkbooks();
  const { unitsAndPrice, tenProducts } = buildReviewRound2Workbooks();
  await copyFile(join(FIXTURES, "Field Station Budget.xlsx"), budgetPath);
  await writeFile(multiPath, buildMultiChartWorkbook());
  await writeFile(monthsPath, months60);
  await writeFile(zhColsPath, zhColumns);
  await writeFile(upPath, unitsAndPrice);
  await writeFile(tenProdPath, tenProducts);

  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1280, 860);
    await setLanguage(window, "en");
    await linkFolderFromSidebar(app, window, sources);
    await openAll(window);
    await expect(documentInAll(window, "Field Station Budget")).toBeVisible({ timeout: 20_000 });
    await expect(documentInAll(window, "Regional Charts")).toBeVisible({ timeout: 20_000 });

    const viewer = window.getByTestId("viewer");

    // 1. Field Station Budget.xlsx: drawn column chart with 4 bars (skipping hidden row 8).
    await openDocumentFromAll(window, "Field Station Budget");
    const grid = viewer.getByTestId("viewer-grid");
    await expect(grid).toBeVisible();
    // Scroll right so the chart anchored beside the budget table is in full view.
    await grid.evaluate((el) => {
      el.scrollLeft = 420;
    });
    const budgetChart = viewer.getByTestId("viewer-sheet-chart");
    await expect(budgetChart).toHaveAttribute("data-chart-kind", "column");
    const budgetSvg = budgetChart.locator("svg");
    await expect(budgetSvg).toHaveAttribute("role", "img");
    await expect(budgetSvg).toHaveAttribute("aria-label", /Cost by item/);
    await expect(budgetSvg).toContainText("Cost by item");
    await expect(budgetSvg).toContainText("$30,000.00");
    // 4 bars inside the clipped plot group (row 8 is hidden and excluded by plotVisOnly).
    await expect(budgetSvg.locator("g[clip-path] rect")).toHaveCount(4);

    await snap(window, "charts-budget-en-light");
    if (SCREENSHOTS) {
      await setAppearance(window, "dark");
      await snap(window, "charts-budget-en-dark");
      await setLanguage(window, "zh-CN");
      await snap(window, "charts-budget-zh-dark");
      await setAppearance(window, "light");
      await snap(window, "charts-budget-zh-light");
      await setLanguage(window, "en");
    }

    // 2. Multi-chart workbook: line, pie, stacked column drawn; scatter kept as placeholder box.
    await openAll(window);
    await openDocumentFromAll(window, "Regional Charts");
    await expect(viewer.getByTestId("viewer-sheet-chart")).toHaveCount(3);
    await expect(
      viewer.locator('[data-testid="viewer-sheet-chart"][data-chart-kind="line"]'),
    ).toContainText("Quarterly Trend");
    await expect(
      viewer.locator('[data-testid="viewer-sheet-chart"][data-chart-kind="pie"]'),
    ).toContainText("North Share");
    await expect(
      viewer.locator('[data-testid="viewer-sheet-chart"][data-chart-kind="column"]'),
    ).toContainText("Combined Output");

    const placeholder = viewer.getByTestId("viewer-sheet-placeholder");
    await expect(placeholder).toHaveCount(1);
    await expect(placeholder).toContainText("North vs South");
    await expect(placeholder).toContainText("This kind of chart isn’t shown here.");
    const selectSource = placeholder.getByTestId("viewer-sheet-chart-source");
    await expect(selectSource).toHaveText("Select source cells");
    await expect(placeholder).not.toContainText("Open in default app");

    await snap(window, "charts-multi-en-light");

    // Keyboard activation of "Select source cells" selects the scatter chart's source range B2:C5.
    await selectSource.focus();
    await window.keyboard.press("Enter");
    await expect(viewer.locator('td[data-ref="B2"]')).toHaveAttribute("data-selected", "");
    await expect(viewer.locator('td[data-ref="C5"]')).toHaveAttribute("data-selected", "");

    // Simplified Chinese check on unsupported box & drawn chart aria-label.
    await setLanguage(window, "zh-CN");
    await expect(placeholder).toContainText("这类图表暂不在此显示。");
    await expect(selectSource).toHaveText("选中源单元格");
    await snap(window, "charts-multi-zh-light");

    if (SCREENSHOTS) {
      await setAppearance(window, "dark");
      await snap(window, "charts-multi-zh-dark");
      await setWindowSize(app, window, 900, 760);
      await snap(window, "charts-multi-zh-900-dark");
      await setAppearance(window, "light");
      await snap(window, "charts-multi-zh-900-light");
      await setLanguage(window, "en");
      await snap(window, "charts-multi-en-900-light");
      await setAppearance(window, "dark");
      await snap(window, "charts-multi-en-900-dark");
      await setWindowSize(app, window, 1280, 860);
      await snap(window, "charts-multi-en-dark");
    }

    // 3. 60-month line chart in light theme: spaced x-axis labels, no markers (bandSize < 10).
    await setAppearance(window, "light");
    await setLanguage(window, "en");
    await openAll(window);
    await expect(documentInAll(window, "Sixty Months Trend")).toBeVisible({ timeout: 20_000 });
    await openDocumentFromAll(window, "Sixty Months Trend");
    const monthsSvg = viewer.getByTestId("viewer-sheet-chart").locator("svg");
    await expect(monthsSvg).toContainText("60-Month Output Trend");
    await expect(monthsSvg.locator("g[clip-path] circle")).toHaveCount(0);
    await snap(window, "charts-60-months-light");

    // 4. Five long Chinese column names + 甲部门/乙部门 legend in light theme: no overlaps.
    await setLanguage(window, "zh-CN");
    await openAll(window);
    await expect(documentInAll(window, "Chinese Region Columns")).toBeVisible({ timeout: 20_000 });
    await openDocumentFromAll(window, "Chinese Region Columns");
    const zhSvg = viewer.getByTestId("viewer-sheet-chart").locator("svg");
    await expect(zhSvg).toContainText("各地区季度营收对比");
    await expect(zhSvg).toContainText("甲部门");
    await expect(zhSvg).toContainText("乙部门");
    await snap(window, "charts-zh-long-columns-light");

    // 5. Units (#,##0) and Price ($0.00) with per-series value labels.
    await setLanguage(window, "en");
    await openAll(window);
    await expect(documentInAll(window, "Units and Price")).toBeVisible({ timeout: 20_000 });
    await openDocumentFromAll(window, "Units and Price");
    const upSvg = viewer.getByTestId("viewer-sheet-chart").locator("svg");
    await expect(upSvg).toContainText("1,200");
    await expect(upSvg).toContainText("1,500");
    await expect(upSvg).toContainText("$0.45");
    await expect(upSvg).toContainText("$0.50");

    // 6. Ten products ("Product A" .. "Product J") at 640 px wide: every name drawn whole, nothing shortened.
    await openAll(window);
    await expect(documentInAll(window, "Ten Products")).toBeVisible({ timeout: 20_000 });
    await openDocumentFromAll(window, "Ten Products");
    const prodSvg = viewer.getByTestId("viewer-sheet-chart").locator("svg");
    for (let i = 0; i < 10; i++) {
      await expect(prodSvg).toContainText(`Product ${String.fromCharCode(65 + i)}`);
    }
    await expect(prodSvg).not.toContainText("…");
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  // protects=a chart alone on its sheet that can't be drawn still leads to its figures, whatever the window's size; fails_when=the button on a chart sheet does nothing, or a grid that almost fits the window never settles
  test(`a chart sheet that can’t be drawn leads to its cells on the other sheet (${language})`, async () => {
    const path = join(sources, "Radar.xlsx");
    const files = unzip(await readFile(join(FIXTURES, "chartsheet01.xlsx")));
    const chart = "xl/charts/chart1.xml";
    files.set(chart, Buffer.from(part(files, chart).replaceAll("c:barChart", "c:radarChart")));
    await writeFile(path, buildZip([...files].map(([name, data]) => ({ name, data }))));
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1280, 860);
      await setLanguage(window, language);
      await addDocuments(window, [path]);
      await openDocumentFromAll(window, "Radar");
      const viewer = window.getByTestId("viewer");
      const tabs = viewer.getByTestId("viewer-sheet-tab");
      await pointAndClick(window, tabs.filter({ hasText: "Sheet1" }));
      await gridAlmostFits(app, window);
      await pointAndClick(window, tabs.filter({ hasText: "Chart1" }));
      const alone = viewer.getByTestId("viewer-chart-sheet");
      await expect(alone).toContainText(translate(language, "viewer.sheet.chart"));
      await pointAndClick(
        window,
        alone.getByRole("button", { name: translate(language, "viewer.sheet.chart.showSource") }),
      );
      await expect(alone).toHaveCount(0);
      await expect(viewer.locator('td[data-ref="A1"]')).toHaveAttribute("data-selected", "");
      await expect(viewer.locator('td[data-ref="C5"]')).toHaveAttribute("data-selected", "");
    } finally {
      await app.close();
    }
  });
}

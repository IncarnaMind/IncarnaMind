/**
 * Workbook charts (#2079): reading DrawingML charts from Excel workbooks against live cells,
 * worked formula values, hidden/filtered rows (`plotVisOnly`), number formats, axis bounds/log/
 * reverse orientation, blank handling (`dispBlanksAs`), unsupported kinds, external links, point
 * limits, chartsheets, and unchanged indexing/search output.
 */
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import type { Workbook } from "../../src/core/documents/formats/grid";
import { formatNumber } from "../../src/core/documents/formats/numberText";
import { readChartWithFallback } from "../../src/core/documents/formats/officeChart";
import { cellIndex } from "../../src/core/documents/formats/sheetLayout";
import { extractXlsx, readWorkbook } from "../../src/core/documents/formats/xlsx";
import {
  createWorkbookCellIndex,
  createWorkbookChartResolver,
  readWorkbookChart,
  readWorkbookChartPart,
  type WorkedCellMap,
  workbookColourContext,
  workedCellMapFromUnits,
} from "../../src/core/documents/formats/xlsxChartSource";
import { openPackage } from "../../src/core/documents/formats/zip";
import { axisScaleFor } from "../../src/renderer/src/viewer/charts/chartScale";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  createSourceFolder,
  linkAndProcess,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { xlsxPackage } from "../helpers/office";
import { buildZip } from "../helpers/zip";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../fixtures/formats/${name}`, import.meta.url)));

const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const rel = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const relsXml = (items: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL_NS}">${items}</Relationships>`;

const oneChartDrawing = (chartRelId = "rId1", name = "Chart 1") =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><xdr:twoCellAnchor><xdr:from><xdr:col>4</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>10</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>14</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="${name}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${chartRelId}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`;

function workbookWithChart(input: {
  sheetName?: string;
  sheetXml: string;
  chartXml: string;
  styles?: string;
  extraSheets?: { name: string; xml: string }[];
}): Uint8Array {
  const sheetName = input.sheetName ?? "Data";
  const bytes = xlsxPackage({
    sheets: [
      {
        name: sheetName,
        xml: `${input.sheetXml}<drawing r:id="rId1"/>`,
        rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
      },
      ...(input.extraSheets ?? []),
    ],
    ...(input.styles ? { styles: input.styles } : {}),
    parts: [
      { name: "xl/drawings/drawing1.xml", data: oneChartDrawing() },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: relsXml(rel("rId1", "chart", "../charts/chart1.xml")),
      },
      { name: "xl/charts/chart1.xml", data: input.chartXml },
    ],
  });
  return new Uint8Array(bytes);
}

describe("workbook charts (#2079)", () => {
  test("Field Station Budget.xlsx draws 4 visible points (skipping hidden row 8) with currency axis limits", async () => {
    const bytes = fixture("Field Station Budget.xlsx");
    const workbook = await readWorkbook(bytes, undefined, {});
    const budget = workbook.sheets[0];
    const chartDrawing = budget?.layout?.drawings.find((d) => d.kind === "chart");
    expect(chartDrawing?.chartPart).toBe("xl/charts/chart1.xml");
    if (!chartDrawing?.chartPart) throw new Error("Missing chartPart");

    const zip = openPackage(bytes);
    const result = await readWorkbookChartPart(zip, chartDrawing.chartPart, workbook);
    expect(result.kind).toBe("chart");
    if (result.kind !== "chart") return;

    expect(result.data.kind).toBe("column");
    expect(result.data.title).toBe("Cost by item");
    expect(result.data.categories).toEqual([
      "Tide gauges (twelve)",
      "Boat hire",
      "Survey staff, two seasons of fieldwork along the northern estuary",
      "Contingency",
    ]);
    expect(result.data.series).toHaveLength(1);
    expect(result.data.series[0]?.name).toBe("Cost");
    expect(result.data.series[0]?.values).toEqual([18450.5, 7200, 26100, 6250]);
    expect(result.data.axisFormat).toBe('"$"#,##0.00');
    expect(result.source).toEqual({ sheet: "Budget", top: 5, bottom: 9, left: 2, right: 2 });

    const vals = (result.data.series[0]?.values ?? []).filter((v): v is number => v !== null);
    const scale = axisScaleFor(0, Math.max(...vals));
    expect(scale.min).toBe(0);
    expect(scale.max).toBe(30000);
    expect(formatNumber(scale.max, result.data.axisFormat ?? "")).toBe("$30,000.00");
  });

  test("prefers live cells over stale chart cache and honours plotVisOnly for hidden & filtered rows and columns", async () => {
    const sheetXml = [
      `<sheetPr filterMode="1"/>`,
      `<cols><col min="2" max="2" width="12"/><col min="3" max="3" width="12" hidden="1"/></cols>`,
      `<sheetData>`,
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Q1</t></is></c><c r="B1"><v>10</v></c><c r="C1"><v>99</v></c></row>`,
      `<row r="2" hidden="1"><c r="A2" t="inlineStr"><is><t>Q2</t></is></c><c r="B2"><v>20</v></c></row>`,
      `<row r="3"><c r="A3" t="inlineStr"><is><t>Q3</t></is></c><c r="B3"><v>30</v></c></row>`,
      `</sheetData>`,
      `<autoFilter ref="A1:B3"><filterColumn colId="0"><filters><filter val="Q1"/><filter val="Q3"/></filters></filterColumn></autoFilter>`,
    ].join("");
    const makeChart = (plotVisOnlyTag: string) =>
      `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${plotVisOnlyTag}<c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>Live</c:v></c:tx><c:cat><c:strRef><c:f>Data!$A$1:$A$3</c:f><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>Stale1</c:v></c:pt><c:pt idx="1"><c:v>Stale2</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$3</c:f><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>999</c:v></c:pt><c:pt idx="1"><c:v>888</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;

    // Default (no plotVisOnly element) treats hidden/filtered rows as excluded.
    const defaultBytes = workbookWithChart({ sheetXml, chartXml: makeChart("") });
    const defaultWb = await readWorkbook(defaultBytes, undefined, {});
    const defaultRes = readWorkbookChart(makeChart(""), defaultWb);
    expect(defaultRes.kind).toBe("chart");
    if (defaultRes.kind === "chart") {
      expect(defaultRes.data.categories).toEqual(["Q1", "Q3"]);
      expect(defaultRes.data.series[0]?.values).toEqual([10, 30]);
    }

    // plotVisOnly=0 includes hidden/filtered rows.
    const allVisXml = makeChart('<c:plotVisOnly val="0"/>');
    const allVisRes = readWorkbookChart(allVisXml, defaultWb);
    expect(allVisRes.kind).toBe("chart");
    if (allVisRes.kind === "chart") {
      expect(allVisRes.data.categories).toEqual(["Q1", "Q2", "Q3"]);
      expect(allVisRes.data.series[0]?.values).toEqual([10, 20, 30]);
    }

    // Hidden column B1:C1 skips C1 when plotVisOnly=1 and includes it when plotVisOnly=0.
    const rowChartVis = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotVisOnly val="1"/><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Data!$B$1:$C$1</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const visCol = readWorkbookChart(rowChartVis, defaultWb);
    expect(visCol.kind).toBe("chart");
    if (visCol.kind === "chart") expect(visCol.data.series[0]?.values).toEqual([10]);
  });

  test("redraws with updated values when the workbook changes on disk through the public core API", async () => {
    const folder = await createSourceFolder();
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>Units</c:v></c:tx><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const makeBytes = (v1: number, v2: number) =>
      workbookWithChart({
        sheetXml: `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>North</t></is></c><c r="B1"><v>${v1}</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>South</t></is></c><c r="B2"><v>${v2}</v></c></row></sheetData>`,
        chartXml,
      });

    const path = await writeSourceFile(folder, "Live.xlsx", Buffer.from(makeBytes(12, 24)));
    const core = await startCore(await createTempDataFolder());
    const [doc] = await linkAndProcess(core, folder);
    expect(doc).toBeDefined();
    if (!doc) return;

    const readFirstChart = async () => {
      const opened = await core.openDocumentFile(doc.id);
      const chunks: Uint8Array[] = [];
      const reader = opened.stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) chunks.push(value);
      }
      const bytes = Buffer.concat(chunks);
      const wb = await readWorkbook(new Uint8Array(bytes), undefined, {});
      const part = wb.sheets[0]?.layout?.drawings[0]?.chartPart;
      if (!part) throw new Error("No chartPart");
      return readWorkbookChartPart(openPackage(new Uint8Array(bytes)), part, wb);
    };

    const before = await readFirstChart();
    expect(before.kind).toBe("chart");
    if (before.kind === "chart") expect(before.data.series[0]?.values).toEqual([12, 24]);

    await writeFile(path, Buffer.from(makeBytes(80, 150)));
    await core.reconcileDocuments();
    await waitForProcessing(core, [doc.id]);

    const after = await readFirstChart();
    expect(after.kind).toBe("chart");
    if (after.kind === "chart") expect(after.data.series[0]?.values).toEqual([80, 150]);
    await core.close();
  });

  test("uses worked formula values from workedNumbers when formula cells have no saved result", async () => {
    const sheetXml = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Jan</t></is></c><c r="B1"><f>10+5</f></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Feb</t></is></c><c r="B2"><f>20*2</f></c></row></sheetData>`;
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const bytes = workbookWithChart({ sheetXml, chartXml });
    const [wb, extracted] = await Promise.all([
      readWorkbook(bytes, undefined, {}),
      extractXlsx(bytes),
    ]);
    const res = readWorkbookChart(chartXml, wb, workedCellMapFromUnits(extracted.units));
    expect(res.kind).toBe("chart");
    if (res.kind === "chart") {
      expect(res.data.series[0]?.values).toEqual([15, 40]);
      // Missing series name stays empty so the renderer falls back to localized "Series 1".
      expect(res.data.series[0]?.name).toBe("");
    }
  });

  test("handles quoted, Chinese, apostrophe sheet names, multi-area unions, defined names, dates (1904), blanks and text cells", async () => {
    const styles = `<numFmts count="2"><numFmt numFmtId="164" formatCode="0.0%"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/></numFmts><fonts count="1"><font><sz val="11"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0"/></cellXfs>`;
    const ns = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
    const bytes = buildZip([
      {
        name: "[Content_Types].xml",
        data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
      },
      {
        name: "xl/workbook.xml",
        data: `<workbook ${ns}><workbookPr date1904="1"/><sheets><sheet name="Bob's 预算" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="ChosenVals">('Bob''s 预算'!$B$2:$B$3,'Bob''s 预算'!$B$5:$B$5)</definedName></definedNames></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: relsXml(
          rel("rId1", "worksheet", "worksheets/sheet1.xml") + rel("rIdS", "styles", "styles.xml"),
        ),
      },
      { name: "xl/styles.xml", data: `<styleSheet ${ns}>${styles}</styleSheet>` },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<worksheet ${ns}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Date</t></is></c><c r="B1" t="inlineStr"><is><t>Rate</t></is></c></row><row r="2"><c r="A2" s="2"><v>0</v></c><c r="B2" s="1"><v>0.25</v></c></row><row r="3"><c r="A3" s="2"><v>1</v></c><c r="B3" t="inlineStr"><is><t>text</t></is></c></row><row r="4"><c r="A4" s="2"><v>2</v></c><c r="B4" t="e"><v>#N/A</v></c></row><row r="5"><c r="A5" s="2"><v>3</v></c><c r="B5" s="1"><v>0.75</v></c></row></sheetData></worksheet>`,
      },
    ]);
    const wb = await readWorkbook(new Uint8Array(bytes), undefined, {});
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:dispBlanksAs val="span"/><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>'Bob''s 预算'!$B$1</c:f></c:strRef></c:tx><c:cat><c:numRef><c:f>('Bob''s 预算'!$A$2:$A$3,'Bob''s 预算'!$A$5:$A$5)</c:f></c:numRef></c:cat><c:val><c:numRef><c:f>ChosenVals</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx><c:scaling><c:orientation val="maxMin"/></c:scaling></c:catAx><c:valAx><c:scaling><c:orientation val="maxMin"/><c:min val="0"/><c:max val="1"/></c:scaling></c:valAx></c:plotArea></c:chart></c:chartSpace>`;
    const res = readWorkbookChart(chartXml, wb);
    expect(res.kind).toBe("chart");
    if (res.kind !== "chart") return;
    expect(res.data.date1904).toBe(true);
    expect(res.data.series[0]?.name).toBe("Rate");
    expect(res.data.categories).toEqual(["1904-01-01", "1904-01-02", "1904-01-04"]);
    // Text cell in numeric series plots as 0 (Excel rule); B2 and B5 plot 0.25 and 0.75.
    expect(res.data.series[0]?.values).toEqual([0.25, 0, 0.75]);
    expect(res.data.axisFormat).toBe("0.0%");
    expect(res.data.dispBlanksAs).toBe("span");
    expect(res.data.categoryReversed).toBe(true);
    expect(res.data.valueAxis).toEqual({ min: 0, max: 1, reversed: true });

    // #N/A cell plots as null (gap).
    const naXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:dispBlanksAs val="gap"/><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>'Bob''s 预算'!$B$2:$B$5</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const naRes = readWorkbookChart(naXml, wb);
    expect(naRes.kind).toBe("chart");
    if (naRes.kind === "chart") expect(naRes.data.series[0]?.values).toEqual([0.25, 0, null, 0.75]);
  });

  test("supports log axis when valid and falls back to unsupported box for invalid log/bounds, unsupported kinds, external refs without cache, and >5,000 points", async () => {
    const sheetXml = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>A</t></is></c><c r="B1"><v>10</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>B</t></is></c><c r="B2"><v>1000</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>C</t></is></c><c r="B3"><v>0</v></c></row></sheetData>`;
    const wb = await readWorkbook(
      workbookWithChart({ sheetXml, chartXml: "<c:chartSpace/>" }),
      undefined,
      {},
    );

    // Valid log axis on positive values.
    const validLog = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx><c:scaling><c:logBase val="10"/></c:scaling></c:valAx></c:plotArea></c:chart></c:chartSpace>`;
    const validLogRes = readWorkbookChart(validLog, wb);
    expect(validLogRes.kind).toBe("chart");
    if (validLogRes.kind === "chart") expect(validLogRes.data.valueAxis?.logBase).toBe(10);

    // Log axis with zero value -> unsupported-axis box keeping source range.
    const badLog = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Data!$B$1:$B$3</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx><c:scaling><c:logBase val="10"/></c:scaling></c:valAx></c:plotArea></c:chart></c:chartSpace>`;
    expect(readWorkbookChart(badLog, wb)).toMatchObject({
      kind: "unsupported",
      reason: "unsupported-axis",
      source: { sheet: "Data", top: 1, bottom: 3, left: 1, right: 1 },
    });

    // Scatter & combined two-axis charts -> unsupported-kind keeping local source range.
    const scatter = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:title><c:tx><c:rich><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>Correlation</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:scatterChart><c:ser><c:idx val="0"/><c:xVal><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:xVal><c:yVal><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:yVal></c:ser></c:scatterChart><c:valAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    expect(readWorkbookChart(scatter, wb)).toMatchObject({
      kind: "unsupported",
      reason: "unsupported-kind",
      title: "Correlation",
      source: { sheet: "Data", top: 1, bottom: 2, left: 1, right: 1 },
    });

    // Column + line dual-axis combo is now drawn whole (#4908); an unsupported combo (column + scatter) falls back.
    const combo = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:barChart><c:lineChart><c:ser><c:idx val="1"/><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const comboRes = readWorkbookChart(combo, wb);
    expect(comboRes.kind).toBe("chart");
    if (comboRes.kind === "chart") {
      expect(comboRes.data.kind).toBe("combo");
      expect(comboRes.data.series).toHaveLength(2);
      expect(comboRes.data.secondaryAxis).toBeDefined();
    }

    const unsupportedCombo = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:barChart><c:scatterChart><c:ser><c:idx val="1"/><c:xVal><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:xVal><c:yVal><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:yVal></c:ser></c:scatterChart><c:catAx/><c:valAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    expect(readWorkbookChart(unsupportedCombo, wb)).toMatchObject({
      kind: "unsupported",
      reason: "unsupported-kind",
      source: { sheet: "Data", top: 1, bottom: 2, left: 1, right: 1 },
    });

    // External workbook ref WITH cache draws cache; WITHOUT cache returns unsupported.
    const extCached = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>'[Other.xlsx]Sheet1'!$A$1:$A$2</c:f><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="1"><c:v>9</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const extCachedRes = readWorkbookChart(extCached, wb);
    expect(extCachedRes.kind).toBe("chart");
    if (extCachedRes.kind === "chart") expect(extCachedRes.data.series[0]?.values).toEqual([5, 9]);

    const extUncached = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>'https://evil.example/book.xlsx'!$A$1:$A$2</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    expect(readWorkbookChart(extUncached, wb)).toMatchObject({
      kind: "unsupported",
      reason: "no-data",
      source: null,
    });

    // Over 5,000 points -> too-many-points placeholder.
    const tooManyXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Data!$B$1:$B$5001</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    expect(readWorkbookChart(tooManyXml, wb)).toMatchObject({
      kind: "unsupported",
      reason: "too-many-points",
      source: { sheet: "Data", top: 1, bottom: 5001, left: 1, right: 1 },
    });
  });

  test("reads a dedicated Excel chartsheet (xl/chartsheets/sheet1.xml with relSizeAnchor)", async () => {
    const ns = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:title><c:tx><c:rich><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>Dedicated Pie</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:pieChart><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:pieChart></c:plotArea></c:chart></c:chartSpace>`;
    const chartDrawing = `<cdr:userShapes xmlns:cdr="http://schemas.openxmlformats.org/drawingml/2006/chartDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><cdr:relSizeAnchor><cdr:from><cdr:x>0</cdr:x><cdr:y>0</cdr:y></cdr:from><cdr:to><cdr:x>1</cdr:x><cdr:y>1</cdr:y></cdr:to><cdr:graphicFrame><cdr:nvGraphicFramePr><cdr:cNvPr id="2" name="Pie"/><cdr:cNvGraphicFramePr/></cdr:nvGraphicFramePr><cdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId1"/></a:graphicData></a:graphic></cdr:graphicFrame></cdr:relSizeAnchor></cdr:userShapes>`;
    const bytes = new Uint8Array(
      buildZip([
        {
          name: "[Content_Types].xml",
          data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
        },
        {
          name: "xl/workbook.xml",
          data: `<workbook ${ns}><sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="Chart1" sheetId="2" r:id="rId2"/></sheets></workbook>`,
        },
        {
          name: "xl/_rels/workbook.xml.rels",
          data: relsXml(
            rel("rId1", "worksheet", "worksheets/sheet1.xml") +
              rel("rId2", "chartsheet", "chartsheets/sheet1.xml"),
          ),
        },
        {
          name: "xl/worksheets/sheet1.xml",
          data: `<worksheet ${ns}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>East</t></is></c><c r="B1"><v>30</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>West</t></is></c><c r="B2"><v>70</v></c></row></sheetData></worksheet>`,
        },
        {
          name: "xl/chartsheets/sheet1.xml",
          data: `<chartsheet ${ns}><drawing r:id="rId1"/></chartsheet>`,
        },
        {
          name: "xl/chartsheets/_rels/sheet1.xml.rels",
          data: relsXml(rel("rId1", "drawing", "../drawings/drawing1.xml")),
        },
        { name: "xl/drawings/drawing1.xml", data: chartDrawing },
        {
          name: "xl/drawings/_rels/drawing1.xml.rels",
          data: relsXml(rel("rId1", "chart", "../charts/chart1.xml")),
        },
        { name: "xl/charts/chart1.xml", data: chartXml },
      ]),
    );
    const wb = await readWorkbook(bytes, undefined, {});
    const chartSheet = wb.sheets.find((s) => s.name === "Chart1");
    expect(chartSheet?.layout?.drawings).toHaveLength(1);
    expect(chartSheet?.layout?.drawings[0]?.relAnchor).toEqual({ x0: 0, y0: 0, x1: 1, y1: 1 });
    const part = chartSheet?.layout?.drawings[0]?.chartPart;
    expect(part).toBe("xl/charts/chart1.xml");
    if (!part) return;
    const drawn = await readWorkbookChartPart(openPackage(bytes), part, wb);
    expect(drawn.kind).toBe("chart");
    if (drawn.kind === "chart") {
      expect(drawn.data.kind).toBe("pie");
      expect(drawn.data.title).toBe("Dedicated Pie");
      expect(drawn.data.categories).toEqual(["East", "West"]);
      expect(drawn.data.series[0]?.values).toEqual([30, 70]);
    }
  });

  test("leaves indexing, search units, and AI-visible text byte-for-byte unchanged", async () => {
    const sheetXml = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1" t="inlineStr"><is><t>Cost</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Sensors</t></is></c><c r="B2"><v>1200</v></c></row></sheetData>`;
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:title><c:tx><c:rich><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>ChartOnlyTitle</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Data!$B$2:$B$2</c:f></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    const withChart = workbookWithChart({ sheetXml, chartXml });
    const withoutChart = new Uint8Array(xlsxPackage({ sheets: [{ name: "Data", xml: sheetXml }] }));
    const [a, b] = await Promise.all([extractXlsx(withChart), extractXlsx(withoutChart)]);
    expect(a.units).toEqual(b.units);
    expect(JSON.stringify(a.units)).not.toContain("ChartOnlyTitle");
    const indexedOnly = await readWorkbook(withChart);
    expect(indexedOnly.layout).toBeUndefined();
    expect(indexedOnly.sheets[0]?.layout).toBeUndefined();
    // Slide-mode call without resolver still draws a chart with categories/no points as on main.
    const slideRes = readChartWithFallback(chartXml, workbookColourContext());
    expect(slideRes.kind).toBe("chart");
  });

  test("reads multi-level categories (multiLvlStrRef) from the level nearest the axis, vertically and horizontally", async () => {
    // Vertical: A1:B3 has year in A and quarter in B; values run down C1:C3.
    const vSheet = [
      `<sheetData>`,
      `<row r="1"><c r="A1" t="inlineStr"><is><t>2025</t></is></c><c r="B1" t="inlineStr"><is><t>Q1</t></is></c><c r="C1"><v>10</v></c></row>`,
      `<row r="2"><c r="B2" t="inlineStr"><is><t>Q2</t></is></c><c r="C2"><v>20</v></c></row>`,
      `<row r="3"><c r="A3" t="inlineStr"><is><t>2026</t></is></c><c r="B3" t="inlineStr"><is><t>Q1</t></is></c><c r="C3"><v>30</v></c></row>`,
      `</sheetData>`,
    ].join("");
    const vChart = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:cat><c:multiLvlStrRef><c:f>Data!$A$1:$B$3</c:f></c:multiLvlStrRef></c:cat><c:val><c:numRef><c:f>Data!$C$1:$C$3</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const vWb = await readWorkbook(
      workbookWithChart({ sheetXml: vSheet, chartXml: vChart }),
      undefined,
      {},
    );
    const vRes = readWorkbookChart(vChart, vWb);
    expect(vRes.kind).toBe("chart");
    if (vRes.kind === "chart") {
      expect(vRes.data.categories).toEqual(["Q1", "Q2", "Q1"]);
      expect(vRes.data.series[0]?.values).toEqual([10, 20, 30]);
    }

    // Horizontal: A1:C2 has year in row 1 and quarter in row 2; values run across A3:C3.
    const hSheet = [
      `<sheetData>`,
      `<row r="1"><c r="A1" t="inlineStr"><is><t>2025</t></is></c><c r="C1" t="inlineStr"><is><t>2026</t></is></c></row>`,
      `<row r="2"><c r="A2" t="inlineStr"><is><t>Q1</t></is></c><c r="B2" t="inlineStr"><is><t>Q2</t></is></c><c r="C2" t="inlineStr"><is><t>Q1</t></is></c></row>`,
      `<row r="3"><c r="A3"><v>10</v></c><c r="B3"><v>20</v></c><c r="C3"><v>30</v></c></row>`,
      `</sheetData>`,
    ].join("");
    const hChart = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:cat><c:multiLvlStrRef><c:f>Data!$A$1:$C$2</c:f></c:multiLvlStrRef></c:cat><c:val><c:numRef><c:f>Data!$A$3:$C$3</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const hWb = await readWorkbook(
      workbookWithChart({ sheetXml: hSheet, chartXml: hChart }),
      undefined,
      {},
    );
    const hRes = readWorkbookChart(hChart, hWb);
    expect(hRes.kind).toBe("chart");
    if (hRes.kind === "chart") {
      expect(hRes.data.categories).toEqual(["Q1", "Q2", "Q1"]);
      expect(hRes.data.series[0]?.values).toEqual([10, 20, 30]);
    }
  });

  test("uses exact workedNumbers for formatted formulas, keeps pure text as 0, and shows box when a formula cannot be worked out", async () => {
    const styles = [
      `<numFmts count="4">`,
      `<numFmt numFmtId="164" formatCode="0&quot; 人&quot;"/>`,
      `<numFmt numFmtId="165" formatCode="0.0&quot;x&quot;"/>`,
      `<numFmt numFmtId="166" formatCode="0.0,,&quot;M&quot;"/>`,
      `<numFmt numFmtId="167" formatCode="0.0%"/>`,
      `</numFmts>`,
      `<fonts count="1"><font><sz val="11"/></font></fonts>`,
      `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>`,
      `<borders count="1"><border/></borders>`,
      `<cellXfs count="5">`,
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>`,
      `<xf numFmtId="164" fontId="0" fillId="0" borderId="0"/>`,
      `<xf numFmtId="165" fontId="0" fillId="0" borderId="0"/>`,
      `<xf numFmtId="166" fontId="0" fillId="0" borderId="0"/>`,
      `<xf numFmtId="167" fontId="0" fillId="0" borderId="0"/>`,
      `</cellXfs>`,
    ].join("");
    const sheetXml = [
      `<sheetData>`,
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Headcount</t></is></c><c r="B1" s="1"><f>6+6</f></c></row>`,
      `<row r="2"><c r="A2" t="inlineStr"><is><t>Multiple</t></is></c><c r="B2" s="2"><f>3/2</f></c></row>`,
      `<row r="3"><c r="A3" t="inlineStr"><is><t>Revenue</t></is></c><c r="B3" s="3"><f>3200000</f></c></row>`,
      `<row r="4"><c r="A4" t="inlineStr"><is><t>Share</t></is></c><c r="B4" s="4"><f>0.425</f></c></row>`,
      `<row r="5"><c r="A5" t="inlineStr"><is><t>Note</t></is></c><c r="B5" s="0"><f>&quot;TBD&quot;</f></c></row>`,
      `</sheetData>`,
    ].join("");
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$1:$A$5</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$5</c:f><c:numCache><c:ptCount val="5"/><c:pt idx="0"><c:v>99</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const bytes = workbookWithChart({ sheetXml, chartXml, styles });
    const [wb, extracted] = await Promise.all([
      readWorkbook(bytes, undefined, {}),
      extractXlsx(bytes),
    ]);
    const res = readWorkbookChart(chartXml, wb, workedCellMapFromUnits(extracted.units));
    expect(res.kind).toBe("chart");
    if (res.kind === "chart") {
      expect(res.data.series[0]?.values).toEqual([12, 1.5, 3_200_000, 0.425, 0]);
    }

    // A cell in notWorked must show the box even when numCache holds saved numbers.
    const notWorked: WorkedCellMap = new Map([
      [
        "Data",
        {
          cells: new Map([
            [cellIndex(1, 1), "12 人"],
            [cellIndex(2, 1), "1.5x"],
            [cellIndex(3, 1), "3.2M"],
            [cellIndex(4, 1), "42.5%"],
          ]),
          numbers: new Map([
            [cellIndex(1, 1), 12],
            [cellIndex(2, 1), 1.5],
            [cellIndex(3, 1), 3_200_000],
            [cellIndex(4, 1), 0.425],
          ]),
          notWorked: new Set([cellIndex(5, 1)]),
        },
      ],
    ]);
    expect(readWorkbookChart(chartXml, wb, notWorked)).toMatchObject({
      kind: "unsupported",
      reason: "no-data",
      source: { sheet: "Data", top: 1, bottom: 5, left: 1, right: 1 },
    });
  });

  test("reads 100% stacked axis format/max, tickLblSkip, and line marker suppression", async () => {
    const sheetXml = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Q1</t></is></c><c r="B1"><v>30</v></c><c r="C1"><v>70</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Q2</t></is></c><c r="B2"><v>60</v></c><c r="C2"><v>40</v></c></row></sheetData>`;
    const pctChart = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="percentStacked"/><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser><c:ser><c:idx val="1"/><c:val><c:numRef><c:f>Data!$C$1:$C$2</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx><c:tickLblSkip val="3"/></c:catAx><c:valAx><c:scaling><c:max val="1"/></c:scaling><c:numFmt formatCode="0%" sourceLinked="0"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;
    const wb = await readWorkbook(
      workbookWithChart({ sheetXml, chartXml: pctChart }),
      undefined,
      {},
    );
    const pctRes = readWorkbookChart(pctChart, wb);
    expect(pctRes.kind).toBe("chart");
    if (pctRes.kind === "chart") {
      expect(pctRes.data.grouping).toBe("percentStacked");
      expect(pctRes.data.axisFormat).toBe("0%");
      expect(pctRes.data.valueAxis).toEqual({ max: 1 });
      expect(pctRes.data.categoryLabelSkip).toBe(3);
    }

    const lineNoMarkers = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:marker><c:symbol val="none"/></c:marker><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const lineRes = readWorkbookChart(lineNoMarkers, wb);
    expect(lineRes.kind).toBe("chart");
    if (lineRes.kind === "chart") {
      expect(lineRes.data.series[0]?.markers).toBe(false);
    }
  });

  test("shares one workbook cell index and resolver cleanly across 20 charts and worked-value refreshes", () => {
    const cells = [];
    for (let r = 1; r <= 200; r++) {
      for (let c = 0; c < 10; c++) {
        cells.push({
          row: r,
          column: c,
          value: String(r * 10 + c),
          raw: r * 10 + c,
          numeric: true,
        });
      }
    }
    const workbook: Workbook = {
      sheets: [
        {
          name: "Data",
          rowCount: 200,
          columnCount: 10,
          cells,
          merges: [],
          columnWidths: [],
        },
      ],
      truncated: false,
      hiddenSheets: [],
      rowsCut: [],
      sheetsNotRead: [],
      unreadable: [],
    };
    const index = createWorkbookCellIndex(workbook);
    const context = workbookColourContext();
    const resolverA = createWorkbookChartResolver(workbook, null, index);
    const makeChart = (col: string) =>
      `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Data!$${col}$1:$${col}$5</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const cols = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];
    for (let i = 0; i < 20; i++) {
      const col = cols[i % cols.length] as string;
      const res = readChartWithFallback(makeChart(col), context, { resolver: resolverA });
      expect(res.kind).toBe("chart");
      if (res.kind === "chart") expect(res.data.series[0]?.values[0]).toBe(10 + (i % cols.length));
    }
    // Reusing the same index with a new worked map picks up worked values without re-indexing.
    const worked: WorkedCellMap = new Map([
      [
        "Data",
        { cells: new Map([[cellIndex(1, 0), "999"]]), numbers: new Map([[cellIndex(1, 0), 999]]) },
      ],
    ]);
    workbook.sheets[0]?.cells.shift();
    const freshIndex = createWorkbookCellIndex(workbook);
    const resolverB = createWorkbookChartResolver(workbook, worked, freshIndex);
    const resB = readChartWithFallback(makeChart("A"), context, { resolver: resolverB });
    expect(resB.kind).toBe("chart");
    if (resB.kind === "chart") expect(resB.data.series[0]?.values[0]).toBe(999);
  });
});

/**
 * Workbook and slide chart review tests (#2079): the 8 review-round-2 blocker scenarios,
 * slide regressions & fixes, workbook edge cases, real Excel chart sheet fixture, and every
 * security/limit guard through the public reader.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { MAX_ROWS } from "../../src/core/documents/formats/grid";
import { displayNumber } from "../../src/core/documents/formats/numberDisplay";
import { readChartWithFallback } from "../../src/core/documents/formats/officeChart";
import { extractXlsx, readWorkbook } from "../../src/core/documents/formats/xlsx";
import { splitUnion } from "../../src/core/documents/formats/xlsxChartRef";
import {
  MAX_CHART_PART_BYTES,
  readWorkbookChart,
  readWorkbookChartPart,
  workbookColourContext,
  workedCellMapFromUnits,
} from "../../src/core/documents/formats/xlsxChartSource";
import { openPackage } from "../../src/core/documents/formats/zip";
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

function buildBook(input: {
  sheetName?: string;
  sheetXml: string;
  chartXml: string;
  styles?: string;
  workbookExtra?: string;
  workbookPr?: string;
}): Uint8Array {
  const sheetName = input.sheetName ?? "Data";
  const ns = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
  if (input.workbookExtra || input.workbookPr) {
    return new Uint8Array(
      buildZip([
        {
          name: "[Content_Types].xml",
          data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
        },
        {
          name: "xl/workbook.xml",
          data: `<workbook ${ns}>${input.workbookPr ?? ""}<sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets>${input.workbookExtra ?? ""}</workbook>`,
        },
        {
          name: "xl/_rels/workbook.xml.rels",
          data: relsXml(
            rel("rId1", "worksheet", "worksheets/sheet1.xml") +
              (input.styles ? rel("rIdS", "styles", "styles.xml") : ""),
          ),
        },
        ...(input.styles
          ? [{ name: "xl/styles.xml", data: `<styleSheet ${ns}>${input.styles}</styleSheet>` }]
          : []),
        {
          name: "xl/worksheets/sheet1.xml",
          data: `<worksheet ${ns}>${input.sheetXml}<drawing r:id="rId1"/></worksheet>`,
        },
        {
          name: "xl/worksheets/_rels/sheet1.xml.rels",
          data: relsXml(rel("rId1", "drawing", "../drawings/drawing1.xml")),
        },
        { name: "xl/drawings/drawing1.xml", data: oneChartDrawing() },
        {
          name: "xl/drawings/_rels/drawing1.xml.rels",
          data: relsXml(rel("rId1", "chart", "../charts/chart1.xml")),
        },
        { name: "xl/charts/chart1.xml", data: input.chartXml },
      ]),
    );
  }
  return new Uint8Array(
    xlsxPackage({
      sheets: [
        {
          name: sheetName,
          xml: `${input.sheetXml}<drawing r:id="rId1"/>`,
          rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
        },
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
    }),
  );
}

async function readFirstChart(bytes: Uint8Array) {
  const [wb, extracted] = await Promise.all([
    readWorkbook(bytes, undefined, {}),
    extractXlsx(bytes),
  ]);
  const part = wb.sheets
    .flatMap((s) => s.layout?.drawings ?? [])
    .find((d) => d.kind === "chart")?.chartPart;
  if (!part) throw new Error("Missing chartPart");
  return readWorkbookChartPart(
    openPackage(bytes),
    part,
    wb,
    workedCellMapFromUnits(extracted.units),
  );
}

describe("review round 2 blockers (the 8 workbook cases)", () => {
  test('1. worked formula values use workedNumbers rather than rounded formatted text (0,,"M" and 0)', async () => {
    const styles = `<numFmts count="2"><numFmt numFmtId="200" formatCode="0,,&quot;M&quot;"/><numFmt numFmtId="201" formatCode="0"/></numFmts><fonts><font><sz val="11"/></font></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf numFmtId="0"/><xf numFmtId="200" applyNumberFormat="1"/><xf numFmtId="201" applyNumberFormat="1"/></cellXfs>`;
    const sheetXml = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>A</t></is></c><c r="B1" s="1"><f>1234567*1</f></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>B</t></is></c><c r="B2" s="1"><f>1400000*1</f></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>C</t></is></c><c r="B3" s="1"><f>600000*1</f></c></row><row r="4"><c r="A4" t="inlineStr"><is><t>D</t></is></c><c r="B4" s="2"><f>0.4*1</f></c></row></sheetData>`;
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>S</c:v></c:tx><c:cat><c:strRef><c:f>Data!$A$1:$A$4</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$4</c:f></c:numRef></c:val></c:ser><c:dLbls><c:showVal val="1"/></c:dLbls></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const res = await readFirstChart(buildBook({ sheetXml, chartXml, styles }));
    expect(res.kind).toBe("chart");
    if (res.kind !== "chart") return;
    expect(res.data.series[0]?.values).toEqual([1_234_567, 1_400_000, 600_000, 0.4]);
    expect(res.data.series[0]?.pointFormats).toEqual(['0,,"M"', '0,,"M"', '0,,"M"', "0"]);
  });

  test("2. worked negative formula 0-5 with negative section 0;[Red]0 plots as -5, not +5", async () => {
    const styles = `<numFmts count="1"><numFmt numFmtId="200" formatCode="0;[Red]0"/></numFmts><fonts><font><sz val="11"/></font></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf numFmtId="0"/><xf numFmtId="200" applyNumberFormat="1"/></cellXfs>`;
    const sheetXml = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>A</t></is></c><c r="B1" s="1"><f>0-5</f></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>B</t></is></c><c r="B2" s="1"><f>5*1</f></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>C</t></is></c><c r="B3" s="1"><f>2*1</f></c></row></sheetData>`;
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>S</c:v></c:tx><c:cat><c:strRef><c:f>Data!$A$1:$A$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$3</c:f></c:numRef></c:val></c:ser><c:dLbls><c:showVal val="1"/></c:dLbls></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const res = await readFirstChart(buildBook({ sheetXml, chartXml, styles }));
    expect(res.kind).toBe("chart");
    if (res.kind !== "chart") return;
    expect(res.data.series[0]?.values).toEqual([-5, 5, 2]);
  });

  test("3. unsaved formula that cannot be worked out (TODAY()) shows the box even when numCache has a saved value", async () => {
    const sheetXml = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>A</t></is></c><c r="B1"><v>50</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>B</t></is></c><c r="B2"><v>30</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>C</t></is></c><c r="B3"><f>TODAY()-TODAY()+20</f></c></row></sheetData>`;
    const pieNoCache = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:pieChart><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$1:$A$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$3</c:f></c:numRef></c:val></c:ser><c:dLbls><c:showPercent val="1"/></c:dLbls></c:pieChart></c:plotArea></c:chart></c:chartSpace>`;
    expect(await readFirstChart(buildBook({ sheetXml, chartXml: pieNoCache }))).toMatchObject({
      kind: "unsupported",
      reason: "no-data",
      source: { sheet: "Data", top: 1, bottom: 3, left: 1, right: 1 },
    });

    // Even when the chart part holds saved values, an unworked formula still shows the box.
    const pieWithCache = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:pieChart><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$1:$A$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$3</c:f><c:numCache><c:ptCount val="3"/><c:pt idx="0"><c:v>50</c:v></c:pt><c:pt idx="1"><c:v>30</c:v></c:pt><c:pt idx="2"><c:v>20</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser><c:dLbls><c:showPercent val="1"/></c:dLbls></c:pieChart></c:plotArea></c:chart></c:chartSpace>`;
    expect(await readFirstChart(buildBook({ sheetXml, chartXml: pieWithCache }))).toMatchObject({
      kind: "unsupported",
      reason: "no-data",
    });
  });

  test("4. rows past the reading limit use saved values and names only when every cell is saved; otherwise the box", async () => {
    const rows = Array.from(
      { length: 10 },
      (_, i) =>
        `<row r="${i + 1}"><c r="A${i + 1}" t="inlineStr"><is><t>R${i + 1}</t></is></c><c r="B${i + 1}"><v>${i + 1}</v></c></row>`,
    ).join("");
    const sheetXml = `<sheetData>${rows}</sheetData>`;
    // Simulate MAX_ROWS cut at row 6 (rows 7..10 past limit) via explicit small Limits.
    const noCatCache = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:dispBlanksAs val="zero"/><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$4:$A$9</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$4:$B$9</c:f><c:numCache><c:ptCount val="6"/><c:pt idx="0"><c:v>4</c:v></c:pt><c:pt idx="1"><c:v>5</c:v></c:pt><c:pt idx="2"><c:v>6</c:v></c:pt><c:pt idx="3"><c:v>7</c:v></c:pt><c:pt idx="4"><c:v>8</c:v></c:pt><c:pt idx="5"><c:v>9</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const bytes = buildBook({ sheetXml, chartXml: noCatCache });
    const cutWb = await readWorkbook(bytes, { rows: 6, cells: 1000 }, {});
    expect(cutWb.rowsCut).toEqual([{ sheet: "Data", from: 7 }]);
    expect(readWorkbookChart(noCatCache, cutWb)).toMatchObject({
      kind: "unsupported",
      reason: "no-data",
    });

    // When both values and names have a saved entry for every cell of the reference, it draws them.
    const fullCache = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:dispBlanksAs val="zero"/><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$4:$A$9</c:f><c:strCache><c:ptCount val="6"/><c:pt idx="0"><c:v>R4</c:v></c:pt><c:pt idx="1"><c:v>R5</c:v></c:pt><c:pt idx="2"><c:v>R6</c:v></c:pt><c:pt idx="3"><c:v>R7</c:v></c:pt><c:pt idx="4"><c:v>R8</c:v></c:pt><c:pt idx="5"><c:v>R9</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$4:$B$9</c:f><c:numCache><c:ptCount val="6"/><c:pt idx="0"><c:v>4</c:v></c:pt><c:pt idx="1"><c:v>5</c:v></c:pt><c:pt idx="2"><c:v>6</c:v></c:pt><c:pt idx="3"><c:v>7</c:v></c:pt><c:pt idx="4"><c:v>8</c:v></c:pt><c:pt idx="5"><c:v>9</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const drawn = readWorkbookChart(fullCache, cutWb);
    expect(drawn.kind).toBe("chart");
    if (drawn.kind === "chart") {
      expect(drawn.data.categories).toEqual(["R4", "R5", "R6", "R7", "R8", "R9"]);
      expect(drawn.data.series[0]?.values).toEqual([4, 5, 6, 7, 8, 9]);
    }
    expect(MAX_ROWS).toBe(20_000);
  });

  test("5. per-series and per-point label formats follow series dLbls -> cell -> point cache -> series cache, axis uses first series first cell", async () => {
    const styles = `<numFmts count="3"><numFmt numFmtId="200" formatCode="#,##0"/><numFmt numFmtId="201" formatCode="$0.00"/><numFmt numFmtId="202" formatCode="0%"/></numFmts><fonts><font><sz val="11"/></font></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf numFmtId="0"/><xf numFmtId="200" applyNumberFormat="1"/><xf numFmtId="201" applyNumberFormat="1"/><xf numFmtId="202" applyNumberFormat="1"/></cellXfs>`;
    const sheetXml = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t/></is></c><c r="B1" t="inlineStr"><is><t>Units</t></is></c><c r="C1" t="inlineStr"><is><t>Price</t></is></c><c r="D1" t="inlineStr"><is><t>Margin</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Q1</t></is></c><c r="B2" s="1"><v>1200</v></c><c r="C2" s="2"><v>0.45</v></c><c r="D2" s="3"><v>0.35</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Q2</t></is></c><c r="B3" s="1"><v>1500</v></c><c r="C3" s="2"><v>0.5</v></c><c r="D3" s="3"><v>0.4</v></c></row></sheetData>`;
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Data!$B$1</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>Data!$A$2:$A$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$3</c:f></c:numRef></c:val></c:ser><c:ser><c:idx val="1"/><c:tx><c:strRef><c:f>Data!$C$1</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>Data!$A$2:$A$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$C$2:$C$3</c:f></c:numRef></c:val></c:ser><c:ser><c:idx val="2"/><c:tx><c:strRef><c:f>Data!$D$1</c:f></c:strRef></c:tx><c:dLbls><c:numFmt formatCode="0.0%" sourceLinked="0"/></c:dLbls><c:cat><c:strRef><c:f>Data!$A$2:$A$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$D$2:$D$3</c:f></c:numRef></c:val></c:ser><c:dLbls><c:showVal val="1"/></c:dLbls></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const res = await readFirstChart(buildBook({ sheetXml, chartXml, styles }));
    expect(res.kind).toBe("chart");
    if (res.kind !== "chart") return;
    expect(res.data.axisFormat).toBe("#,##0");
    expect(res.data.series[0]?.labelFormat).toBe("#,##0");
    expect(res.data.series[1]?.labelFormat).toBe("$0.00");
    // Series 2 sets its own unlinked label format "0.0%", winning over cell format "0%".
    expect(res.data.series[2]?.labelFormat).toBe("0.0%");
  });

  test("6. workbook pie with negative value keeps raw -20 and sets absRoundSlices", async () => {
    const sheetXml = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>A</t></is></c><c r="B1"><v>50</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>B</t></is></c><c r="B2"><v>30</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>C</t></is></c><c r="B3"><v>-20</v></c></row></sheetData>`;
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:pieChart><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$1:$A$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$3</c:f></c:numRef></c:val></c:ser><c:dLbls><c:showPercent val="1"/></c:dLbls></c:pieChart></c:plotArea></c:chart></c:chartSpace>`;
    const res = await readFirstChart(buildBook({ sheetXml, chartXml }));
    expect(res.kind).toBe("chart");
    if (res.kind !== "chart") return;
    expect(res.data.series[0]?.values).toEqual([50, 30, -20]);
    expect(res.data.absRoundSlices).toBe(true);
  });

  test("7. [0]!Name, Sheet!Name, 'My Data'!Name resolve live; [1]!Name and Table1[Cost] keep saved values or box", async () => {
    const sheetXml = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>A</t></is></c><c r="B1"><v>10</v></c><c r="C1"><v>100</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>B</t></is></c><c r="B2"><v>20</v></c><c r="C2"><v>200</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>C</t></is></c><c r="B3"><v>30</v></c><c r="C3"><v>300</v></c></row></sheetData>`;
    const workbookExtra = `<definedNames><definedName name="Sales">'My Data'!$B$1:$B$3</definedName><definedName name="LocalSales" localSheetId="0">'My Data'!$C$1:$C$3</definedName><definedName name="CycleA">CycleB</definedName><definedName name="CycleB">CycleA</definedName></definedNames>`;
    const chartFor = (
      ref: string,
      cache = `<c:numCache><c:ptCount val="3"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt><c:pt idx="2"><c:v>3</c:v></c:pt></c:numCache>`,
    ) =>
      `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>'My Data'!$A$1:$A$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>${ref}</c:f>${cache}</c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const bytes = buildBook({
      sheetName: "My Data",
      sheetXml,
      chartXml: chartFor("[0]!Sales"),
      workbookExtra,
    });
    const wb = await readWorkbook(bytes, undefined, {});

    // [0]!Sales -> workbook-wide name -> live 10, 20, 30 (not cached 1, 2, 3).
    const r0 = readWorkbookChart(chartFor("[0]!Sales"), wb);
    expect(r0.kind === "chart" ? r0.data.series[0]?.values : null).toEqual([10, 20, 30]);

    // 'My Data'!Sales -> falls back to workbook-wide name.
    const rSheetWb = readWorkbookChart(chartFor("'My Data'!Sales"), wb);
    expect(rSheetWb.kind === "chart" ? rSheetWb.data.series[0]?.values : null).toEqual([
      10, 20, 30,
    ]);

    // 'My Data'!LocalSales -> sheet-scoped name -> live 100, 200, 300.
    const rLocal = readWorkbookChart(chartFor("'My Data'!LocalSales"), wb);
    expect(rLocal.kind === "chart" ? rLocal.data.series[0]?.values : null).toEqual([100, 200, 300]);

    // [1]!Sales -> external workbook: keeps saved values when cached, box when uncached.
    const rExtCached = readWorkbookChart(chartFor("[1]!Sales"), wb);
    expect(rExtCached.kind === "chart" ? rExtCached.data.series[0]?.values : null).toEqual([
      1, 2, 3,
    ]);
    expect(readWorkbookChart(chartFor("[1]!Sales", ""), wb)).toMatchObject({
      kind: "unsupported",
      reason: "no-data",
    });

    // Table1[Cost] -> structured ref: keeps saved values when cached, box when uncached.
    const rTableCached = readWorkbookChart(chartFor("Table1[Cost]"), wb);
    expect(rTableCached.kind === "chart" ? rTableCached.data.series[0]?.values : null).toEqual([
      1, 2, 3,
    ]);
    expect(readWorkbookChart(chartFor("Table1[Cost]", ""), wb)).toMatchObject({
      kind: "unsupported",
      reason: "no-data",
    });

    // Circular defined name -> box cleanly without infinite recursion.
    expect(readWorkbookChart(chartFor("CycleA", ""), wb)).toMatchObject({
      kind: "unsupported",
      reason: "no-data",
    });
  });

  test("8. hostile 1,000,000-bracket formula returns the box in under 50 ms and splitUnion is linear", async () => {
    const sheetXml = `<sheetData><row r="1"><c r="A1"><v>10</v></c></row></sheetData>`;
    const million = `${"(".repeat(1_000_000)}Data!$A$1${")".repeat(1_000_000)}`;
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>${million}</c:f><c:numCache><c:ptCount val="1"/><c:pt idx="0"><c:v>10</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const wb = await readWorkbook(
      buildBook({ sheetXml, chartXml: "<c:chartSpace/>" }),
      undefined,
      {},
    );
    const t0 = performance.now();
    const res = readWorkbookChart(chartXml, wb);
    const elapsed = performance.now() - t0;
    expect(res).toMatchObject({ kind: "unsupported", reason: "no-data" });
    expect(elapsed).toBeLessThan(50);

    // Direct linear-time check on splitUnion with 100,000 nested brackets.
    const nested = `${"(".repeat(100_000)}Data!$A$1,Data!$A$2${")".repeat(100_000)}`;
    const u0 = performance.now();
    expect(splitUnion(nested)).toEqual(["Data!$A$1", "Data!$A$2"]);
    expect(performance.now() - u0).toBeLessThan(50);

    // Defined name > 8,192 chars is refused too.
    const longNameBook = buildBook({
      sheetXml,
      chartXml: `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Huge</c:f><c:numCache><c:ptCount val="1"/><c:pt idx="0"><c:v>10</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`,
      workbookExtra: `<definedNames><definedName name="Huge">${"(".repeat(5000)}Data!$A$1${")".repeat(5000)}</definedName></definedNames>`,
    });
    expect(await readFirstChart(longNameBook)).toMatchObject({
      kind: "unsupported",
      reason: "no-data",
    });
  });
});

describe("slides, workbook edge cases, real Excel chartsheet, and guards (#2079)", () => {
  test("slides: categories with no saved points draw, idx > 10,000 is ignored, c:date1904 is honoured, and c:axId picks the right value axis", () => {
    const ctx = workbookColourContext();

    // Categories with no saved points still draw as on main.
    const catsOnly = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>Plan</c:v></c:tx><c:cat><c:strRef><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strCache></c:strRef></c:cat></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;
    const catsRes = readChartWithFallback(catsOnly, ctx);
    expect(catsRes.kind).toBe("chart");
    if (catsRes.kind === "chart") {
      expect(catsRes.data.categories).toEqual(["Q1", "Q2"]);
      expect(catsRes.data.legend).toBe("bottom");
    }

    // Point index 3,000,000 (> 10,000) is ignored rather than throwing.
    const hugeIdx = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt><c:pt idx="3000000"><c:v>99</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    const hugeRes = readChartWithFallback(hugeIdx, ctx);
    expect(hugeRes.kind).toBe("chart");
    if (hugeRes.kind === "chart") expect(hugeRes.data.series[0]?.values).toEqual([10, 20]);

    // c:date1904 on slide chart shifts date serial 0 to 1904-01-01 (not 1899-12-30).
    const slide1904 = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:date1904 val="1"/><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:cat><c:numRef><c:numCache><c:formatCode>yyyy-mm-dd</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>0</c:v></c:pt><c:pt idx="1"><c:v>1</c:v></c:pt></c:numCache></c:numRef></c:cat><c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="1"><c:v>8</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>`;
    const res1904 = readChartWithFallback(slide1904, ctx);
    expect(res1904.kind).toBe("chart");
    if (res1904.kind === "chart") {
      expect(res1904.data.date1904).toBe(true);
      expect(res1904.data.categories).toEqual(["1904-01-01", "1904-01-02"]);
    }

    // Secondary valAx listed first: drawn barChart matches its own axId="10" (max=100), not axId="20" (max=999).
    const twoAxes = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numRef><c:numCache><c:ptCount val="1"/><c:pt idx="0"><c:v>40</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="10"/></c:barChart><c:catAx><c:axId val="1"/></c:catAx><c:valAx><c:axId val="20"/><c:scaling><c:max val="999"/></c:scaling></c:valAx><c:valAx><c:axId val="10"/><c:scaling><c:max val="100"/></c:scaling></c:valAx></c:plotArea></c:chart></c:chartSpace>`;
    const axRes = readChartWithFallback(twoAxes, ctx);
    expect(axRes.kind).toBe("chart");
    if (axRes.kind === "chart") expect(axRes.data.valueAxis?.max).toBe(100);
  });

  test('workbook edge cases: t="d" ISO date, [h]:mm duration, two-ring doughnut box, hidden-column series omitted, >5,000 category names box, and 8 MB part limit', async () => {
    // ISO date t="d" plots as its date serial number, not 0; hidden column C series is omitted from legend/series.
    const sheetXml = [
      `<cols><col min="2" max="2" width="12"/><col min="3" max="3" width="12" hidden="1"/></cols>`,
      `<sheetData>`,
      `<row r="1"><c r="A1" t="inlineStr"><is><t>D1</t></is></c><c r="B1" t="d"><v>2025-01-15</v></c><c r="C1"><v>99</v></c></row>`,
      `<row r="2"><c r="A2" t="inlineStr"><is><t>D2</t></is></c><c r="B2" t="d"><v>2025-01-16</v></c><c r="C2"><v>88</v></c></row>`,
      `</sheetData>`,
    ].join("");
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotVisOnly val="1"/><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:tx><c:v>Dates</c:v></c:tx><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser><c:ser><c:idx val="1"/><c:tx><c:v>HiddenCol</c:v></c:tx><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$C$1:$C$2</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const wb = await readWorkbook(buildBook({ sheetXml, chartXml }), undefined, {});
    const res = readWorkbookChart(chartXml, wb);
    expect(res.kind).toBe("chart");
    if (res.kind === "chart") {
      expect(res.data.series).toHaveLength(1);
      expect(res.data.series[0]?.name).toBe("Dates");
      expect(res.data.series[0]?.values).toEqual([45672, 45673]);
    }

    // [h]:mm duration formats 1.5 as "36:00".
    expect(displayNumber(1.5, "[h]:mm").text).toBe("36:00");

    // Two-ring doughnut -> unsupported-kind box.
    const twoRing = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:doughnutChart><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser><c:ser><c:idx val="1"/><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:doughnutChart></c:plotArea></c:chart></c:chartSpace>`;
    expect(readWorkbookChart(twoRing, wb)).toMatchObject({
      kind: "unsupported",
      reason: "unsupported-kind",
    });

    // Category range over 5,000 cells -> too-many-points box (never repeating A1).
    const hugeCats = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$1:$A$5001</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    expect(readWorkbookChart(hugeCats, wb)).toMatchObject({
      kind: "unsupported",
      reason: "too-many-points",
    });

    // Chart part over MAX_CHART_PART_BYTES (8 MB) returns unsupported box cleanly.
    const oversized = new Uint8Array(
      buildZip([
        {
          name: "xl/charts/chart1.xml",
          data: `<c:chartSpace>${" ".repeat(MAX_CHART_PART_BYTES + 1024)}</c:chartSpace>`,
        },
      ]),
    );
    expect(
      await readWorkbookChartPart(openPackage(oversized), "xl/charts/chart1.xml", wb),
    ).toMatchObject({
      kind: "unsupported",
      reason: "no-data",
    });
  });

  test("real Excel chart sheet (chartsheet01.xlsx from jmcnamara/XlsxWriter, BSD-2-Clause) fills the pane with absoluteAnchor", async () => {
    const bytes = fixture("chartsheet01.xlsx");
    const wb = await readWorkbook(bytes, undefined, {});
    expect(wb.damagedSheets).toEqual([]);
    const chartSheet = wb.sheets.find((s) => s.name === "Chart1");
    expect(chartSheet?.cells).toHaveLength(0);
    expect(chartSheet?.layout?.drawings).toHaveLength(1);
    expect(chartSheet?.layout?.drawings[0]?.relAnchor).toEqual({ x0: 0, y0: 0, x1: 1, y1: 1 });
    const part = chartSheet?.layout?.drawings[0]?.chartPart;
    expect(part).toBe("xl/charts/chart1.xml");
    if (!part) return;
    const res = await readWorkbookChartPart(openPackage(bytes), part, wb);
    expect(res.kind).toBe("chart");
    if (res.kind === "chart") {
      expect(res.data.kind).toBe("bar");
      expect(res.data.series.map((s) => s.values)).toEqual([
        [1, 2, 3, 4, 5],
        [2, 4, 6, 8, 10],
        [3, 6, 9, 12, 15],
      ]);
    }
  });
});

/**
 * Combination charts (columns + lines/areas, dual axes), time axes (`c:dateAx` with irregular,
 * out-of-order and 1904 dates), slide-vs-workbook parity, unsupported combo fallbacks on slides,
 * and full chart text indexing for search/AI (#4908).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { extractPptx } from "../../src/core/documents/formats/pptx";
import {
  type ChartItem,
  type DeckDrawing,
  drawPptx,
  type SlideDrawing,
} from "../../src/core/documents/formats/pptxDrawing";
import { readWorkbook } from "../../src/core/documents/formats/xlsx";
import { readWorkbookChartPart } from "../../src/core/documents/formats/xlsxChartSource";
import { openPackage } from "../../src/core/documents/formats/zip";
import { OfficeChartView } from "../../src/renderer/src/viewer/charts/OfficeChartView";
import { xlsxPackage } from "../helpers/office";
import { pptxOf } from "../helpers/pptx";

const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const rel = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const relsXml = (items: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL_NS}">${items}</Relationships>`;

const chartTitleXml = (title: string) =>
  `<c:title><c:tx><c:rich><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>${title}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;

const strCache = (items: readonly string[]) =>
  `<c:strCache><c:ptCount val="${items.length}"/>${items
    .map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)
    .join("")}</c:strCache>`;

const numCache = (items: readonly number[], formatCode?: string) =>
  `<c:numCache>${formatCode ? `<c:formatCode>${formatCode}</c:formatCode>` : ""}<c:ptCount val="${items.length}"/>${items
    .map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)
    .join("")}</c:numCache>`;

const slideChartFrame = (rId = "rId1") =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="914400"/><a:ext cx="8229600" cy="4572000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rId}"/></a:graphicData></a:graphic></p:graphicFrame>`;

const sheetChartDrawing = (rId = "rId1") =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><xdr:twoCellAnchor><xdr:from><xdr:col>4</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>12</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>16</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${rId}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`;

/** Builds a column + line dual-axis combo chart XML usable in both .pptx and .xlsx. */
function revenueMarginComboXml(
  options: { omitLineCat?: boolean; reverseAxisOrder?: boolean } = {},
): string {
  const cats = ["Q1", "Q2", "Q3", "Q4"];
  const rev = [120, 180, 240, 300];
  const margin = [0.12, 0.18, 0.22, 0.28];
  const primaryAx = `<c:valAx><c:axId val="20"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/><c:max val="300"/></c:scaling><c:axPos val="l"/><c:majorGridlines/><c:numFmt formatCode="&quot;$&quot;#,##0" sourceLinked="0"/></c:valAx>`;
  const secondaryAx = `<c:valAx><c:axId val="40"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/><c:max val="0.3"/></c:scaling><c:axPos val="r"/><c:numFmt formatCode="0%" sourceLinked="0"/></c:valAx>`;
  const axesXml = options.reverseAxisOrder
    ? `${secondaryAx}${primaryAx}`
    : `${primaryAx}${secondaryAx}`;
  const lineCat = options.omitLineCat
    ? ""
    : `<c:cat><c:strRef><c:f>Data!$A$2:$A$5</c:f>${strCache(cats)}</c:strRef></c:cat>`;
  return `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${chartTitleXml("Revenue and Margin")}<c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Data!$B$1</c:f>${strCache(["Revenue"])}</c:strRef></c:tx><c:cat><c:strRef><c:f>Data!$A$2:$A$5</c:f>${strCache(cats)}</c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$5</c:f>${numCache(rev)}</c:numRef></c:val></c:ser><c:axId val="10"/><c:axId val="20"/></c:barChart><c:lineChart><c:grouping val="standard"/><c:ser><c:idx val="1"/><c:tx><c:strRef><c:f>Data!$C$1</c:f>${strCache(["Margin"])}</c:strRef></c:tx>${lineCat}<c:val><c:numRef><c:f>Data!$C$2:$C$5</c:f>${numCache(margin)}</c:numRef></c:val></c:ser><c:axId val="30"/><c:axId val="40"/></c:lineChart><c:catAx><c:axId val="10"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/></c:catAx><c:catAx><c:axId val="30"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="1"/><c:axPos val="t"/></c:catAx>${axesXml}</c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;
}

/** Builds a `<c:dateAx>` chart XML (line or column) with explicit serials and optional 1904 epoch. */
function dateAxisChartXml(input: {
  kind: "line" | "column";
  serials: readonly number[];
  values: readonly number[];
  date1904?: boolean;
  title?: string;
  formatCode?: string;
}): string {
  const fmt = input.formatCode ?? "yyyy-mm-dd";
  const groupOpen =
    input.kind === "column"
      ? `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>`
      : `<c:lineChart><c:grouping val="standard"/>`;
  const groupClose = input.kind === "column" ? `</c:barChart>` : `</c:lineChart>`;
  const date1904Tag = input.date1904 ? `<c:date1904 val="1"/>` : "";
  return `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">${date1904Tag}<c:chart>${chartTitleXml(input.title ?? "Readings")}<c:plotArea>${groupOpen}<c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Data!$B$1</c:f>${strCache(["Readings"])}</c:strRef></c:tx><c:cat><c:numRef><c:f>Data!$A$2:$A$${input.serials.length + 1}</c:f>${numCache(input.serials, fmt)}</c:numRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$${input.values.length + 1}</c:f>${numCache(input.values)}</c:numRef></c:val></c:ser><c:axId val="10"/><c:axId val="20"/>${groupClose}<c:dateAx><c:axId val="10"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:numFmt formatCode="${fmt}" sourceLinked="0"/></c:dateAx><c:valAx><c:axId val="20"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:majorGridlines/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;
}

function buildWorkbookBytes(sheetXml: string, chartXml: string, date1904 = false): Uint8Array {
  const styles = `<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs>`;
  const bytes = xlsxPackage({
    sheets: [
      {
        name: "Data",
        xml: `${sheetXml}<drawing r:id="rId1"/>`,
        rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
      },
    ],
    styles,
    ...(date1904 ? { date1904: true } : {}),
    parts: [
      { name: "xl/drawings/drawing1.xml", data: sheetChartDrawing("rId1") },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: relsXml(rel("rId1", "chart", "../charts/chart1.xml")),
      },
      { name: "xl/charts/chart1.xml", data: chartXml },
    ],
  });
  return new Uint8Array(bytes);
}

function buildSlideBytes(chartXml: string): Uint8Array {
  return new Uint8Array(
    pptxOf({
      slides: [
        {
          shapes: slideChartFrame("rId1"),
          rels: rel("rId1", "chart", "../charts/chart1.xml"),
        },
      ],
      parts: [{ name: "ppt/charts/chart1.xml", data: chartXml }],
    }),
  );
}

function firstChartOf(deck: DeckDrawing): ChartItem {
  const slide = deck.slides[0];
  if (!slide || "failed" in slide) throw new Error("Expected drawn slide 1.");
  const item = (slide as SlideDrawing).items.find(
    (each): each is ChartItem => each.kind === "chart",
  );
  if (!item) throw new Error("Expected chart item on slide 1.");
  return item;
}

const stripClipIds = (svg: string) =>
  svg.replace(/id="[^"]*"/g, 'id="c"').replace(/url\(#[^)]*\)/g, "url(#c)");

describe("combo charts, dual axes, date axes, and full chart text (#4908)", () => {
  // protects=column + line dual-axis combo charts read every group, series, and both axes with identical SVG on slides and spreadsheets; fails_when=line series is lost, second axis is ignored, or slide and workbook diverge
  test("reads column + line dual-axis combo charts identically on slides and workbooks", async () => {
    const chartXml = revenueMarginComboXml({ reverseAxisOrder: true });
    const sheetXml = [
      `<sheetData>`,
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Quarter</t></is></c><c r="B1" t="inlineStr"><is><t>Revenue</t></is></c><c r="C1" t="inlineStr"><is><t>Margin</t></is></c></row>`,
      `<row r="2"><c r="A2" t="inlineStr"><is><t>Q1</t></is></c><c r="B2"><v>120</v></c><c r="C2"><v>0.12</v></c></row>`,
      `<row r="3"><c r="A3" t="inlineStr"><is><t>Q2</t></is></c><c r="B3"><v>180</v></c><c r="C3"><v>0.18</v></c></row>`,
      `<row r="4"><c r="A4" t="inlineStr"><is><t>Q3</t></is></c><c r="B4"><v>240</v></c><c r="C4"><v>0.22</v></c></row>`,
      `<row r="5"><c r="A5" t="inlineStr"><is><t>Q4</t></is></c><c r="B5"><v>300</v></c><c r="C5"><v>0.28</v></c></row>`,
      `</sheetData>`,
    ].join("");

    const wbBytes = buildWorkbookBytes(sheetXml, chartXml);
    const wb = await readWorkbook(wbBytes, undefined, {});
    const wbResult = await readWorkbookChartPart(openPackage(wbBytes), "xl/charts/chart1.xml", wb);
    expect(wbResult.kind).toBe("chart");
    if (wbResult.kind !== "chart") return;

    const deck = await drawPptx(buildSlideBytes(chartXml));
    const slideItem = firstChartOf(deck);
    if (!slideItem.chart) throw new Error("Missing slide chart");

    for (const data of [wbResult.data, slideItem.chart]) {
      expect(data.kind).toBe("combo");
      expect(data.categories).toEqual(["Q1", "Q2", "Q3", "Q4"]);
      expect(data.series).toHaveLength(2);
      expect(data.series[0]).toMatchObject({
        name: "Revenue",
        kind: "column",
        axis: "primary",
        values: [120, 180, 240, 300],
      });
      expect(data.series[1]).toMatchObject({
        name: "Margin",
        kind: "line",
        axis: "secondary",
        values: [0.12, 0.18, 0.22, 0.28],
      });
      expect(data.axisFormat).toBe('"$"#,##0');
      expect(data.valueAxis).toEqual({ min: 0, max: 300 });
      expect(data.secondaryAxis).toMatchObject({
        axisFormat: "0%",
        scale: { min: 0, max: 0.3 },
      });
    }

    const wbSvg = stripClipIds(
      renderToStaticMarkup(
        createElement(OfficeChartView, { chart: wbResult.data, width: 560, height: 320 }),
      ),
    );
    const slideSvg = stripClipIds(
      renderToStaticMarkup(
        createElement(OfficeChartView, { chart: slideItem.chart, width: 560, height: 320 }),
      ),
    );
    expect(slideSvg).toBe(wbSvg);
  });

  // protects=slide text extracted for search and AI includes EVERY series of a combo chart (even when the line omits <c:cat>) and formats date serials as ISO dates; fails_when=the line's numbers disappear from slide text or dates read as raw serials
  test("extractPptx chart text keeps every combo series (even without line categories) and formats date serials", async () => {
    const comboBytes = buildSlideBytes(revenueMarginComboXml({ omitLineCat: true }));
    const { units, slides } = await extractPptx(comboBytes);
    const slideText = units[0]?.text ?? "";
    expect(slideText).toContain("Revenue and Margin");
    expect(slideText).toContain("Revenue\nQ1: 120, Q2: 180, Q3: 240, Q4: 300");
    expect(slideText).toContain("Margin\nQ1: 0.12, Q2: 0.18, Q3: 0.22, Q4: 0.28");
    expect(slides[0]?.charts[0]).toContain("Margin\nQ1: 0.12, Q2: 0.18, Q3: 0.22, Q4: 0.28");

    // Date-axis chart in 1904 date system: 43830 = 2024-01-01, 43831 = 2024-01-02, 43890 = 2024-03-01.
    const dateBytes = buildSlideBytes(
      dateAxisChartXml({
        kind: "line",
        serials: [43830, 43831, 43890],
        values: [10, 14, 28],
        date1904: true,
      }),
    );
    const dateExtracted = await extractPptx(dateBytes);
    expect(dateExtracted.units[0]?.text).toContain(
      "2024-01-01: 10, 2024-01-02: 14, 2024-03-01: 28",
    );
    expect(dateExtracted.units[0]?.text).not.toContain("43830");
  });

  // protects=undrawable combinations (e.g. column + scatter, horizontal bar + line, pie + line, 3 value axes) return unsupported on BOTH slides and spreadsheets so part of a chart is never drawn as whole; fails_when=a slide draws only the first group of an unsupported combo
  test("shows fallback box on slides and spreadsheets for unsupported combinations", async () => {
    const colAndScatter = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart>${chartTitleXml("Mixed Scatter")}<c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Bars</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$3</c:f>${numCache([10, 20])}</c:numRef></c:val></c:ser></c:barChart><c:scatterChart><c:ser><c:idx val="1"/><c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Dots</c:v></c:pt></c:strCache></c:strRef></c:tx><c:xVal><c:numRef><c:f>Data!$B$2:$B$3</c:f>${numCache([1, 2])}</c:numRef></c:xVal><c:yVal><c:numRef><c:f>Data!$C$2:$C$3</c:f>${numCache([5, 9])}</c:numRef></c:yVal></c:ser></c:scatterChart><c:catAx/><c:valAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const horizontalBarAndLine = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="bar"/><c:ser><c:idx val="0"/><c:val><c:numRef>${numCache([10, 20])}</c:numRef></c:val></c:ser></c:barChart><c:lineChart><c:ser><c:idx val="1"/><c:val><c:numRef>${numCache([1, 2])}</c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;

    const deck = await drawPptx(buildSlideBytes(colAndScatter));
    const item = firstChartOf(deck);
    expect(item.chart).toBeNull();
    expect(item.lines.join("\n")).toContain("Bars");
    expect(item.lines.join("\n")).toContain("Dots");

    const horizDeck = await drawPptx(buildSlideBytes(horizontalBarAndLine));
    expect(firstChartOf(horizDeck).chart).toBeNull();

    const sheetXml = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>X</t></is></c><c r="B1"><v>1</v></c><c r="C1"><v>5</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>A</t></is></c><c r="B2"><v>10</v></c><c r="C2"><v>5</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>B</t></is></c><c r="B3"><v>20</v></c><c r="C3"><v>9</v></c></row></sheetData>`;
    const wbBytes = buildWorkbookBytes(sheetXml, colAndScatter);
    const wb = await readWorkbook(wbBytes, undefined, {});
    expect(
      await readWorkbookChartPart(openPackage(wbBytes), "xl/charts/chart1.xml", wb),
    ).toMatchObject({ kind: "unsupported", reason: "unsupported-kind" });
  });

  // protects=time axes (c:dateAx) read irregular, out-of-order, and 1904-date-system workbooks and slides into identical ChartData and identical SVG pictures; fails_when=1904 dates shift by 4 years or slide and workbook diverge
  test("reads irregular, out-of-order, and 1904 date-system c:dateAx charts identically on slides and workbooks", async () => {
    // 1904 system: 2024-03-01 = 43890, 2024-01-01 = 43830, 2024-01-02 = 43831 (intentionally out of order).
    const serials = [43890, 43830, 43831];
    const values = [300, 100, 120];
    const chartXml = dateAxisChartXml({
      kind: "line",
      serials,
      values,
      date1904: true,
      title: "Irregular 1904 Dates",
    });
    const sheetXml = [
      `<sheetData>`,
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Date</t></is></c><c r="B1" t="inlineStr"><is><t>Readings</t></is></c></row>`,
      `<row r="2"><c r="A2" s="1"><v>43890</v></c><c r="B2"><v>300</v></c></row>`,
      `<row r="3"><c r="A3" s="1"><v>43830</v></c><c r="B3"><v>100</v></c></row>`,
      `<row r="4"><c r="A4" s="1"><v>43831</v></c><c r="B4"><v>120</v></c></row>`,
      `</sheetData>`,
    ].join("");

    const wbBytes = buildWorkbookBytes(sheetXml, chartXml, true);
    const wb = await readWorkbook(wbBytes, undefined, {});
    const wbRes = await readWorkbookChartPart(openPackage(wbBytes), "xl/charts/chart1.xml", wb);
    expect(wbRes.kind).toBe("chart");
    if (wbRes.kind !== "chart") return;

    const deck = await drawPptx(buildSlideBytes(chartXml));
    const slideItem = firstChartOf(deck);
    if (!slideItem.chart) throw new Error("Missing slide date chart");

    for (const data of [wbRes.data, slideItem.chart]) {
      expect(data.date1904).toBe(true);
      expect(data.dateAxis).toMatchObject({
        dates: [43890, 43830, 43831],
        format: "yyyy-mm-dd",
      });
    }

    const wbSvg = stripClipIds(
      renderToStaticMarkup(
        createElement(OfficeChartView, { chart: wbRes.data, width: 560, height: 320 }),
      ),
    );
    const slideSvg = stripClipIds(
      renderToStaticMarkup(
        createElement(OfficeChartView, { chart: slideItem.chart, width: 560, height: 320 }),
      ),
    );
    expect(slideSvg).toBe(wbSvg);
    expect(wbSvg).toContain(">2024-01-01<");
    expect(wbSvg).toContain(">2024-02-01<");
    expect(wbSvg).toContain(">2024-03-01<");
    expect(wbSvg).not.toContain("2020-");
  });
});

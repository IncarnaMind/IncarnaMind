/**
 * Review round 3 tests for workbook and slide charts (#2079):
 * Rule 1 (General is a format in `pickLabelFormat`), Rule 3 (whole-column/row on cut or damaged
 * sheets), Rule 4 (leading-decimal formats & filtered series exclusion), Rule 5 (linear-time
 * adversarial freeze inputs), and the 5 explicit guard tests.
 */
import { describe, expect, test } from "vitest";
import type { Sheet, Workbook } from "../../src/core/documents/formats/grid";
import { displayNumber } from "../../src/core/documents/formats/numberDisplay";
import {
  chartLines,
  pickLabelFormat,
  readChartWithFallback,
} from "../../src/core/documents/formats/officeChart";
import { cellIndex } from "../../src/core/documents/formats/sheetLayout";
import { readWorkbook } from "../../src/core/documents/formats/xlsx";
import {
  createWorkbookCellIndex,
  createWorkbookChartResolver,
  readWorkbookChart,
  type WorkedCellMap,
  workbookColourContext,
} from "../../src/core/documents/formats/xlsxChartSource";
import { xlsxPackage } from "../helpers/office";

const chartDoc = (body: string) =>
  `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea>${body}</c:plotArea><c:legend><c:legendPos val="r"/></c:legend></c:chart></c:chartSpace>`;

const makeSheet = (overrides: Partial<Sheet> & { name: string }): Sheet => ({
  rowCount: 0,
  columnCount: 0,
  cells: [],
  merges: [],
  columnWidths: [],
  ...overrides,
});

const makeWorkbook = (overrides: Partial<Workbook> = {}): Workbook => ({
  sheets: [],
  truncated: false,
  rowsCut: [],
  sheetsNotRead: [],
  hiddenSheets: [],
  unreadable: [],
  ...overrides,
});

function simpleBook(input: {
  sheetXml: string;
  styles?: string;
  sheetName?: string;
}): Promise<Workbook> {
  const bytes = new Uint8Array(
    xlsxPackage({
      sheets: [{ name: input.sheetName ?? "Data", xml: input.sheetXml }],
      ...(input.styles ? { styles: input.styles } : {}),
    }),
  );
  return readWorkbook(bytes, undefined, {});
}

describe("Rule 1: General is a format (pickLabelFormat)", () => {
  test("follows label -> cell -> pointSaved -> seriesSaved -> axis and stops at General", () => {
    expect(
      pickLabelFormat({
        label: "General",
        cell: "0%",
        pointSaved: "$0.00",
        seriesSaved: "0",
        axis: "0.0",
      }),
    ).toBe("General");
    expect(
      pickLabelFormat({
        label: null,
        cell: "General",
        pointSaved: "0%",
        seriesSaved: "#,##0",
        axis: "0",
      }),
    ).toBe("General");
    expect(
      pickLabelFormat({
        label: null,
        cell: null,
        pointSaved: "general",
        seriesSaved: "0%",
        axis: "0%",
      }),
    ).toBe("General");
    expect(
      pickLabelFormat({
        label: null,
        cell: null,
        pointSaved: null,
        seriesSaved: "General",
        axis: "0%",
      }),
    ).toBe("General");
    expect(
      pickLabelFormat({
        label: null,
        cell: null,
        pointSaved: null,
        seriesSaved: null,
        axis: "0.0%",
      }),
    ).toBe("0.0%");
    expect(pickLabelFormat({})).toBeNull();
  });

  test("mixed-formats, percent-then-general, format-cleared, and label-general keep General per point", async () => {
    const styles = `<numFmts count="3"><numFmt numFmtId="200" formatCode="#,##0"/><numFmt numFmtId="201" formatCode="0%"/><numFmt numFmtId="202" formatCode="0"/></numFmts><fonts><font><sz val="11"/></font></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf numFmtId="0"/><xf numFmtId="200" applyNumberFormat="1"/><xf numFmtId="201" applyNumberFormat="1"/><xf numFmtId="202" applyNumberFormat="1"/></cellXfs>`;

    const mixedWb = await simpleBook({
      styles,
      sheetXml: `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Units</t></is></c><c r="B1" s="1"><v>1200</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Rate</t></is></c><c r="B2"><v>0.45</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Share</t></is></c><c r="B3"><v>0.5</v></c></row><row r="4"><c r="A4" t="inlineStr"><is><t>Orders</t></is></c><c r="B4" s="1"><v>900</v></c></row></sheetData>`,
    });
    const mixedChart = chartDoc(
      `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>S0</c:v></c:tx><c:cat><c:strRef><c:f>Data!$A$1:$A$4</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$4</c:f><c:numCache><c:formatCode>#,##0</c:formatCode><c:ptCount val="4"/><c:pt idx="0"><c:v>1200</c:v></c:pt><c:pt idx="1"><c:v>0.45</c:v></c:pt><c:pt idx="2"><c:v>0.5</c:v></c:pt><c:pt idx="3"><c:v>900</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser><c:dLbls><c:showVal val="1"/></c:dLbls></c:barChart><c:catAx/><c:valAx/>`,
    );
    const mixedRes = readWorkbookChart(mixedChart, mixedWb);
    expect(mixedRes.kind).toBe("chart");
    if (mixedRes.kind === "chart") {
      expect(mixedRes.data.series[0]?.pointFormats).toEqual([
        "#,##0",
        "General",
        "General",
        "#,##0",
      ]);
    }

    const pctThenGenWb = await simpleBook({
      styles,
      sheetXml: `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Margin</t></is></c><c r="B1" s="2"><v>0.35</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Orders</t></is></c><c r="B2"><v>12</v></c></row></sheetData>`,
    });
    const pctChart = chartDoc(
      `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>S0</c:v></c:tx><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f><c:numCache><c:formatCode>0%</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>0.35</c:v></c:pt><c:pt idx="1"><c:v>12</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser><c:dLbls><c:showVal val="1"/></c:dLbls></c:barChart><c:catAx/><c:valAx/>`,
    );
    const pctRes = readWorkbookChart(pctChart, pctThenGenWb);
    expect(pctRes.kind).toBe("chart");
    if (pctRes.kind === "chart") {
      expect(pctRes.data.series[0]?.pointFormats).toEqual(["0%", "General"]);
    }

    const clearedWb = await simpleBook({
      styles,
      sheetXml: `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>A</t></is></c><c r="B1"><v>12.4</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>B</t></is></c><c r="B2"><v>7.6</v></c></row></sheetData>`,
    });
    const clearedChart = chartDoc(
      `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>S0</c:v></c:tx><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f><c:numCache><c:formatCode>0</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>12.4</c:v></c:pt><c:pt idx="1"><c:v>7.6</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser><c:dLbls><c:showVal val="1"/></c:dLbls></c:barChart><c:catAx/><c:valAx/>`,
    );
    const clearedRes = readWorkbookChart(clearedChart, clearedWb);
    expect(clearedRes.kind).toBe("chart");
    if (clearedRes.kind === "chart") {
      expect(clearedRes.data.labelFormat).toBe("General");
      expect(clearedRes.data.axisFormat).toBe("General");
    }

    const labelGenWb = await simpleBook({
      styles,
      sheetXml: `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>A</t></is></c><c r="B1" s="3"><v>0.45</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>B</t></is></c><c r="B2" s="3"><v>0.6</v></c></row></sheetData>`,
    });
    const labelGenChart = chartDoc(
      `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>S</c:v></c:tx><c:dLbls><c:numFmt formatCode="General" sourceLinked="0"/><c:showVal val="1"/></c:dLbls><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/>`,
    );
    const labelGenRes = readWorkbookChart(labelGenChart, labelGenWb);
    expect(labelGenRes.kind).toBe("chart");
    if (labelGenRes.kind === "chart") {
      expect(labelGenRes.data.labelFormat).toBe("General");
      expect(labelGenRes.data.axisFormat).toBe("0");
    }

    const slideGeneral = readChartWithFallback(
      chartDoc(
        `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>S</c:v></c:tx><c:dLbls><c:numFmt formatCode="General" sourceLinked="0"/><c:showVal val="1"/></c:dLbls><c:cat><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>A</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:formatCode>0%</c:formatCode><c:ptCount val="1"/><c:pt idx="0"><c:v>0.45</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx><c:numFmt formatCode="0%" sourceLinked="0"/></c:valAx>`,
      ),
      workbookColourContext(),
    );
    expect(slideGeneral.kind).toBe("chart");
    if (slideGeneral.kind === "chart") {
      expect(slideGeneral.data.labelFormat).toBe("General");
      expect(slideGeneral.data.axisFormat).toBe("0%");
    }
  });

  test("Excel General never rounds tiny scientific numbers like 4.1e-7 to 0", () => {
    expect(displayNumber(4.1e-7, "General", { generalWidth: 11 }).text).toBe("4.1e-7");
    expect(displayNumber(2.2e-7, "General", { generalWidth: 11 }).text).toBe("2.2e-7");
    expect(displayNumber(9.8e-8, "General", { generalWidth: 11 }).text).toBe("9.8e-8");
  });
});

describe("Rule 3: whole-column and whole-row refs on cut or damaged sheets", () => {
  const wholeColChart = (withCompleteCache: boolean) =>
    chartDoc(
      `<c:pieChart><c:ser><c:idx val="0"/><c:tx><c:v>S0</c:v></c:tx><c:cat><c:strRef><c:f>Data!$A:$A</c:f>${
        withCompleteCache
          ? `<c:strCache><c:ptCount val="10"/>${Array.from({ length: 10 }, (_, i) => `<c:pt idx="${i}"><c:v>M${i + 1}</c:v></c:pt>`).join("")}</c:strCache>`
          : ""
      }</c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B:$B</c:f>${
        withCompleteCache
          ? `<c:numCache><c:ptCount val="10"/>${Array.from({ length: 10 }, (_, i) => `<c:pt idx="${i}"><c:v>${(i + 1) * 10}</c:v></c:pt>`).join("")}</c:numCache>`
          : ""
      }</c:numRef></c:val></c:ser><c:dLbls><c:showPercent val="1"/></c:dLbls></c:pieChart>`,
    );

  test("uses all saved points (never partial rows) when sheet is damaged or cut, else unsupported box", async () => {
    const partialRows = Array.from(
      { length: 6 },
      (_, i) =>
        `<row r="${i + 1}"><c r="A${i + 1}" t="inlineStr"><is><t>M${i + 1}</t></is></c><c r="B${i + 1}"><v>${(i + 1) * 10}</v></c></row>`,
    ).join("");
    const wb = await simpleBook({ sheetXml: `<sheetData>${partialRows}</sheetData>` });

    const damagedWb: Workbook = { ...wb, damagedSheets: ["Data"] };
    const fromCache = readWorkbookChart(wholeColChart(true), damagedWb);
    expect(fromCache.kind).toBe("chart");
    if (fromCache.kind === "chart") {
      expect(fromCache.data.series[0]?.values).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
      expect(fromCache.data.categories).toHaveLength(10);
    }

    const noCache = readWorkbookChart(wholeColChart(false), damagedWb);
    expect(noCache.kind).toBe("unsupported");
    if (noCache.kind === "unsupported") expect(noCache.reason).toBe("no-data");

    const cutWb: Workbook = { ...wb, rowsCut: [{ sheet: "Data", from: 7 }] };
    const fromCutCache = readWorkbookChart(wholeColChart(true), cutWb);
    expect(fromCutCache.kind).toBe("chart");
    if (fromCutCache.kind === "chart") {
      expect(fromCutCache.data.series[0]?.values).toHaveLength(10);
    }

    const wholeRowChart = chartDoc(
      `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>R</c:v></c:tx><c:val><c:numRef><c:f>Data!$1:$1</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/>`,
    );
    const wholeRowRes = readWorkbookChart(wholeRowChart, cutWb);
    expect(wholeRowRes.kind).toBe("unsupported");
  });
});

describe("Rule 4: leading-decimal formats and filtered-out series", () => {
  test("leading-decimal formats (.0% and .00) keep their decimals", () => {
    expect(displayNumber(0.045, ".0%").text).toBe("4.5%");
    expect(displayNumber(0.125, ".0%").text).toBe("12.5%");
    expect(displayNumber(0.4, ".0%").text).toBe("40.0%");
    expect(displayNumber(0.995, ".0%").text).toBe("99.5%");
    expect(displayNumber(0.4, ".00").text).toBe(".40");
    expect(displayNumber(1234.5, ".00").text).toBe("1234.50");
  });

  test("filtered-out c15:ser inside extLst is excluded from chartLines fallback text", () => {
    const xml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:c15="http://schemas.microsoft.com/office/drawing/2012/chart"><c:chart><c:plotArea><c:radarChart><c:ser><c:idx val="0"/><c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Visible series</c:v></c:pt></c:strCache></c:strRef></c:tx><c:val><c:numRef><c:numCache><c:ptCount val="1"/><c:pt idx="0"><c:v>42</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:radarChart></c:plotArea><c:extLst><c:ext uri="{filtered}"><c15:filteredSeriesTitle/><c15:barChart><c15:ser><c15:tx><c:v>Hidden filtered series</c:v></c15:tx><c15:val><c:numLit><c:pt idx="0"><c:v>999</c:v></c:pt></c:numLit></c15:val></c15:ser></c15:barChart></c:ext></c:extLst></c:chart></c:chartSpace>`;
    const lines = chartLines(xml);
    expect(lines.some((line) => line.includes("Visible series"))).toBe(true);
    expect(lines.some((line) => line.includes("Hidden filtered series"))).toBe(false);
  });
});

describe("Rule 5: linear-time work on all 4 adversarial freeze inputs", () => {
  test("20,000 defined names referenced across 20 series resolves linearly", () => {
    const names = [
      {
        name: "top_all",
        sheet: null,
        refersTo: Array.from({ length: 25 }, (_, i) => `tp_${i}`).join(","),
      },
      ...Array.from({ length: 25 }, (_, i) => ({
        name: `tp_${i}`,
        sheet: null,
        refersTo: Array.from({ length: 800 }, (_, j) => `nm_x${i * 800 + j}`).join(","),
      })),
      ...Array.from({ length: 20_000 }, (_, k) => ({
        name: `nm_x${k}`,
        sheet: null,
        refersTo: "Data!$B$2",
      })),
    ];
    const wb = makeWorkbook({
      sheets: [
        makeSheet({
          name: "Data",
          rowCount: 2,
          columnCount: 2,
          cells: [{ row: 2, column: 1, value: "5", numeric: true, raw: 5 }],
        }),
      ],
      facts: { names },
    });
    const ser = `<c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>top_all</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>top_all</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>top_all</c:f></c:numRef></c:val></c:ser>`;
    const xml = chartDoc(
      `<c:barChart><c:barDir val="col"/>${ser.repeat(20)}</c:barChart><c:catAx/><c:valAx/>`,
    );
    const t0 = performance.now();
    const res = readWorkbookChart(xml, wb);
    const ms = performance.now() - t0;
    expect(res.kind).toBe("unsupported");
    if (res.kind === "unsupported") expect(res.reason).toBe("too-many-points");
    expect(ms).toBeLessThan(1_000);
  });

  test("20,000-deep nested ser elements fail fast without quadratic descendant scans", () => {
    const depth = 20_000;
    const xml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/>${"<c:ser><c:val>".repeat(depth)}${"</c:val></c:ser>".repeat(depth)}</c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const wb = makeWorkbook();
    const t0 = performance.now();
    const res = readWorkbookChart(xml, wb);
    const ms = performance.now() - t0;
    expect(res.kind).toBe("unsupported");
    expect(ms).toBeLessThan(1_000);
  });

  test("huge open-square-bracket formula finishes linearly without regex backtracking", () => {
    const open = ",[".repeat(50_000);
    const xml = chartDoc(
      `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>${open}</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/>`,
    );
    const wb = makeWorkbook();
    const t0 = performance.now();
    const res = readWorkbookChart(xml, wb);
    const ms = performance.now() - t0;
    expect(res.kind).toBe("unsupported");
    expect(ms).toBeLessThan(1_000);
  });

  test("thousands of hidden rows across many union ranges stay linear via binary search", () => {
    const hiddenRows = new Set<number>();
    for (let r = 1; r <= 20_000; r += 2) hiddenRows.add(r);
    const wb = makeWorkbook({
      sheets: [
        makeSheet({
          name: "Data",
          rowCount: 20_000,
          columnCount: 2,
          hiddenRows,
        }),
      ],
    });
    const union = Array.from(
      { length: 200 },
      (_, i) => `Data!$B$${i * 100 + 1}:$B$${i * 100 + 99}`,
    ).join(",");
    const xml = chartDoc(
      `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numRef><c:f>(${union})</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/>`,
    );
    const t0 = performance.now();
    const res = readWorkbookChart(xml, wb);
    const ms = performance.now() - t0;
    expect(res.kind).toBe("unsupported");
    expect(ms).toBeLessThan(1_000);
  });
});

describe("Guard tests (1, 2, 3, 5 — each fails if its guard is removed)", () => {
  test("Guard 1: iterArea point limit refuses $A$1:$XFD$1048576 immediately as too-many-points", () => {
    const wb = makeWorkbook({
      sheets: [makeSheet({ name: "Data", rowCount: 1, columnCount: 1 })],
    });
    const resolver = createWorkbookChartResolver(wb);
    const t0 = performance.now();
    const res = resolver.resolveValues("Data!$A$1:$XFD$1048576", true);
    const ms = performance.now() - t0;
    expect(res?.status).toBe("too-many-points");
    expect(ms).toBeLessThan(200);
  });

  test("Guard 2: facts.cut in createWorkbookCellIndex stops reading past the cut even when rowsCut is empty", () => {
    const wb = makeWorkbook({
      sheets: [
        makeSheet({
          name: "Data",
          rowCount: 3,
          columnCount: 2,
          cells: [
            { row: 1, column: 1, value: "10", numeric: true, raw: 10 },
            { row: 2, column: 1, value: "20", numeric: true, raw: 20 },
            { row: 3, column: 1, value: "30", numeric: true, raw: 30 },
          ],
        }),
      ],
      facts: { cut: [{ sheet: "Data", from: 4 }] },
    });
    const idx = createWorkbookCellIndex(wb);
    const resolver = createWorkbookChartResolver(wb, null, idx);
    const res = resolver.resolveValues("Data!$B$1:$B$5", true);
    expect(res?.status).toBe("past-limit");
  });

  test("Guard 3: #N/A (both worked out and saved) plots as null, never 0", () => {
    const wb = makeWorkbook({
      sheets: [
        makeSheet({
          name: "Data",
          rowCount: 3,
          columnCount: 2,
          cells: [{ row: 1, column: 1, value: "10", numeric: true, raw: 10 }],
          saved: new Map([["B2", "#N/A"]]),
          formulas: new Map([["B3", "=NA()"]]),
        }),
      ],
    });
    const worked: WorkedCellMap = new Map([
      ["Data", { cells: new Map([[cellIndex(3, 1), "#N/A"]]) }],
    ]);
    const xml = chartDoc(
      `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>S</c:v></c:tx><c:val><c:numRef><c:f>Data!$B$1:$B$3</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/>`,
    );
    const res = readWorkbookChart(xml, wb, worked);
    expect(res.kind).toBe("chart");
    if (res.kind === "chart") {
      expect(res.data.series[0]?.values).toEqual([10, null, null]);
    }
  });

  test("Guard 5: category that couldn't be worked out returns unsupported box instead of blank name", () => {
    const wb = makeWorkbook({
      sheets: [
        makeSheet({
          name: "Data",
          rowCount: 2,
          columnCount: 2,
          cells: [
            { row: 1, column: 0, value: "Q1", numeric: false },
            { row: 1, column: 1, value: "10", numeric: true, raw: 10 },
            { row: 2, column: 1, value: "20", numeric: true, raw: 20 },
          ],
          formulas: new Map([["A2", "=UNKNOWNFUNC()"]]),
        }),
      ],
    });
    const worked: WorkedCellMap = new Map([
      ["Data", { cells: new Map(), notWorked: new Set([cellIndex(2, 0)]) }],
    ]);
    const xml = chartDoc(
      `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx><c:v>S</c:v></c:tx><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/>`,
    );
    const withNotWorked = readWorkbookChart(xml, wb, worked);
    expect(withNotWorked.kind).toBe("unsupported");
    if (withNotWorked.kind === "unsupported") expect(withNotWorked.reason).toBe("no-data");

    const withUnsaved = readWorkbookChart(xml, wb);
    expect(withUnsaved.kind).toBe("unsupported");
    if (withUnsaved.kind === "unsupported") expect(withUnsaved.reason).toBe("no-data");
  });
});

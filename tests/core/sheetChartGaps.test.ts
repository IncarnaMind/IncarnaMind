/**
 * Core tests for spreadsheet chart gaps (#4925):
 * - Blank/missing category names stay empty instead of position numbers.
 * - Pie percentages honour the label's own format (0.0% -> 33.3%) and show alongside values when both are on.
 * - Impossible ISO dates (e.g. 2024-02-31) are rejected so cells keep their literal text.
 * - Bare `<c:date1904/>` without a `val` attribute means on, for the values the chart saved itself.
 * - Daily dates under a `yyyy-mm` `<c:catAx>` either refine to `yyyy-mm-dd` or flag once-per-change deduplication.
 */
import { describe, expect, test } from "vitest";
import { isoDateToSerial } from "../../src/core/documents/formats/numbers";
import {
  chartLines,
  chartText,
  readChartWithFallback,
} from "../../src/core/documents/formats/officeChart";
import { readWorkbook } from "../../src/core/documents/formats/xlsx";
import {
  readWorkbookChartPart,
  workbookColourContext,
} from "../../src/core/documents/formats/xlsxChartSource";
import { openPackage } from "../../src/core/documents/formats/zip";
import { xlsxPackage } from "../helpers/office";

const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const rel = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const relsXml = (items: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL_NS}">${items}</Relationships>`;

const sheetDrawing = (rId = "rId1") =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><xdr:twoCellAnchor><xdr:from><xdr:col>4</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>12</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>16</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${rId}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`;

const stylesWith = (formats: { id: number; code: string }[], xfs: number[]) =>
  `<numFmts count="${formats.length}">${formats
    .map((f) => `<numFmt numFmtId="${f.id}" formatCode="${f.code}"/>`)
    .join(
      "",
    )}</numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellXfs count="${xfs.length}">${xfs
    .map((id) => `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>`)
    .join("")}</cellXfs>`;

function buildWorkbookBytes(sheetXml: string, chartXml: string, stylesXml?: string): Uint8Array {
  return new Uint8Array(
    xlsxPackage({
      sheets: [
        {
          name: "Data",
          xml: `${sheetXml}<drawing r:id="rId1"/>`,
          rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
        },
      ],
      ...(stylesXml && { styles: stylesXml }),
      parts: [
        { name: "xl/drawings/drawing1.xml", data: sheetDrawing("rId1") },
        {
          name: "xl/drawings/_rels/drawing1.xml.rels",
          data: relsXml(rel("rId1", "chart", "../charts/chart1.xml")),
        },
        { name: "xl/charts/chart1.xml", data: chartXml },
      ],
    }),
  );
}

describe("Spreadsheet chart gaps — core (#4925)", () => {
  test("blank or shorter category ranges stay empty instead of showing position numbers", async () => {
    const sheetXml = `<sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>Jan</t></is></c><c r="B1"><v>10</v></c></row>
      <row r="2"><c r="B2"><v>20</v></c></row>
      <row r="3"><c r="A3" t="inlineStr"><is><t>Mar</t></is></c><c r="B3"><v>30</v></c></row>
      <row r="4"><c r="B4"><v>40</v></c></row>
    </sheetData>`;
    // Category range A1:A3 is shorter than B1:B4, and A2 is blank.
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$1:$A$3</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$4</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const bytes = buildWorkbookBytes(sheetXml, chartXml);
    const workbook = await readWorkbook(bytes);
    const result = await readWorkbookChartPart(
      openPackage(bytes),
      "xl/charts/chart1.xml",
      workbook,
    );
    expect(result.kind).toBe("chart");
    if (result.kind === "chart") {
      expect(result.data.categories).toEqual(["Jan", "", "Mar", ""]);
    }

    // Slide chart with sparse strCache keeps blank slots empty; chart with no <c:cat> keeps 1..N.
    const ctx = workbookColourContext();
    const sparseSlide = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:cat><c:strRef><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>North</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:ptCount val="3"/><c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="1"><c:v>8</c:v></c:pt><c:pt idx="2"><c:v>12</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    const sparseRes = readChartWithFallback(sparseSlide, ctx);
    expect(sparseRes.kind).toBe("chart");
    if (sparseRes.kind === "chart") {
      expect(sparseRes.data.categories).toEqual(["North", "", ""]);
    }

    const noCat = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:val><c:numRef><c:numCache><c:ptCount val="3"/><c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="1"><c:v>8</c:v></c:pt><c:pt idx="2"><c:v>12</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    const noCatRes = readChartWithFallback(noCat, ctx);
    expect(noCatRes.kind).toBe("chart");
    if (noCatRes.kind === "chart") {
      expect(noCatRes.data.categories).toEqual(["1", "2", "3"]);
    }
  });

  test("pie percentage format (0.0%) and value+percentage both on are read separately", async () => {
    const styles = stylesWith([{ id: 164, code: "&quot;$&quot;#,##0" }], [0, 164]);
    const sheetXml = `<sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>North</t></is></c><c r="B1" s="1"><v>100</v></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>South</t></is></c><c r="B2" s="1"><v>200</v></c></row>
    </sheetData>`;

    // Percent only with 0.0% own format.
    const pctOnlyXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:pieChart><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser><c:dLbls><c:numFmt formatCode="0.0%" sourceLinked="0"/><c:showPercent val="1"/></c:dLbls></c:pieChart></c:plotArea></c:chart></c:chartSpace>`;
    const pctBytes = buildWorkbookBytes(sheetXml, pctOnlyXml, styles);
    const pctWb = await readWorkbook(pctBytes, undefined, {});
    const pctRes = await readWorkbookChartPart(
      openPackage(pctBytes),
      "xl/charts/chart1.xml",
      pctWb,
    );
    expect(pctRes.kind).toBe("chart");
    if (pctRes.kind === "chart") {
      expect(pctRes.data.dataLabels).toBe(true);
      expect(pctRes.data.dataLabelPercent).toBe(true);
      expect(pctRes.data.dataLabelValue).toBeUndefined();
      expect(pctRes.data.percentLabelFormat).toBe("0.0%");
    }

    // Both value and percentage on (bare CT_Boolean elements) with 0.0% label format and custom separator:
    // value format keeps the cell's "$#,##0" instead of applying 0.0% to 100.
    const bothXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:pieChart><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser><c:dLbls><c:numFmt formatCode="0.0%" sourceLinked="0"/><c:separator>; </c:separator><c:showVal/><c:showPercent/></c:dLbls></c:pieChart></c:plotArea></c:chart></c:chartSpace>`;
    const bothBytes = buildWorkbookBytes(sheetXml, bothXml, styles);
    const bothWb = await readWorkbook(bothBytes, undefined, {});
    const bothRes = await readWorkbookChartPart(
      openPackage(bothBytes),
      "xl/charts/chart1.xml",
      bothWb,
    );
    expect(bothRes.kind).toBe("chart");
    if (bothRes.kind === "chart") {
      expect(bothRes.data.dataLabels).toBe(true);
      expect(bothRes.data.dataLabelValue).toBe(true);
      expect(bothRes.data.dataLabelPercent).toBe(true);
      expect(bothRes.data.percentLabelFormat).toBe("0.0%");
      expect(bothRes.data.dataLabelSeparator).toBe("; ");
      expect(bothRes.data.series[0]?.labelFormat).toBe('"$"#,##0');
    }
  });

  test("a pie series with only a text style keeps its group's percentage format; an empty separator stays empty", async () => {
    const pie = (separator: string) =>
      `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:pieChart><c:ser><c:idx val="0"/><c:dLbls><c:txPr/></c:dLbls><c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>100</c:v></c:pt><c:pt idx="1"><c:v>200</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser><c:dLbls><c:numFmt formatCode="0.0%" sourceLinked="0"/>${separator}<c:showVal/><c:showPercent/></c:dLbls></c:pieChart></c:plotArea></c:chart></c:chartSpace>`;
    const read = (separator: string) => {
      const result = readChartWithFallback(pie(separator), workbookColourContext());
      if (result.kind !== "chart") throw new Error(result.kind);
      return result.data;
    };
    expect(read("").percentLabelFormat).toBe("0.0%");
    expect(read("").dataLabelSeparator).toBeUndefined();
    expect(read("<c:separator/>").dataLabelSeparator).toBe("");
    expect(read(`<c:separator>${"-".repeat(9000)}</c:separator>`).dataLabelSeparator).toHaveLength(
      32,
    );
  });

  test("dates read from cells keep the workbook's date system when the chart says 1904", async () => {
    const styles = stylesWith([{ id: 164, code: "yyyy-mm-dd" }], [0, 164]);
    const sheetXml = `<sheetData>
      <row r="1"><c r="A1" s="1"><v>45292</v></c><c r="B1"><v>10</v></c></row>
      <row r="2"><c r="A2" s="1"><v>45323</v></c><c r="B2"><v>20</v></c></row>
    </sheetData>`;
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:date1904/><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:cat><c:numRef><c:f>Data!$A$1:$A$2</c:f></c:numRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart><c:dateAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/></c:dateAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;
    const bytes = buildWorkbookBytes(sheetXml, chartXml, styles);
    const result = await readWorkbookChartPart(
      openPackage(bytes),
      "xl/charts/chart1.xml",
      await readWorkbook(bytes, undefined, {}),
    );
    if (result.kind !== "chart") throw new Error(result.kind);
    expect(result.data.categories).toEqual(["2024-01-01", "2024-02-01"]);
    expect(result.data.dateAxis?.dates).toEqual([45292, 45323]);
    expect(result.data.date1904).toBeUndefined();
  });

  test("impossible ISO dates (e.g. 2024-02-31) return null and stay literal cell text", async () => {
    expect(isoDateToSerial("2024-02-31", false)).toBeNull();
    expect(isoDateToSerial("2023-02-29", false)).toBeNull();
    expect(isoDateToSerial("2024-04-31", false)).toBeNull();
    expect(isoDateToSerial("2024-13-01", false)).toBeNull();
    expect(isoDateToSerial("2024-02-29", false)).not.toBeNull();

    const sheetXml = `<sheetData>
      <row r="1"><c r="A1" t="d"><v>2024-02-29</v></c><c r="B1"><v>10</v></c></row>
      <row r="2"><c r="A2" t="d"><v>2024-02-31</v></c><c r="B2"><v>20</v></c></row>
    </sheetData>`;
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:cat><c:strRef><c:f>Data!$A$1:$A$2</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$2</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const bytes = buildWorkbookBytes(sheetXml, chartXml);
    const workbook = await readWorkbook(bytes);
    const cells = workbook.sheets[0]?.cells ?? [];
    const bad = cells.find((c) => c.row === 2 && c.column === 0);
    expect(bad?.value).toBe("2024-02-31");
    expect(bad?.numeric).toBe(false);
    expect(bad?.raw).toBeUndefined();

    const res = await readWorkbookChartPart(openPackage(bytes), "xl/charts/chart1.xml", workbook);
    expect(res.kind).toBe("chart");
    if (res.kind === "chart") {
      expect(res.data.categories).toEqual(["2024-02-29", "2024-02-31"]);
    }
  });

  test("bare <c:date1904/> without a val attribute means on in charts and chart text", async () => {
    const ctx = workbookColourContext();
    const bare1904 = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:date1904/><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:cat><c:numRef><c:numCache><c:formatCode>yyyy-mm-dd</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>0</c:v></c:pt><c:pt idx="1"><c:v>1</c:v></c:pt></c:numCache></c:numRef></c:cat><c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>4</c:v></c:pt><c:pt idx="1"><c:v>7</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>`;
    const res = readChartWithFallback(bare1904, ctx);
    expect(res.kind).toBe("chart");
    if (res.kind === "chart") {
      expect(res.data.date1904).toBe(true);
      expect(res.data.categories).toEqual(["1904-01-01", "1904-01-02"]);
    }
    expect(chartText(bare1904)).toContain("1904-01-01");
    expect(chartLines(bare1904).join("\n")).toContain("1904-01-01");

    const explicitOff = bare1904.replace("<c:date1904/>", '<c:date1904 val="0"/>');
    const offRes = readChartWithFallback(explicitOff, ctx);
    expect(offRes.kind).toBe("chart");
    if (offRes.kind === "chart") {
      expect(offRes.data.date1904).toBeUndefined();
      expect(offRes.data.categories).toEqual(["1899-12-30", "1899-12-31"]);
    }
  });

  test("daily dates under yyyy-mm on c:catAx refine to yyyy-mm-dd when all identical, or flag deduplication across months", async () => {
    const styles = stylesWith([{ id: 164, code: "yyyy-mm" }], [0, 164]);
    // Serial 41275 is 2013-01-01 in 1900 epoch.
    const oneMonthRows = Array.from({ length: 10 }, (_, i) => {
      const r = i + 1;
      return `<row r="${r}"><c r="A${r}" s="1"><v>${41275 + i}</v></c><c r="B${r}"><v>${10 + i}</v></c></row>`;
    }).join("");
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:cat><c:numRef><c:f>Data!$A$1:$A$10</c:f></c:numRef></c:cat><c:val><c:numRef><c:f>Data!$B$1:$B$10</c:f></c:numRef></c:val></c:ser></c:lineChart><c:catAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>`;
    const oneBytes = buildWorkbookBytes(`<sheetData>${oneMonthRows}</sheetData>`, chartXml, styles);
    const oneWb = await readWorkbook(oneBytes, undefined, {});
    const oneRes = await readWorkbookChartPart(
      openPackage(oneBytes),
      "xl/charts/chart1.xml",
      oneWb,
    );
    expect(oneRes.kind).toBe("chart");
    if (oneRes.kind === "chart") {
      expect(oneRes.data.categories[0]).toBe("2013-01-01");
      expect(oneRes.data.categories[9]).toBe("2013-01-10");
      expect(oneRes.data.dedupeCategoryLabels).toBeUndefined();
    }

    // Two months (Jan 25..Feb 5, 2013 = 12 days) under yyyy-mm: keeps month labels and flags deduplication.
    const twoMonthRows = Array.from({ length: 12 }, (_, i) => {
      const r = i + 1;
      return `<row r="${r}"><c r="A${r}" s="1"><v>${41299 + i}</v></c><c r="B${r}"><v>${20 + i}</v></c></row>`;
    }).join("");
    const twoChartXml = chartXml.replace("$A$10", "$A$12").replace("$B$10", "$B$12");
    const twoBytes = buildWorkbookBytes(
      `<sheetData>${twoMonthRows}</sheetData>`,
      twoChartXml,
      styles,
    );
    const twoWb = await readWorkbook(twoBytes, undefined, {});
    const twoRes = await readWorkbookChartPart(
      openPackage(twoBytes),
      "xl/charts/chart1.xml",
      twoWb,
    );
    expect(twoRes.kind).toBe("chart");
    if (twoRes.kind === "chart") {
      expect(twoRes.data.categories[0]).toBe("2013-01");
      expect(twoRes.data.categories[11]).toBe("2013-02");
      expect(twoRes.data.dedupeCategoryLabels).toBe(true);
    }
  });
});

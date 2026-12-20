/**
 * A quote in a column far to the right of a wide sheet (such as BE or BZ) is on its saved cited
 * page (#3963): its Location records the 0-based columns it spans, and `planSheetCapture` slices
 * the 1,000 px picture to include the quoted cells — keeping row numbers, column letters, frozen
 * panes and the header row — without shrinking text.
 */
import { DOMParser } from "linkedom";
import { describe, expect, test } from "vitest";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import {
  CAPTURE_GAP_WIDTH,
  captureSpills,
  citedAreaCells,
  planSheetCapture,
  SHEET_ROW_HEADER_WIDTH,
} from "../../src/renderer/src/viewer/sheetCaptureSlice";
import { Axis } from "../../src/renderer/src/viewer/sheetGeometry";
import { CITED_PAGE_WIDTH, pageAreaOf, parsePageArea } from "../../src/shared/citedPage";
import { locationOf, parseLocation, quoteInUnits } from "../../src/shared/locations";
import { parseColumnSpan } from "../../src/shared/rowsCited";
import { xlsxPackage } from "../helpers/office";

const cell = (ref: string, value: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;

function wideSheet(frozen: boolean): Uint8Array {
  const views = frozen
    ? '<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>'
    : "";
  const xml =
    views +
    "<sheetData>" +
    `<row r="1">${cell("A1", "Item")}${cell("C1", "Control")}${cell("BE1", "Dredging")}${cell("BZ1", "Ballast")}${cell("CB1", "Tail")}</row>` +
    `<row r="2">${cell("A2", "Kestrel")}${cell("C2", "Osprey")}${cell("BE2", "Dredging: arrears payable within thirty ledger days")}${cell("BZ2", "Ballast: tonnage of twelve barges")}${cell("CB2", "End")}</row>` +
    "</sheetData>";
  return xlsxPackage({ sheets: [{ name: "Ledger", xml }] });
}

function sliceWidth(plan: ReturnType<typeof planSheetCapture>, columns: Axis): number {
  return (
    SHEET_ROW_HEADER_WIDTH +
    plan.gapBefore.length * CAPTURE_GAP_WIDTH +
    plan.shownColumns.reduce(
      (sum, col) => sum + (plan.columnWidths.get(col) ?? columns.size(col)),
      0,
    )
  );
}

describe("wide sheet cited-page capture (#3963)", () => {
  const columns80 = new Axis(0, 82, 64, new Map());
  const rows10 = new Axis(1, 10, 20, new Map());

  test("reproduction: BE (56) and BZ (77) sit past 1,000 px while C (2) is inside, and locationOf records columns", async () => {
    expect(SHEET_ROW_HEADER_WIDTH + columns80.start(2)).toBe(176);
    expect(SHEET_ROW_HEADER_WIDTH + columns80.start(56)).toBe(3632);
    expect(SHEET_ROW_HEADER_WIDTH + columns80.start(77)).toBe(4976);

    for (const frozen of [false, true]) {
      const { units } = await extractXlsx(wideSheet(frozen));
      const locC = locationOf(units, quoteInUnits(units, "Osprey"));
      const locBE = locationOf(units, quoteInUnits(units, "Dredging: arrears payable"));
      const locBZ = locationOf(units, quoteInUnits(units, "Ballast: tonnage of twelve barges"));

      expect(locC, `frozen=${frozen} col C`).toEqual({
        kind: "rows",
        sheet: "Ledger",
        from: 2,
        to: 2,
        columns: { from: 2, to: 2 },
      });
      expect(locBE, `frozen=${frozen} col BE`).toEqual({
        kind: "rows",
        sheet: "Ledger",
        from: 2,
        to: 2,
        columns: { from: 56, to: 56 },
      });
      expect(locBZ, `frozen=${frozen} col BZ`).toEqual({
        kind: "rows",
        sheet: "Ledger",
        from: 2,
        to: 2,
        columns: { from: 77, to: 77 },
      });
      // Round-trip through parseLocation and cited_pages area serialization.
      const reparsed = parseLocation(JSON.stringify(locBZ));
      expect(reparsed).toEqual(locBZ);
      if (reparsed && reparsed.kind === "rows") {
        expect(parsePageArea(JSON.stringify(pageAreaOf(reparsed)), parseColumnSpan)).toEqual({
          kind: "rows",
          sheet: "Ledger",
          from: 2,
          to: 2,
          columns: { from: 77, to: 77 },
        });
      }
    }
  });

  test("case 1: quote in the first columns (C) is unchanged from today (unsliced)", () => {
    const plan = planSheetCapture({
      columns: columns80,
      rows: rows10,
      frozen: { rows: 0, columns: 0 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
      citedColumns: { from: 2, to: 2 },
    });
    expect(plan.sliced).toBe(false);
    expect(plan.gapBefore).toEqual([]);
    expect(plan.headerRows).toEqual([]);
    expect(plan.rowGap).toBe(false);
    expect(plan.bodyRows).toEqual([2]);
    expect(plan.shownColumns[0]).toBe(0);
    expect(plan.shownColumns).toContain(2);
    expect(plan.shownColumns.length).toBeLessThanOrEqual(16);
  });

  test("case 2: far right (BE and BZ) without frozen panes slices to the quoted column with header row", () => {
    for (const [col, spillRight] of [
      [56, 60],
      [77, 80],
    ] as const) {
      const plan = planSheetCapture({
        columns: columns80,
        rows: rows10,
        frozen: { rows: 0, columns: 0 },
        headerRow: 1,
        citedRows: { from: 2, to: 2 },
        citedColumns: { from: col, to: col },
        rightSpillRight: spillRight,
      });
      expect(plan.sliced).toBe(true);
      expect(plan.gapBefore).toEqual([0]);
      expect(plan.shownColumns[0]).toBe(col);
      for (let c = col; c <= spillRight; c++) expect(plan.shownColumns).toContain(c);
      expect(plan.headerRows).toEqual([1]);
      expect(plan.rowGap).toBe(false);
      expect(plan.bodyRows).toEqual([2]);
      expect(sliceWidth(plan, columns80)).toBeLessThanOrEqual(CITED_PAGE_WIDTH);
    }
  });

  test("case 3: far right (BZ) with frozen first column and header row keeps both frozen panes", () => {
    const plan = planSheetCapture({
      columns: columns80,
      rows: rows10,
      frozen: { rows: 1, columns: 1 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
      citedColumns: { from: 77, to: 77 },
      rightSpillRight: 80,
    });
    expect(plan.sliced).toBe(true);
    expect(plan.shownColumns[0]).toBe(0);
    expect(plan.gapBefore).toEqual([1]);
    expect(plan.shownColumns[1]).toBe(77);
    expect(plan.shownColumns).toContain(80);
    expect(plan.headerRows).toEqual([1]);
    expect(plan.rowGap).toBe(false);
    expect(sliceWidth(plan, columns80)).toBeLessThanOrEqual(CITED_PAGE_WIDTH);

    // An oversized frozen column (1,400 px) is capped so BZ still has ample room.
    const wideFrozen = new Axis(0, 82, 64, new Map([[0, 1400]]));
    const capped = planSheetCapture({
      columns: wideFrozen,
      rows: rows10,
      frozen: { rows: 1, columns: 1 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
      citedColumns: { from: 77, to: 77 },
      rightSpillRight: 80,
    });
    expect(capped.columnWidths.get(0)).toBeLessThanOrEqual(340);
    expect(capped.shownColumns).toContain(77);
    expect(capped.shownColumns).toContain(80);
    expect(sliceWidth(capped, wideFrozen)).toBeLessThanOrEqual(CITED_PAGE_WIDTH);
  });

  test("case 4: quote spanning cells in two far-apart columns shows both with a gap between", () => {
    // Unfrozen A (0) and BZ (77)
    const fromA = planSheetCapture({
      columns: columns80,
      rows: rows10,
      frozen: { rows: 0, columns: 0 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
      citedColumns: { from: 0, to: 77 },
      leftSpillRight: 0,
      rightSpillRight: 80,
    });
    expect(fromA.sliced).toBe(true);
    expect(fromA.shownColumns[0]).toBe(0);
    expect(fromA.gapBefore).toEqual([1]);
    expect(fromA.shownColumns[1]).toBe(77);
    expect(fromA.shownColumns).toContain(80);
    expect(sliceWidth(fromA, columns80)).toBeLessThanOrEqual(CITED_PAGE_WIDTH);

    // Unfrozen C (2) and BZ (77): leading gap before C and middle gap before BZ
    const fromC = planSheetCapture({
      columns: columns80,
      rows: rows10,
      frozen: { rows: 0, columns: 0 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
      citedColumns: { from: 2, to: 77 },
      leftSpillRight: 2,
      rightSpillRight: 80,
    });
    expect(fromC.sliced).toBe(true);
    expect(fromC.gapBefore).toEqual([0, 1]);
    expect(fromC.shownColumns[0]).toBe(2);
    expect(fromC.shownColumns[1]).toBe(77);
    expect(sliceWidth(fromC, columns80)).toBeLessThanOrEqual(CITED_PAGE_WIDTH);
  });

  test("case 5: quote far down (row 500) as well as far right (BZ) keeps header row with a row gap", () => {
    const rows600 = new Axis(1, 600, 20, new Map());
    const plan = planSheetCapture({
      columns: columns80,
      rows: rows600,
      frozen: { rows: 0, columns: 0 },
      headerRow: 1,
      citedRows: { from: 500, to: 500 },
      citedColumns: { from: 77, to: 77 },
      rightSpillRight: 80,
    });
    expect(plan.sliced).toBe(true);
    expect(plan.headerRows).toEqual([1]);
    expect(plan.rowGap).toBe(true);
    expect(plan.bodyRows).toEqual([500]);
    expect(plan.shownColumns[0]).toBe(77);
    expect(sliceWidth(plan, columns80)).toBeLessThanOrEqual(CITED_PAGE_WIDTH);
  });

  test("case 6: sheet with a very wide single column clamps the column to wrap inside 1,000 px", () => {
    // Wide col A (1,400 px) quoted directly
    const wideA = new Axis(0, 5, 64, new Map([[0, 1400]]));
    const onA = planSheetCapture({
      columns: wideA,
      rows: rows10,
      frozen: { rows: 0, columns: 0 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
      citedColumns: { from: 0, to: 0 },
    });
    expect(onA.sliced).toBe(true);
    expect(onA.gapBefore).toEqual([]);
    expect(onA.shownColumns).toEqual([0]);
    expect(onA.columnWidths.get(0)).toBe(CITED_PAGE_WIDTH - SHEET_ROW_HEADER_WIDTH);
    expect(sliceWidth(onA, wideA)).toBe(CITED_PAGE_WIDTH);

    // Wide col BE (1,400 px) quoted directly
    const wideBE = new Axis(0, 60, 64, new Map([[56, 1400]]));
    const onBE = planSheetCapture({
      columns: wideBE,
      rows: rows10,
      frozen: { rows: 0, columns: 0 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
      citedColumns: { from: 56, to: 56 },
    });
    expect(onBE.sliced).toBe(true);
    expect(onBE.gapBefore).toEqual([0]);
    expect(onBE.shownColumns).toEqual([56]);
    expect(onBE.columnWidths.get(56)).toBe(
      CITED_PAGE_WIDTH - SHEET_ROW_HEADER_WIDTH - CAPTURE_GAP_WIDTH,
    );
    expect(sliceWidth(onBE, wideBE)).toBe(CITED_PAGE_WIDTH);

    // Wide unfrozen col A (1,400 px), quote in col B (1): skips col A with a gap
    const onB = planSheetCapture({
      columns: wideA,
      rows: rows10,
      frozen: { rows: 0, columns: 0 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
      citedColumns: { from: 1, to: 1 },
    });
    expect(onB.sliced).toBe(true);
    expect(onB.gapBefore).toEqual([0]);
    expect(onB.shownColumns[0]).toBe(1);
  });

  test("case 7: hidden columns between quoted cells are omitted with no spurious gap", () => {
    // BE (56) and BG (58) quoted with BF (57) hidden
    const hiddenMid = new Axis(0, 62, 64, new Map([[57, 0]]));
    const plan = planSheetCapture({
      columns: hiddenMid,
      rows: rows10,
      frozen: { rows: 0, columns: 0 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
      citedColumns: { from: 56, to: 58 },
    });
    expect(plan.sliced).toBe(true);
    expect(plan.gapBefore).toEqual([0]);
    expect(plan.shownColumns.slice(0, 2)).toEqual([56, 58]);
    expect(plan.shownColumns).not.toContain(57);

    // Columns 1..76 all hidden: A (0) and BZ (77) sit together inside 1,000 px without slicing
    const allHiddenBetween = new Axis(
      0,
      80,
      64,
      new Map(Array.from({ length: 76 }, (_, i) => [i + 1, 0] as const)),
    );
    const compact = planSheetCapture({
      columns: allHiddenBetween,
      rows: rows10,
      frozen: { rows: 0, columns: 0 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
      citedColumns: { from: 77, to: 77 },
    });
    expect(compact.sliced).toBe(false);
    expect(compact.shownColumns.slice(0, 2)).toEqual([0, 77]);
  });

  test("earlier Citations without columns keep their old area key and unsliced capture", () => {
    const legacyArea = pageAreaOf({ kind: "rows", sheet: "Ledger", from: 2, to: 2 });
    expect(JSON.stringify(legacyArea)).toBe('{"kind":"rows","sheet":"Ledger","from":2,"to":2}');
    const plan = planSheetCapture({
      columns: columns80,
      rows: rows10,
      frozen: { rows: 0, columns: 0 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
    });
    expect(plan.sliced).toBe(false);
    expect(plan.headerRows).toEqual([]);
  });

  test("citedAreaCells aligns thead/header/body across colSpan when sliced, and keeps body only when unsliced", () => {
    const dom = new DOMParser().parseFromString(
      `<table>
        <thead><tr><td></td><th data-quote-skip="">…</th><th data-quote-skip="">BZ</th><th data-quote-skip="">CA</th><th data-quote-skip="">CB</th></tr></thead>
        <tbody>
          <tr data-capture-header="" data-quote-skip=""><th data-row-header="1">1</th><td>…</td><td>Ballast</td><td></td><td></td></tr>
          <tr><th data-row-header="2">2</th><td>…</td><td colspan="2">Ballast: tonnage</td><td></td></tr>
        </tbody>
      </table>`,
      "text/html",
    );
    const table = dom.querySelector("table");
    const unsliced = citedAreaCells(table, 2, 2, false);
    expect(unsliced?.map((el) => el.textContent)).toEqual(["2", "…", "Ballast: tonnage"]);
    const sliced = citedAreaCells(table, 2, 2, true);
    // Slots 0 (row hdr), 1 (gap), 2..3 (BZ..CA covered by colspan=2); excludes unused slot 4 (CB).
    expect(sliced?.map((el) => el.textContent)).toEqual([
      "",
      "…",
      "BZ",
      "CA",
      "1",
      "…",
      "Ballast",
      "",
      "2",
      "…",
      "Ballast: tonnage",
    ]);
  });

  test("B1: wide frozen pane never overflows 1,000 px or crushes a quoted frozen column", () => {
    // Wide frozen col A (1,400 px) with frozen.columns=2, quoting frozen col B (1..1)
    const wideA = new Axis(0, 10, 64, new Map([[0, 1400]]));
    const onB = planSheetCapture({
      columns: wideA,
      rows: rows10,
      frozen: { rows: 0, columns: 2 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
      citedColumns: { from: 1, to: 1 },
    });
    expect(onB.sliced).toBe(true);
    expect(onB.shownColumns).toContain(1);
    expect(onB.columnWidths.get(1)).toBeUndefined();
    expect(sliceWidth(onB, wideA)).toBeLessThanOrEqual(CITED_PAGE_WIDTH);

    // 20 frozen columns with col 0 = 120 px, quoting frozen col 18 (18..18)
    const manyFrozen = new Axis(0, 30, 64, new Map([[0, 120]]));
    const on18 = planSheetCapture({
      columns: manyFrozen,
      rows: rows10,
      frozen: { rows: 0, columns: 20 },
      headerRow: 1,
      citedRows: { from: 2, to: 2 },
      citedColumns: { from: 18, to: 18 },
    });
    expect(on18.sliced).toBe(true);
    expect(on18.shownColumns).toContain(18);
    expect(on18.columnWidths.get(18)).toBeUndefined();
    expect(sliceWidth(on18, manyFrozen)).toBeLessThanOrEqual(CITED_PAGE_WIDTH);
  });

  test("B3: unrelated wide merge on another cited row does not evict a quoted column into a gap", () => {
    // Rows 2..3, quoted cols 77..79 (BZ..CB); row 2 has an unquoted merge AX2:CA2 (49..78).
    const spills = captureSpills(
      { from: 2, to: 3 },
      { from: 77, to: 79 },
      (row, col) => (row === 2 && col >= 49 && col <= 78 ? 49 : col),
      (row, col) => (row === 2 && col >= 49 && col <= 78 ? 78 : col),
    );
    const plan = planSheetCapture({
      columns: columns80,
      rows: rows10,
      frozen: { rows: 0, columns: 0 },
      headerRow: 1,
      citedRows: { from: 2, to: 3 },
      ...spills,
    });
    expect(plan.sliced).toBe(true);
    expect(plan.shownColumns).toContain(77);
    expect(plan.shownColumns).toContain(78);
    expect(plan.shownColumns).toContain(79);
    expect(sliceWidth(plan, columns80)).toBeLessThanOrEqual(CITED_PAGE_WIDTH);
  });

  test("Follow-up 3: citedAreaCells tracks rowSpan across multi-row captures", () => {
    const dom = new DOMParser().parseFromString(
      `<table>
        <thead><tr><td></td><th data-quote-skip="">A</th><th data-quote-skip="">B</th><th data-quote-skip="">C</th></tr></thead>
        <tbody>
          <tr><th data-row-header="2">2</th><td rowspan="2">Group</td><td>10</td><td></td></tr>
          <tr><th data-row-header="3">3</th><td>20</td><td></td></tr>
        </tbody>
      </table>`,
      "text/html",
    );
    const table = dom.querySelector("table");
    const kept = citedAreaCells(table, 2, 3, true);
    // Max used visual slot is 2 (col B); slot 3 (col C, empty) is trimmed on both rows 2 and 3.
    expect(kept?.map((el) => el.textContent)).toEqual([
      "",
      "A",
      "B",
      "2",
      "Group",
      "10",
      "3",
      "20",
    ]);
  });
});

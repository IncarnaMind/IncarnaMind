import { describe, expect, test } from "vitest";
import {
  fitsSheetResultBound,
  jsonResultSize,
  packWorkbookSheets,
  SHEET_RESULT_MAX_BYTES,
  SHEET_RESULT_MAX_TOKENS,
  sheetContinuationNotice,
} from "../../src/core/agents/sheetParts";

describe("workbook sheet result bound and paging (#3974)", () => {
  test("returns full sheets unchanged when the whole result fits inside the #3941 bound", () => {
    const sheets = ['Sheet "PL":\nRow 1: Item | Amount\nRow 2: Revenue | 100'];
    const framingSheets = ['Sheet "PL":\nRow 1: Item | Amount'];
    const packed = packWorkbookSheets({
      sheets,
      framingSheets,
      from: undefined,
      buildResult: (partSheets, sheetsNext) => ({
        how: "Judge.",
        sheets: partSheets,
        ...(sheetsNext !== undefined && { sheetsNext }),
      }),
    });
    expect(packed.sheets).toEqual(sheets);
    expect(packed.sheetsNext).toBeUndefined();
  });

  test("falls back to framingSheets whole when full previews pass the bound but framing rows fit", () => {
    const sheets = Array.from({ length: 10 }, (_, i) =>
      [
        `Sheet "S${i + 1}":`,
        "Row 1: Item | Amount",
        ...Array.from({ length: 80 }, (_, r) => `Row ${r + 2}: Data ${"a".repeat(60)} | ${r}`),
        "Row 82: Units | £ thousands",
      ].join("\n"),
    );
    const framingSheets = Array.from(
      { length: 10 },
      (_, i) => `Sheet "S${i + 1}":\nRow 1: Item | Amount\nRow 82: Units | £ thousands`,
    );
    const packed = packWorkbookSheets({
      sheets,
      framingSheets,
      from: undefined,
      buildResult: (partSheets, sheetsNext) => ({
        how: "Judge.",
        sheets: partSheets,
        ...(sheetsNext !== undefined && { sheetsNext }),
      }),
    });
    expect(packed.sheetsNext).toBeUndefined();
    expect(packed.sheets).toEqual(framingSheets);
    expect(fitsSheetResultBound({ how: "Judge.", sheets: packed.sheets })).toBe(true);
  });

  test("pages framing rows across multiple parts within #3941 bound without dropping any row", () => {
    const framingSheets = Array.from({ length: 20 }, (_, i) =>
      [
        `Sheet "Notes ${i + 1}":`,
        ...Array.from(
          { length: 60 },
          (_, r) => `Row ${r + 1}: Note ${i + 1}.${r + 1} ${"n".repeat(45)}`,
        ),
        `Row 61: Units | £ thousands (sheet ${i + 1})`,
      ].join("\n"),
    );
    const collected: string[] = [];
    let from: number | undefined;
    let parts = 0;

    while (parts < 50) {
      parts += 1;
      const build = (partSheets: string[], sheetsNext: number | undefined) => ({
        mindId: "mind-1",
        task: "task-1",
        how: sheetsNext !== undefined ? sheetContinuationNotice(sheetsNext) : "All parts given.",
        sentences: from === undefined ? [{ n: 1, text: "100" }] : [],
        ...(partSheets.length > 0 && { sheets: partSheets }),
        ...(sheetsNext !== undefined && { sheetsNext }),
      });
      const packed = packWorkbookSheets({
        sheets: framingSheets,
        framingSheets,
        from,
        buildResult: build,
      });
      const result = build(packed.sheets, packed.sheetsNext);
      const size = jsonResultSize(result);
      expect(size.tokens).toBeLessThanOrEqual(SHEET_RESULT_MAX_TOKENS);
      expect(size.bytes).toBeLessThanOrEqual(SHEET_RESULT_MAX_BYTES);
      collected.push(...packed.sheets);
      if (packed.sheetsNext === undefined) break;
      expect(result.how).toContain("before judging");
      expect(result.how).toContain(`sheetsFrom: ${packed.sheetsNext}`);
      from = packed.sheetsNext;
    }

    expect(parts).toBeGreaterThan(1);
    const joined = collected.join("\n");
    for (let i = 1; i <= 20; i++) {
      expect(joined).toContain(`Sheet "Notes ${i}":`);
      expect(joined).toContain(`Row 1: Note ${i}.1 `);
      expect(joined).toContain(`Row 61: Units | £ thousands (sheet ${i})`);
    }
  });
});

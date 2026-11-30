import { describe, expect, test } from "vitest";
import {
  addCoveredRange,
  buildSheetFramingPlan,
  firstUncoveredOffset,
  fitsSheetResultBound,
  jsonResultSize,
  orderFramingSheets,
  packWorkbookSheets,
  SHEET_RESULT_MAX_BYTES,
  SHEET_RESULT_MAX_TOKENS,
  sheetContinuationNotice,
  sheetNameOfCellRef,
  sheetNameOfHeader,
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

  test("enforces the 8,000-token bound on CJK framing rows even when UTF-8 bytes are under 32,000", () => {
    // 1 CJK char = 1 estimated token = 3 UTF-8 bytes, so 10,000 CJK chars is 30,000 bytes (< 32,000)
    // but 10,000 tokens (> 8,000): must page by token budget as well as byte budget.
    const framingSheets = Array.from({ length: 10 }, (_, i) =>
      [
        `Sheet "附注${i + 1}":`,
        ...Array.from(
          { length: 25 },
          (_, r) =>
            `Row ${r + 1}: 财务报表附注说明第${i + 1}表第${r + 1}行${"金额单位万元".repeat(6)}`,
        ),
      ].join("\n"),
    );
    const collected: string[] = [];
    let from: number | undefined;
    let parts = 0;

    while (parts < 20) {
      parts += 1;
      const build = (partSheets: string[], sheetsNext: number | undefined) => ({
        mindId: "mind-zh",
        task: "task-zh",
        how: sheetsNext !== undefined ? sheetContinuationNotice(sheetsNext) : "All parts given.",
        sentences: [],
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
      from = packed.sheetsNext;
    }

    expect(parts).toBeGreaterThan(1);
    const joined = collected.join("\n");
    for (let i = 1; i <= 10; i++) {
      expect(joined).toContain(`Sheet "附注${i}":`);
      expect(joined).toContain(`Row 25: 财务报表附注说明第${i}表第25行`);
    }
  });

  test("orders judged cells' own sheets first before cross-sheet framing sheets (#3974)", () => {
    const sheets = [
      'Sheet "Notes":\nRow 1: Global note',
      'Sheet "Cover":\nRow 1: Cover note',
      'Sheet "PL":\nRow 1: Units | £ thousands',
    ];
    expect(orderFramingSheets(sheets, ["PL"])).toEqual([
      'Sheet "PL":\nRow 1: Units | £ thousands',
      'Sheet "Notes":\nRow 1: Global note',
      'Sheet "Cover":\nRow 1: Cover note',
    ]);
  });

  test("two-class framing plan: Class 1 whole, cross-sheet Class 2 capped with reachable sheetsFrom, covered intervals handle skips and out-of-order fetches (#3974)", () => {
    const notesClass2 = Array.from(
      { length: 2_000 },
      (_, i) => `Row ${i + 2}: Note ${i + 1} | ${"n".repeat(80)}`,
    );
    const plan = buildSheetFramingPlan(
      [
        {
          headerLine: 'Sheet "Notes":',
          class1Lines: ["Row 1: Note | Detail", "Row 2002: Units | £ thousands"],
          class2Lines: notesClass2,
        },
        {
          headerLine: 'Sheet "P&L (2025)" (A1:B2):',
          class1Lines: ["Row 1: Item | FY25"],
          class2Lines: ["Row 3: Own PL commentary"],
        },
      ],
      ["P&L (2025)"],
    );

    expect(plan.class1End).toBe(3);
    expect(plan.entries.slice(0, plan.class1End).map((e) => e.line)).toEqual([
      "Row 1: Item | FY25",
      "Row 1: Note | Detail",
      "Row 2002: Units | £ thousands",
    ]);
    expect(plan.omittedCrossSheet).toHaveLength(1);
    const omitted = plan.omittedCrossSheet[0];
    expect(omitted?.sheet).toBe("Notes");
    expect(omitted?.from).toBe(plan.autoEnd);
    expect(omitted?.rows).toMatch(/^\d+–2001$/);

    const pastCap = packWorkbookSheets({
      sheets: [],
      framingSheets: [],
      plan,
      from: omitted?.from,
      buildResult: (partSheets, sheetsNext) => ({
        sheets: partSheets,
        ...(sheetsNext !== undefined && { sheetsNext }),
      }),
    });
    expect(pastCap.sheets.length).toBeGreaterThan(0);
    expect(fitsSheetResultBound({ sheets: pastCap.sheets, sheetsNext: pastCap.sheetsNext })).toBe(
      true,
    );

    const covered: [number, number][] = [[0, 60]];
    addCoveredRange(covered, 120, 180);
    expect(firstUncoveredOffset(covered, [[0, 180]])).toBe(60);
    addCoveredRange(covered, 60, 120);
    expect(covered).toEqual([[0, 180]]);
    expect(firstUncoveredOffset(covered, [[0, 180]])).toBeNull();

    expect(sheetNameOfCellRef("'P&L (2025)'!B2")).toBe("P&L (2025)");
    expect(sheetNameOfCellRef("'O''Brien'!A1")).toBe("O'Brien");
    expect(sheetNameOfHeader('Sheet "P&L (2025)" (A1:B2):')).toBe("P&L (2025)");
  });

  test("canonical UTF-8 96 KB cap stops on first overflow across 2 otherSheets (including CJK) and omittedCrossSheet[0].from reaches Sheet 1 omitted rows (#3974)", () => {
    // 1,000 CJK lines of ~50 chars (~150 UTF-8 bytes each = ~150 KB > 96 KB, even though UTF-16 length is ~50K < 96K!).
    const cjkSheet1 = Array.from(
      { length: 1_000 },
      (_, i) => `Row ${i + 2}: 附注说明第${i + 1}条 ${"中".repeat(40)}`,
    );
    const shortSheet2 = ["Row 2: Short trailing note on sheet 2"];
    const plan = buildSheetFramingPlan(
      [
        { headerLine: 'Sheet "PL":', class1Lines: ["Row 1: Item | FY25"], class2Lines: [] },
        {
          headerLine: 'Sheet "Notes 1":',
          class1Lines: ["Row 1: Note | Detail"],
          class2Lines: cjkSheet1,
        },
        {
          headerLine: 'Sheet "Notes 2":',
          class1Lines: ["Row 1: Note | Detail"],
          class2Lines: shortSheet2,
        },
      ],
      ["PL"],
    );

    // UTF-8 byte cap trips inside Notes 1 (~680 lines), so BOTH Notes 1 (tail) and Notes 2 are omitted!
    expect(plan.omittedCrossSheet).toHaveLength(2);
    const firstOmitted = plan.omittedCrossSheet[0];
    const secondOmitted = plan.omittedCrossSheet[1];
    expect(firstOmitted?.sheet).toBe("Notes 1");
    expect(secondOmitted?.sheet).toBe("Notes 2");
    expect(firstOmitted?.from).toBe(plan.autoEnd);
    expect((secondOmitted?.from ?? 0) > (firstOmitted?.from ?? 0)).toBe(true);

    // Calling packWorkbookSheets with omittedCrossSheet[0].from serves Notes 1's omitted rows!
    const served1 = packWorkbookSheets({
      sheets: [],
      framingSheets: [],
      plan,
      from: firstOmitted?.from,
      buildResult: (partSheets, sheetsNext) => ({
        sheets: partSheets,
        ...(sheetsNext !== undefined && { sheetsNext }),
      }),
    });
    expect(served1.sheets.join("\n")).toContain('Sheet "Notes 1"');
    expect(served1.sheets.join("\n")).not.toContain('Sheet "Notes 2"');

    // Calling packWorkbookSheets with omittedCrossSheet[1].from serves Notes 2's omitted row!
    const served2 = packWorkbookSheets({
      sheets: [],
      framingSheets: [],
      plan,
      from: secondOmitted?.from,
      buildResult: (partSheets, sheetsNext) => ({
        sheets: partSheets,
        ...(sheetsNext !== undefined && { sheetsNext }),
      }),
    });
    expect(served2.sheets.join("\n")).toContain("Short trailing note on sheet 2");
  });

  test("exact part boundary falling on a sheet's last commentary row delivers clean sheetsNext without dropping or duplicating (#3974)", () => {
    // 2 sheets: Sheet 1 has 10 commentary rows, Sheet 2 has 5 commentary rows. Pick a tight
    // maxBytes so Part 1 lands on the exact last commentary row of Sheet 1.
    const sheet1Lines = Array.from({ length: 10 }, (_, i) => `Row ${i + 2}: S1 note ${i + 1}`);
    const sheet2Lines = Array.from({ length: 5 }, (_, i) => `Row ${i + 2}: S2 note ${i + 1}`);
    const plan = buildSheetFramingPlan(
      [
        { headerLine: 'Sheet "S1":', class1Lines: ["Row 1: H1"], class2Lines: sheet1Lines },
        { headerLine: 'Sheet "S2":', class1Lines: ["Row 1: H2"], class2Lines: sheet2Lines },
      ],
      ["S1"],
    );
    // Measure exact bytes of Part 1 holding entries 0..11 (2 Class 1 + all 10 S1 Class 2 rows).
    const s1End = 2 + sheet1Lines.length;
    const exactBoundarySample = {
      sheets: [
        ['Sheet "S1":', "Row 1: H1"].join("\n"),
        ['Sheet "S2":', "Row 1: H2"].join("\n"),
        ['Sheet "S1":', ...sheet1Lines].join("\n"),
      ],
      sheetsNext: s1End,
    };
    const exactBytes = jsonResultSize(exactBoundarySample).bytes;
    const part1 = packWorkbookSheets({
      sheets: ["x".repeat(exactBytes + 50)],
      framingSheets: [],
      plan,
      from: undefined,
      maxBytes: exactBytes,
      buildResult: (sh, nxt) => ({ sheets: sh, ...(nxt !== undefined && { sheetsNext: nxt }) }),
    });
    expect(part1.deliveredEnd).toBe(s1End);
    expect(part1.sheetsNext).toBe(s1End);
    expect(part1.sheets.join("\n")).toContain("Row 11: S1 note 10");
    expect(part1.sheets.join("\n")).not.toContain("Row 2: S2 note 1");

    const part2 = packWorkbookSheets({
      sheets: [],
      framingSheets: [],
      plan,
      from: part1.sheetsNext,
      maxBytes: exactBytes,
      buildResult: (sh, nxt) => ({ sheets: sh, ...(nxt !== undefined && { sheetsNext: nxt }) }),
    });
    expect(part2.sheetsNext).toBeUndefined();
    expect(part2.deliveredEnd).toBe(plan.autoEnd);
    expect(part2.sheets.join("\n")).toContain("Row 2: S2 note 1");
    expect(part2.sheets.join("\n")).toContain("Row 6: S2 note 5");
  });
});

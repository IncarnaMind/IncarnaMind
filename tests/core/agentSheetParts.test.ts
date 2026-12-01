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
  sheetsAsGiven,
} from "../../src/core/agents/sheetParts";
import {
  MAX_ROW_UTF8_BYTES,
  ROW_TRUNCATED_MARK,
  resolveWorkbookBasis,
  resolveWorkbookSheets,
  utf8ByteLength,
  type WorkbookTableInput,
  workbookItemKey,
} from "../../src/shared/workbookTable";

describe("workbook sheet result bound and paging (#3974)", () => {
  // protects=#3986: an agent is given each row of `sheets` by the name report_check's rows takes back, with the rows without figures named above them and the form with the first as "all"; fails_when=a row reads "Row 2" for the agent to turn into a name, or the line is missing, or carries an answer to copy
  test("returns full sheets, each row by its name, when the whole result fits inside the #3941 bound", () => {
    const sheets = ['Sheet "PL":\nRow 1: Item | Amount\nRow 2: Revenue | 100\nRow 3: Units | £k'];
    const framingSheets = ['Sheet "PL":\nRow 1: Item | Amount\nRow 3: Units | £k'];
    const packed = packWorkbookSheets({
      sheets,
      framingSheets,
      withoutFigures: { listed: ["PL!3"], forAll: "PL!3" },
      from: undefined,
      buildResult: (partSheets, sheetsNext) => ({
        how: "Judge.",
        sheets: partSheets,
        ...(sheetsNext !== undefined && { sheetsNext }),
      }),
    });
    expect(packed.sheets).toEqual([
      'Rows without figures: PL!3. In report_check rows, give the figures each applies to: {"PL!3": "all", "Sheet!9": ["Sheet!4", "Sheet!5"]}. "all": its sheet\'s figures. Left out: every figure.',
      'Sheet "PL":\nPL!1: Item | Amount\nPL!2: Revenue | 100\nPL!3: Units | £k',
    ]);
    expect(packed.sheetsNext).toBeUndefined();
    expect(sheetsAsGiven(sheets, false, { listed: ["PL!3"] })).toEqual([packed.sheets[1]]);
    expect(sheetsAsGiven(sheets, true, { listed: [] })).toEqual([packed.sheets[1]]);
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
    expect(packed.sheets).toEqual(sheetsAsGiven(framingSheets, true));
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
      expect(joined).toContain(`Notes ${i}!1: Note ${i}.1 `);
      expect(joined).toContain(`Notes ${i}!61: Units | £ thousands (sheet ${i})`);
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
      expect(joined).toContain(`附注${i}!25: 财务报表附注说明第${i}表第25行`);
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
      sheets: sheetsAsGiven(
        [
          ['Sheet "S1":', "Row 1: H1"].join("\n"),
          ['Sheet "S2":', "Row 1: H2"].join("\n"),
          ['Sheet "S1":', ...sheet1Lines].join("\n"),
        ],
        true,
      ),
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
    expect(part1.sheets.join("\n")).toContain("S1!11: S1 note 10");
    expect(part1.sheets.join("\n")).not.toContain("S2!2: S2 note 1");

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
    expect(part2.sheets.join("\n")).toContain("S2!2: S2 note 1");
    expect(part2.sheets.join("\n")).toContain("S2!6: S2 note 5");
  });

  // protects=Item 5 row-for-row parity: plan.autoEnd required range matches resolveWorkbookBasis framing rows row-for-row across table caption, 4,000-byte UTF-8 row budget, and unit word-list ordering (#3974); fails_when=a row appears in basis but not plan.autoEnd or vice versa, or unit word-list ordering / 4,000-byte truncation / table caption diverges
  test("row-for-row parity between plan.autoEnd and resolveWorkbookBasis covering caption, 4,000-byte row budget, and unit word-list ordering (#3974)", () => {
    const hugeNoteCell = `Long qualifier ${"q".repeat(4_500)}`;
    const makeCell = (
      blockId: string,
      text: string,
      opts?: { isTyped?: boolean; cellRef?: string },
    ) => ({
      blockId,
      text,
      isFormula: false,
      isTyped: opts?.isTyped ?? false,
      ...(opts?.cellRef && { cellRef: opts.cellRef }),
      sentences: text ? [{ blockId, occurrence: 0, text }] : [],
    });

    const plTable: WorkbookTableInput = {
      caption: "Consolidated P&L — FY24",
      headings: ["Item", "FY24", "Comment"],
      sheetPage: 1,
      rows: [
        {
          excelRow: 1,
          sheetPage: 1,
          isHeader: false,
          cells: [
            makeCell("pl-r1-c0", "Management summary"),
            makeCell("pl-r1-c1", ""),
            makeCell("pl-r1-c2", ""),
          ],
        },
        {
          excelRow: 2,
          sheetPage: 1,
          isHeader: true,
          cells: [
            makeCell("pl-r2-c0", "Item"),
            makeCell("pl-r2-c1", "FY24"),
            makeCell("pl-r2-c2", "Comment"),
          ],
        },
        {
          excelRow: 3,
          sheetPage: 1,
          isHeader: false,
          cells: [
            makeCell("pl-r3-c0", "Revenue", { cellRef: "PL!A3" }),
            makeCell("pl-r3-c1", "45000", { isTyped: true, cellRef: "PL!B3" }),
            makeCell("pl-r3-c2", hugeNoteCell, { cellRef: "PL!C3" }),
          ],
        },
        {
          excelRow: 4,
          sheetPage: 1,
          isHeader: false,
          cells: [
            makeCell("pl-r4-c0", "Basis note: unaudited"),
            makeCell("pl-r4-c1", ""),
            makeCell("pl-r4-c2", ""),
          ],
        },
        {
          excelRow: 5,
          sheetPage: 1,
          isHeader: false,
          cells: [
            makeCell("pl-r5-c0", "Units: £ thousands"),
            makeCell("pl-r5-c1", ""),
            makeCell("pl-r5-c2", ""),
          ],
        },
      ],
    };

    // Notes sheet: 1,300 commentary rows (~130 KB > 96 KB cap) with a late unit-labelled row at Row 1301
    // that unit word-list ordering promotes ahead of non-unit commentary inside Class 2 so it lands
    // inside the 96 KB canonical prefix, while trailing non-unit commentary falls past the cap.
    const notesRows: WorkbookTableInput["rows"][number][] = [
      {
        excelRow: 1,
        sheetPage: 2,
        isHeader: true,
        cells: [makeCell("n-r1-c0", "Notes to Accounts")],
      },
    ];
    for (let r = 2; r <= 1_300; r++) {
      notesRows.push({
        excelRow: r,
        sheetPage: 2,
        isHeader: false,
        cells: [makeCell(`n-r${r}-c0`, `Note ${r - 1}: Disclosure ${r - 1} ${"n".repeat(75)}`)],
      });
    }
    notesRows.push({
      excelRow: 1_301,
      sheetPage: 2,
      isHeader: false,
      cells: [makeCell("n-r1301-c0", "All figures are stated in £ thousands")],
    });
    const notesTable: WorkbookTableInput = {
      caption: "Notes",
      headings: ["Notes to Accounts"],
      sheetPage: 2,
      rows: notesRows,
    };

    const tables = [plTable, notesTable];
    const storedSheets: Record<string, string> = {
      "1": [
        'Sheet "PL":',
        "Row 1: Management summary",
        "Row 2: Item | FY24 | Comment",
        "Row 3: Revenue | 45000 | Long qualifier",
        "… (2 more rows omitted)",
      ].join("\n"),
      "2": ['Sheet "Notes":', "Row 1: Notes to Accounts", "… (1300 more rows omitted)"].join("\n"),
    };
    const importedPages = new Set(["1", "2"]);

    // 1. Build basis via resolveWorkbookBasis and inspect PL!B3.
    const basis = resolveWorkbookBasis(tables, storedSheets, new Set(), importedPages);
    const revItem = basis.items.get(workbookItemKey("pl-r3-c1", 0, "45000"));
    expect(revItem).toBeDefined();
    if (!revItem) throw new Error("Missing PL!B3 basis item.");

    // Table caption and 4,000-byte UTF-8 row budget hold on rowText and context.
    expect(revItem.rowText).toContain("Consolidated P&L — FY24");
    expect(revItem.rowText).toContain(ROW_TRUNCATED_MARK);
    expect(utf8ByteLength(revItem.rowText)).toBeLessThanOrEqual(MAX_ROW_UTF8_BYTES);
    expect(revItem.context).toContain("Consolidated P&L — FY24");
    expect(revItem.context).toContain(ROW_TRUNCATED_MARK);

    // Extract every (sheetHeader, rowLine) framing row from revItem.context.
    const basisRows: string[] = [];
    let currentHeader = "";
    for (const line of revItem.context.split("\n")) {
      if (line.startsWith('Sheet "')) {
        currentHeader = line;
      } else if (currentHeader !== "" && /^Row \d+: /.test(line)) {
        basisRows.push(`${currentHeader}\u0000${line}`);
      }
    }

    // 2. Build plan.autoEnd from the exact same workbook via resolveWorkbookSheets + buildSheetFramingPlan.
    const resolved = resolveWorkbookSheets(tables, storedSheets, importedPages);
    if (!resolved) throw new Error("Missing resolved sheets.");
    const sheetFraming = Object.entries(resolved)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([, each]) => ({
        headerLine: each.headerLine,
        class1Lines: each.class1Lines,
        class2Lines: each.class2Lines,
      }));
    const plan = buildSheetFramingPlan(sheetFraming, ["PL"]);
    expect(plan.omittedCrossSheet.length).toBeGreaterThan(0);

    const planAutoRows = plan.entries
      .slice(0, plan.autoEnd)
      .map((entry) => `${entry.header}\u0000${entry.line}`);

    // Row-for-row exact equality (same exact rows in basis and plan.autoEnd!).
    expect([...planAutoRows].sort()).toEqual([...basisRows].sort());
    expect(planAutoRows).toHaveLength(basisRows.length);

    // Unit word-list ordering promoted Row 1301 ahead of non-unit Notes commentary in BOTH!
    const unitKey = 'Sheet "Notes":\u0000Row 1301: All figures are stated in £ thousands';
    const note1Key = `Sheet "Notes":\u0000Row 2: Note 1: Disclosure 1 ${"n".repeat(75)}`;
    expect(planAutoRows.indexOf(unitKey)).toBeGreaterThan(-1);
    expect(planAutoRows.indexOf(unitKey)).toBeLessThan(planAutoRows.indexOf(note1Key));
    expect(basisRows.indexOf(unitKey)).toBeGreaterThan(-1);
    expect(basisRows.indexOf(unitKey)).toBeLessThan(basisRows.indexOf(note1Key));

    // Omitted rows past plan.autoEnd appear in NEITHER basis nor plan.autoEnd!
    for (const omittedEntry of plan.entries.slice(plan.autoEnd)) {
      const key = `${omittedEntry.header}\u0000${omittedEntry.line}`;
      expect(basisRows).not.toContain(key);
      expect(planAutoRows).not.toContain(key);
    }
  });

  // protects=a figure's mark rests on the row it was given: a change to a peer the agent read in rowText reads as a change, even when the raw row passes the row budget before that peer (#3974); fails_when=rowText's unit changes while basisHash stays the same
  test("changes a cell's basis when its row as given changes, past a long heading", () => {
    const tableWithUnit = (unit: string): WorkbookTableInput => {
      const cell = (blockId: string, text: string, cellRef: string, isTyped = false) => ({
        blockId,
        text,
        isFormula: false,
        isTyped,
        cellRef,
        sentences: [{ blockId, occurrence: 0, text }],
      });
      return {
        caption: "PL",
        headings: ["Item", "FY24", `Descriptor\n${" ".repeat(4_100)}detail`, "Unit"],
        sheetPage: 1,
        rows: [
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              cell("a2", "Revenue", "PL!A2"),
              cell("b2", "45000", "PL!B2", true),
              cell("c2", "Group revenue", "PL!C2"),
              cell("d2", unit, "PL!D2"),
            ],
          },
        ],
      };
    };
    const figure = (unit: string) => {
      const item = resolveWorkbookBasis([tableWithUnit(unit)], undefined, new Set()).items.get(
        workbookItemKey("b2", 0, "45000"),
      );
      if (!item) throw new Error("Missing PL!B2 basis item.");
      return item;
    };
    const pounds = figure("£k");
    const dollars = figure("$k");
    expect(pounds.rowText).toContain("£k");
    expect(dollars.rowText).toContain("$k");
    expect(dollars.basisHash).not.toBe(pounds.basisHash);
  });
});

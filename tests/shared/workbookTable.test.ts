import { describe, expect, test } from "vitest";
import { targetHash } from "../../src/shared/proposals";
import {
  formatWorkbookColumnHeading,
  hashWorkbookTables,
  isOnlyWorkedOutRow,
  isWorkbookClaimCell,
  isWorkbookPeriodOrScaleCell,
  isWorkbookSectionRow,
  isWorkbookTextFigure,
  isWorkbookUnitLabelledRow,
  parseWorkbookSkipKey,
  resolveWorkbookBasis,
  unmarkedRowAboveChanged,
  type WorkbookRowCell,
  type WorkbookTableInput,
  workbookCellClaim,
  workbookCellRowNumber,
  workbookCellSpans,
  workbookFingerprint,
  workbookItemKey,
  workbookRowLabel,
  workbookSkipKey,
} from "../../src/shared/workbookTable";

const textCell = (text: string): WorkbookRowCell => ({ text, isFormula: false, isTyped: false });
const typedCell = (text: string): WorkbookRowCell => ({ text, isFormula: false, isTyped: true });
const formulaCell = (text: string): WorkbookRowCell => ({ text, isFormula: true, isTyped: false });

describe("workbookTable shared rules (#3920)", () => {
  test("workbookFingerprint uses targetHash (cyrb53 base36) and parseWorkbookSkipKey round-trips", () => {
    const inputs = [
      ["", ""],
      ["claim", "context"],
      ["Actual!B2: Revenue — 2025: 110", "单位：万元 · £k · ✓ ✗ — ×"],
      ["a".repeat(200), "b".repeat(400)],
    ] as const;
    for (const [claim, context] of inputs) {
      const hash = workbookFingerprint(claim, context);
      expect(hash).toBe(targetHash(`${claim}\n\n${context}`));
      const key = workbookSkipKey("blk-cell-1", 0, hash);
      expect(parseWorkbookSkipKey(key)).toEqual({
        blockId: "blk-cell-1",
        sentenceIndex: 0,
        basisHash: hash,
      });
    }
    expect(parseWorkbookSkipKey("not-a-cell-key")).toBeNull();
    expect(parseWorkbookSkipKey("cell:blk:0:TOO_LONG_INVALID_BASE36_HASH")).toBeNull();
  });

  test("detects section rows and formula-only rows identically across core and renderer", () => {
    expect(isWorkbookSectionRow(["Operating expenses:", "", ""])).toBe(true);
    expect(isWorkbookSectionRow(["收入：", ""])).toBe(true);
    expect(isWorkbookSectionRow(["Operating expenses:", "100"])).toBe(false);
    expect(isWorkbookSectionRow(["", "Sub-heading:"])).toBe(false);

    expect(isOnlyWorkedOutRow([textCell("Total"), formulaCell("500"), formulaCell("600")])).toBe(
      true,
    );
    expect(isOnlyWorkedOutRow([textCell("Revenue"), typedCell("100"), formulaCell("110")])).toBe(
      false,
    );
    expect(isOnlyWorkedOutRow([textCell("Finding"), textCell("Audit report p.4")])).toBe(false);
  });

  test("emits symbol cells (✓ ✗ — ×) with label/heading, keeps text claims on formula-only rows, and skips formula cells on formula-only rows", () => {
    const findings = [textCell("Supplier holds ISO 27001 certification"), textCell("Audit p.4")];
    expect(isWorkbookClaimCell(findings, 0, undefined, "Finding")).toBe(true);
    expect(isWorkbookClaimCell(findings, 1, undefined, "Source")).toBe(true);

    const mixed = [textCell("Revenue"), typedCell("100"), formulaCell("110")];
    expect(isWorkbookClaimCell(mixed, 0, undefined, "Item")).toBe(true);
    expect(isWorkbookClaimCell(mixed, 1, undefined, "Base")).toBe(true);
    expect(isWorkbookClaimCell(mixed, 2, undefined, "Adjusted")).toBe(true);

    // Blocker 2: ✓ / ✗ / — / × cells emit when formatted claim holds words (row label or col heading).
    const checklist = [textCell("ISO 27001"), textCell("✓"), textCell("✗")];
    expect(isWorkbookClaimCell(checklist, 1, "✓", "Held")).toBe(true);
    expect(isWorkbookClaimCell(checklist, 2, "✗", "Verified")).toBe(true);
    expect(workbookCellSpans("✓")).toEqual([{ from: 0, to: 1 }]);
    expect(workbookCellSpans("  —  ")).toEqual([{ from: 2, to: 3 }]);
    expect(isWorkbookClaimCell([textCell("—")], 0, "—", "")).toBe(false);

    // Should-fix 1: formula-only row skips only its formula cells, keeping text claims.
    const totalWithNote = [
      textCell("Total"),
      formulaCell("500"),
      textCell("Approved by the board"),
    ];
    expect(isWorkbookClaimCell(totalWithNote, 0, undefined, "Item")).toBe(true);
    expect(isWorkbookClaimCell(totalWithNote, 1, undefined, "Amount")).toBe(false);
    expect(isWorkbookClaimCell(totalWithNote, 2, undefined, "Sign-off")).toBe(true);

    const section = [textCell("Expenses:"), textCell("")];
    expect(isWorkbookClaimCell(section, 0, undefined, "Item")).toBe(false);
  });

  test("reads row label from the first non-empty text cell to the left", () => {
    const indented = [textCell(""), textCell("Cost of sales"), typedCell("110")];
    expect(workbookRowLabel(indented, 0)).toBe("");
    expect(workbookRowLabel(indented, 1)).toBe("");
    expect(workbookRowLabel(indented, 2)).toBe("Cost of sales");

    const numbered = [typedCell("1"), textCell("Lease agreement"), typedCell("14000")];
    expect(workbookRowLabel(numbered, 1)).toBe("");
    expect(workbookRowLabel(numbered, 2)).toBe("Lease agreement");

    const terms = [textCell("Liability cap"), textCell("Clause 12.1"), textCell("GBP 500,000")];
    expect(workbookRowLabel(terms, 0)).toBe("");
    expect(workbookRowLabel(terms, 1)).toBe("Liability cap");
    expect(workbookRowLabel(terms, 2)).toBe("Liability cap");
  });

  test("detects period/scale qualifier cells while keeping ordinary numeric value columns independent", () => {
    expect(isWorkbookPeriodOrScaleCell("2024", "")).toBe(true);
    expect(isWorkbookPeriodOrScaleCell("2025", "Amount")).toBe(true);
    expect(isWorkbookPeriodOrScaleCell("2024-03-31", "")).toBe(true);
    expect(isWorkbookPeriodOrScaleCell("Q1 2025", "")).toBe(true);
    expect(isWorkbookPeriodOrScaleCell("1000", "Scale")).toBe(true);
    expect(isWorkbookPeriodOrScaleCell("1", "Year")).toBe(true);
    expect(isWorkbookPeriodOrScaleCell("100", "Q1")).toBe(false);
    expect(isWorkbookPeriodOrScaleCell("150", "2025")).toBe(false);
    expect(isWorkbookPeriodOrScaleCell("200", "FY")).toBe(false);
    expect(isWorkbookPeriodOrScaleCell("200", "Amount")).toBe(false);
    // P2-1: numbered projection value columns stay independent; bare years/qualifiers remain qualifiers.
    expect(isWorkbookPeriodOrScaleCell("100", "Year 1")).toBe(false);
    expect(isWorkbookPeriodOrScaleCell("150", "Year 2")).toBe(false);
    expect(isWorkbookPeriodOrScaleCell("100", "Quarter 1")).toBe(false);
    expect(isWorkbookPeriodOrScaleCell("100", "Month 1")).toBe(false);
    expect(isWorkbookPeriodOrScaleCell("100", "Period 1")).toBe(false);
    expect(isWorkbookPeriodOrScaleCell("1200", "Units")).toBe(false);
    expect(isWorkbookPeriodOrScaleCell("2024", "Year 1")).toBe(true);
  });

  test("formats claims, headings, text-figures, cell row numbers, and basis-hash skip keys", () => {
    expect(formatWorkbookColumnHeading("FY 2026\n(£m)")).toBe("FY 2026 · (£m)");
    expect(workbookCellClaim("14000", "Rent", "2026")).toBe("Rent — 2026: 14000");
    expect(workbookCellClaim("Rent", "", "Item")).toBe("Item: Rent");
    expect(workbookCellClaim("14000", "", "")).toBe("14000");

    expect(isWorkbookTextFigure("GBP 500,000")).toBe(true);
    expect(isWorkbookTextFigure("18%")).toBe(true);
    expect(isWorkbookTextFigure("2025")).toBe(false);
    expect(isWorkbookTextFigure("£k")).toBe(false);
    expect(isWorkbookTextFigure("Forecast")).toBe(false);

    expect(workbookCellRowNumber("Actual!B2")).toBe(2);
    expect(workbookCellRowNumber("P&L! (FY26)!AA42")).toBe(42);
    expect(workbookCellRowNumber("NoBang")).toBeNull();

    const hash = workbookFingerprint("claim", "context");
    const key = workbookSkipKey("blk-budget-b2", 0, hash);
    expect(parseWorkbookSkipKey(key)).toEqual({
      blockId: "blk-budget-b2",
      sentenceIndex: 0,
      basisHash: hash,
    });
    expect(parseWorkbookSkipKey("not-a-cell-key")).toBeNull();
  });

  test("greatest-fixed-point basis resolves all-skipped two-cell unit rows and withdraws skips on label or unit edits", () => {
    const makeTables = (unit: string, prepLabel: string): WorkbookTableInput[] => [
      {
        caption: "Plan",
        headings: ["Item", "Value"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: true,
            cells: [
              { blockId: "h1", text: "Item", isFormula: false, isTyped: false, sentences: [] },
              { blockId: "h2", text: "Value", isFormula: false, isTyped: false, sentences: [] },
            ],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              {
                blockId: "a2",
                cellRef: "Plan!A2",
                text: "Units",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "a2", occurrence: 0, text: "Units" }],
              },
              {
                blockId: "b2",
                cellRef: "Plan!B2",
                text: unit,
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "b2", occurrence: 0, text: unit }],
              },
            ],
          },
          {
            excelRow: 3,
            sheetPage: 1,
            isHeader: false,
            cells: [
              {
                blockId: "a3",
                cellRef: "Plan!A3",
                text: prepLabel,
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "a3", occurrence: 0, text: prepLabel }],
              },
              {
                blockId: "b3",
                cellRef: "Plan!B3",
                text: "Finance team",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "b3", occurrence: 0, text: "Finance team" }],
              },
            ],
          },
          {
            excelRow: 4,
            sheetPage: 1,
            isHeader: false,
            cells: [
              {
                blockId: "a4",
                cellRef: "Plan!A4",
                text: "Revenue",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "a4", occurrence: 0, text: "Revenue" }],
              },
              {
                blockId: "b4",
                cellRef: "Plan!B4",
                text: "100",
                isFormula: false,
                isTyped: true,
                sentences: [{ blockId: "b4", occurrence: 0, text: "100" }],
              },
            ],
          },
        ],
      },
    ];
    const sheets = {
      "1": 'Sheet "Plan":\nRow 1: Item | Value\nRow 2: Units | £ thousands\nRow 3: Prepared by | Finance team\nRow 4: Revenue | 100',
    };
    const initialTables = makeTables("£ thousands", "Prepared by");
    const firstPass = resolveWorkbookBasis(initialTables, sheets, new Set());
    const a2Hash = firstPass.items.get(workbookItemKey("a2", 0, "Units"))?.basisHash ?? "";
    const b2Hash = firstPass.items.get(workbookItemKey("b2", 0, "£ thousands"))?.basisHash ?? "";
    const withUnitRowSkipped = resolveWorkbookBasis(
      initialTables,
      sheets,
      new Set([workbookSkipKey("a2", 0, a2Hash), workbookSkipKey("b2", 0, b2Hash)]),
    );
    expect(withUnitRowSkipped.isSkipped("a2", 0, "Units")).toBe(true);
    expect(withUnitRowSkipped.isSkipped("b2", 0, "£ thousands")).toBe(true);

    const b3Key =
      withUnitRowSkipped.items.get(workbookItemKey("b3", 0, "Finance team"))?.skipKey ?? "";
    const revBefore =
      withUnitRowSkipped.items.get(workbookItemKey("b4", 0, "100"))?.basisHash ?? "";
    const allSkips = new Set([
      workbookSkipKey("a2", 0, a2Hash),
      workbookSkipKey("b2", 0, b2Hash),
      b3Key,
    ]);
    const steady = resolveWorkbookBasis(initialTables, sheets, allSkips);
    expect(steady.isSkipped("b3", 0, "Finance team")).toBe(true);
    expect(steady.items.get(workbookItemKey("b4", 0, "100"))?.basisHash).toBe(revBefore);

    // Blocker 3: editing "Prepared by" -> "Approved by" withdraws B3 ("Finance team") skip immediately
    // and (under file-alone own-sheet framing above & below) invalidates framing peers on the same sheet.
    const afterLabelEdit = resolveWorkbookBasis(
      makeTables("£ thousands", "Approved by"),
      sheets,
      allSkips,
    );
    expect(afterLabelEdit.isSkipped("b3", 0, "Finance team")).toBe(false);
    expect(afterLabelEdit.isSkipped("a2", 0, "Units")).toBe(false);

    // Blocker 4: editing "£ thousands" -> "£ millions" withdraws Row 2 skips AND invalidates B4!
    const afterUnitEdit = resolveWorkbookBasis(
      makeTables("£ millions", "Prepared by"),
      sheets,
      allSkips,
    );
    expect(afterUnitEdit.isSkipped("a2", 0, "Units")).toBe(false);
    expect(afterUnitEdit.isSkipped("b2", 0, "£ millions")).toBe(false);
    expect(afterUnitEdit.items.get(workbookItemKey("b4", 0, "100"))?.basisHash).not.toBe(revBefore);
  });

  test("multi-sentence cell keeps distinct item keys and skip keys per sentence", () => {
    const tables: WorkbookTableInput[] = [
      {
        caption: "Terms",
        headings: ["Topic", "Summary"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: true,
            cells: [
              { blockId: "h1", text: "Topic", isFormula: false, isTyped: false, sentences: [] },
              { blockId: "h2", text: "Summary", isFormula: false, isTyped: false, sentences: [] },
            ],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              {
                blockId: "a2",
                cellRef: "Terms!A2",
                text: "Payment terms",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "a2", occurrence: 0, text: "Payment terms" }],
              },
              {
                blockId: "b2",
                cellRef: "Terms!B2",
                text: "Clause 12 applies. Payment is due in 30 days.",
                isFormula: false,
                isTyped: false,
                sentences: [
                  { blockId: "b2", occurrence: 0, text: "Clause 12 applies." },
                  { blockId: "b2", occurrence: 0, text: "Payment is due in 30 days." },
                ],
              },
            ],
          },
        ],
      },
    ];
    const base = resolveWorkbookBasis(tables, undefined, new Set());
    const s1 = base.items.get(workbookItemKey("b2", 0, "Clause 12 applies."));
    const s2 = base.items.get(workbookItemKey("b2", 0, "Payment is due in 30 days."));
    expect(s1?.sentenceIndex).toBe(0);
    expect(s2?.sentenceIndex).toBe(1);
    expect(s1?.skipKey).not.toBe(s2?.skipKey);
    const afterSkipS1 = resolveWorkbookBasis(tables, undefined, new Set([s1?.skipKey ?? ""]));
    expect(afterSkipS1.isSkipped("b2", 0, "Clause 12 applies.")).toBe(true);
    expect(afterSkipS1.isSkipped("b2", 0, "Payment is due in 30 days.")).toBe(false);
  });

  test("P0-1 DAG: skipping a lower multi-cell row never collapses earlier all-skipped rows or marks above it", () => {
    const tables: WorkbookTableInput[] = [
      {
        caption: "Summary",
        headings: ["Metric", "2025"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: true,
            cells: [
              { blockId: "h1", text: "Metric", isFormula: false, isTyped: false, sentences: [] },
              { blockId: "h2", text: "2025", isFormula: false, isTyped: false, sentences: [] },
            ],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              {
                blockId: "a2",
                cellRef: "Summary!A2",
                text: "Units",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "a2", occurrence: 0, text: "Units" }],
              },
              {
                blockId: "b2",
                cellRef: "Summary!B2",
                text: "£ thousands",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "b2", occurrence: 0, text: "£ thousands" }],
              },
            ],
          },
          {
            excelRow: 3,
            sheetPage: 1,
            isHeader: false,
            cells: [
              {
                blockId: "a3",
                cellRef: "Summary!A3",
                text: "Revenue",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "a3", occurrence: 0, text: "Revenue" }],
              },
              {
                blockId: "b3",
                cellRef: "Summary!B3",
                text: "100",
                isFormula: false,
                isTyped: true,
                sentences: [{ blockId: "b3", occurrence: 0, text: "100" }],
              },
            ],
          },
          {
            excelRow: 4,
            sheetPage: 1,
            isHeader: false,
            cells: [
              {
                blockId: "a4",
                cellRef: "Summary!A4",
                text: "Prepared by",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "a4", occurrence: 0, text: "Prepared by" }],
              },
              {
                blockId: "b4",
                cellRef: "Summary!B4",
                text: "Finance team",
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: "b4", occurrence: 0, text: "Finance team" }],
              },
            ],
          },
        ],
      },
    ];
    // Call 1 skips Row 2 (A2, B2) and A3, and marks B3.
    const pass1 = resolveWorkbookBasis(tables, undefined, new Set());
    const call1Skips = [
      pass1.items.get(workbookItemKey("a2", 0, "Units"))?.skipKey ?? "",
      pass1.items.get(workbookItemKey("b2", 0, "£ thousands"))?.skipKey ?? "",
      pass1.items.get(workbookItemKey("a3", 0, "Revenue"))?.skipKey ?? "",
    ];
    const b3HashCall1 = pass1.items.get(workbookItemKey("b3", 0, "100"))?.basisHash ?? "";

    // Call 2 skips Row 4 (A4, B4) — must NOT collapse Call 1's skips or change B3's basisHash!
    const afterCall1 = resolveWorkbookBasis(tables, undefined, new Set(call1Skips));
    const call2Skips = [
      ...call1Skips,
      afterCall1.items.get(workbookItemKey("a4", 0, "Prepared by"))?.skipKey ?? "",
      afterCall1.items.get(workbookItemKey("b4", 0, "Finance team"))?.skipKey ?? "",
    ];
    const afterCall2 = resolveWorkbookBasis(tables, undefined, new Set(call2Skips));
    expect(afterCall2.isSkipped("a2", 0, "Units")).toBe(true);
    expect(afterCall2.isSkipped("b2", 0, "£ thousands")).toBe(true);
    expect(afterCall2.isSkipped("a3", 0, "Revenue")).toBe(true);
    expect(afterCall2.isSkipped("a4", 0, "Prepared by")).toBe(true);
    expect(afterCall2.isSkipped("b4", 0, "Finance team")).toBe(true);
    expect(afterCall2.items.get(workbookItemKey("b3", 0, "100"))?.basisHash).toBe(b3HashCall1);
  });

  test("r5 P2-1: inserting a new TipTap row (excelRow: null) directly below Row 2 keeps Row 2 in Row 3+'s framing with zero cache poisoning and triggers unmarkedRowAboveChanged", () => {
    const baseRow1 = {
      excelRow: 1,
      sheetPage: 1,
      isHeader: true,
      cells: [
        { blockId: "h1", text: "Metric", isFormula: false, isTyped: false, sentences: [] },
        { blockId: "h2", text: "2025", isFormula: false, isTyped: false, sentences: [] },
      ],
    };
    const baseRow2 = {
      excelRow: 2,
      sheetPage: 1,
      isHeader: false,
      cells: [
        {
          blockId: "a2",
          cellRef: "Plan!A2",
          text: "Units",
          isFormula: false,
          isTyped: false,
          sentences: [{ blockId: "a2", occurrence: 0, text: "Units" }],
        },
        {
          blockId: "b2",
          cellRef: "Plan!B2",
          text: "£ thousands",
          isFormula: false,
          isTyped: false,
          sentences: [{ blockId: "b2", occurrence: 0, text: "£ thousands" }],
        },
      ],
    };
    const insertedTipTapRow = {
      excelRow: null,
      sheetPage: null,
      isHeader: false,
      cells: [
        {
          blockId: "new-a",
          text: "Extra",
          isFormula: false,
          isTyped: false,
          sentences: [{ blockId: "new-a", occurrence: 0, text: "Extra" }],
        },
        {
          blockId: "new-b",
          text: "50",
          isFormula: false,
          isTyped: true,
          sentences: [{ blockId: "new-b", occurrence: 0, text: "50" }],
        },
      ],
    };
    const baseRow3 = {
      excelRow: 3,
      sheetPage: 1,
      isHeader: false,
      cells: [
        {
          blockId: "a3",
          cellRef: "Plan!A3",
          text: "Revenue",
          isFormula: false,
          isTyped: false,
          sentences: [{ blockId: "a3", occurrence: 0, text: "Revenue" }],
        },
        {
          blockId: "b3",
          cellRef: "Plan!B3",
          text: "100",
          isFormula: false,
          isTyped: true,
          sentences: [{ blockId: "b3", occurrence: 0, text: "100" }],
        },
      ],
    };
    const sheets = {
      "1": 'Sheet "Plan":\nRow 1: Metric | 2025\nRow 2: Units | £ thousands\nRow 3: Revenue | 100',
    };
    const beforeInsert: WorkbookTableInput[] = [
      { caption: "Plan", headings: ["Metric", "2025"], rows: [baseRow1, baseRow2, baseRow3] },
    ];
    const afterInsert: WorkbookTableInput[] = [
      {
        caption: "Plan",
        headings: ["Metric", "2025"],
        rows: [baseRow1, baseRow2, insertedTipTapRow, baseRow3],
      },
    ];
    const resolvedBefore = resolveWorkbookBasis(beforeInsert, sheets, new Set());
    const resolvedAfter = resolveWorkbookBasis(afterInsert, sheets, new Set());
    // Inserted row (rowIndex 2, excelRow null) AND Row 3 (rowIndex 3) MUST both still see Row 2 ("Units | £ thousands")!
    expect(resolvedAfter.items.get(workbookItemKey("new-b", 0, "50"))?.context).toContain(
      "Row 2: Units | £ thousands",
    );
    expect(resolvedAfter.items.get(workbookItemKey("b3", 0, "100"))?.context).toContain(
      "Row 2: Units | £ thousands",
    );
    expect(resolvedAfter.items.get(workbookItemKey("b3", 0, "100"))?.basisHash).toBe(
      resolvedBefore.items.get(workbookItemKey("b3", 0, "100"))?.basisHash,
    );
    // And unmarkedRowAboveChanged detects the newly inserted row above Row 3 cleanly!
    expect(
      unmarkedRowAboveChanged(
        beforeInsert,
        afterInsert,
        [workbookItemKey("b3", 0, "100")],
        new Set(),
      ),
    ).toBe(true);
  });

  test("CodeRabbit 4733371883: deleting an imported unit row drops its stored Row N line from framing and invalidates dependent cells", () => {
    const row1 = {
      excelRow: 1,
      sheetPage: 1,
      isHeader: true,
      cells: [
        { blockId: "h1", text: "Item", isFormula: false, isTyped: false, sentences: [] },
        { blockId: "h2", text: "Amount", isFormula: false, isTyped: false, sentences: [] },
      ],
    };
    const row2 = {
      excelRow: 2,
      sheetPage: 1,
      isHeader: false,
      cells: [
        {
          blockId: "a2",
          cellRef: "Plan!A2",
          text: "Units",
          isFormula: false,
          isTyped: false,
          sentences: [{ blockId: "a2", occurrence: 0, text: "Units" }],
        },
        {
          blockId: "b2",
          cellRef: "Plan!B2",
          text: "£ thousands",
          isFormula: false,
          isTyped: false,
          sentences: [{ blockId: "b2", occurrence: 0, text: "£ thousands" }],
        },
      ],
    };
    const row3 = {
      excelRow: 3,
      sheetPage: 1,
      isHeader: false,
      cells: [
        {
          blockId: "a3",
          cellRef: "Plan!A3",
          text: "Revenue",
          isFormula: false,
          isTyped: false,
          sentences: [{ blockId: "a3", occurrence: 0, text: "Revenue" }],
        },
        {
          blockId: "b3",
          cellRef: "Plan!B3",
          text: "100",
          isFormula: false,
          isTyped: true,
          sentences: [{ blockId: "b3", occurrence: 0, text: "100" }],
        },
      ],
    };
    const sheets = {
      "1": 'Sheet "Plan":\nRow 1: Item | Amount\nRow 2: Units | £ thousands\nRow 3: Revenue | 100',
    };
    const beforeDelete = resolveWorkbookBasis(
      [{ caption: "Plan", headings: ["Item", "Amount"], rows: [row1, row2, row3] }],
      sheets,
      new Set(),
    );
    const afterDelete = resolveWorkbookBasis(
      [{ caption: "Plan", headings: ["Item", "Amount"], rows: [row1, row3] }],
      sheets,
      new Set(),
    );
    const b3Before = beforeDelete.items.get(workbookItemKey("b3", 0, "100"));
    const b3After = afterDelete.items.get(workbookItemKey("b3", 0, "100"));
    expect(b3Before?.context).toContain("Row 2: Units | £ thousands");
    expect(b3After?.context).not.toContain("Row 2: Units | £ thousands");
    expect(b3After?.basisHash).not.toBe(b3Before?.basisHash);
  });

  test("Blocker 1 file-alone framing: unit-labelled EN/ZH/symbol rows, below-figure units, Cover/Notes/wide banners, headerless rows, and documented 3-cell non-unit boundary", () => {
    const mkRow = (
      excelRow: number,
      sheetPage: number,
      cells: { id: string; ref?: string; text: string; isTyped?: boolean }[],
      isHeader = false,
    ) => ({
      excelRow,
      sheetPage,
      isHeader,
      cells: cells.map((c) => ({
        blockId: c.id,
        ...(c.ref && { cellRef: c.ref }),
        text: c.text,
        isFormula: false,
        isTyped: c.isTyped === true,
        sentences:
          isHeader || c.text === "" ? [] : [{ blockId: c.id, occurrence: 0, text: c.text }],
      })),
    });

    // Unit-labelled EN / ZH / symbol detection and non-false-positives.
    expect(
      isWorkbookUnitLabelledRow(
        mkRow(2, 1, [
          { id: "a", text: "Units" },
          { id: "b", text: "£ thousands" },
        ]),
      ),
    ).toBe(true);
    expect(
      isWorkbookUnitLabelledRow(
        mkRow(2, 1, [
          { id: "a", text: "Scale" },
          { id: "b", text: "1000", isTyped: true },
        ]),
      ),
    ).toBe(true);
    expect(isWorkbookUnitLabelledRow(mkRow(2, 1, [{ id: "a", text: "单位：万元" }]))).toBe(true);
    expect(
      isWorkbookUnitLabelledRow(mkRow(2, 1, [{ id: "a", text: "金额单位：人民币千元" }])),
    ).toBe(true);
    expect(
      isWorkbookUnitLabelledRow(
        mkRow(2, 1, [
          { id: "a", text: "币种" },
          { id: "b", text: "人民币" },
        ]),
      ),
    ).toBe(true);
    for (const sym of [
      "£k",
      "£m",
      "£bn",
      "¥k",
      "¥m",
      "$k",
      "$m",
      "$bn",
      "€k",
      "€m",
      "%",
      "bps",
      "千元",
      "万元",
      "亿元",
      "GBP",
      "USD",
      "EUR",
      "CNY",
      "RMB",
    ]) {
      expect(
        isWorkbookUnitLabelledRow(
          mkRow(2, 1, [
            { id: "a", text: "" },
            { id: "b", text: sym },
          ]),
        ),
      ).toBe(true);
    }
    // Inline unit column on a 4-cell numeric data row is NOT a sheet-wide unit-labelled row!
    expect(
      isWorkbookUnitLabelledRow(
        mkRow(4, 1, [
          { id: "a", text: "Operating profit" },
          { id: "b", text: "45", isTyped: true },
          { id: "c", text: "48", isTyped: true },
          { id: "d", text: "£k" },
        ]),
        ["Item", "2024", "2025", "Unit"],
        true,
      ),
    ).toBe(false);
    expect(
      isWorkbookUnitLabelledRow(
        mkRow(2, 1, [
          { id: "a", text: "Units sold" },
          { id: "b", text: "1200", isTyped: true },
        ]),
        ["Item", "Amount"],
        true,
      ),
    ).toBe(false);
    expect(
      isWorkbookUnitLabelledRow(
        mkRow(2, 1, [
          { id: "a", text: "单位成本" },
          { id: "b", text: "50", isTyped: true },
        ]),
        ["项目", "金额"],
        true,
      ),
    ).toBe(false);

    // Case (a): unit row BELOW figures invalidates rows above it (file-alone, zero skips needed!).
    const plWithBelow = (unit: string): WorkbookTableInput[] => [
      {
        caption: "P&L",
        headings: ["Item", "Amount"],
        rows: [
          mkRow(
            1,
            1,
            [
              { id: "h1", text: "Item" },
              { id: "h2", text: "Amount" },
            ],
            true,
          ),
          mkRow(2, 1, [
            { id: "a2", ref: "P&L!A2", text: "Revenue" },
            { id: "b2", ref: "P&L!B2", text: "120", isTyped: true },
          ]),
          mkRow(3, 1, [
            { id: "a3", ref: "P&L!A3", text: "Costs" },
            { id: "b3", ref: "P&L!B3", text: "80", isTyped: true },
          ]),
          mkRow(4, 1, [
            { id: "a4", ref: "P&L!A4", text: "Units" },
            { id: "b4", ref: "P&L!B4", text: unit },
          ]),
        ],
      },
    ];
    const belowBefore = resolveWorkbookBasis(plWithBelow("£ thousands"), undefined, new Set());
    const belowAfter = resolveWorkbookBasis(plWithBelow("£ millions"), undefined, new Set());
    expect(belowBefore.items.get(workbookItemKey("b2", 0, "120"))?.basisHash).not.toBe(
      belowAfter.items.get(workbookItemKey("b2", 0, "120"))?.basisHash,
    );
    expect(belowBefore.items.get(workbookItemKey("b3", 0, "80"))?.basisHash).not.toBe(
      belowAfter.items.get(workbookItemKey("b3", 0, "80"))?.basisHash,
    );

    // Case (b) + (c1) + (c2) + wide 4-col sheet banner vs 4-cell row + documented 3-cell unknown-word gap.
    const multiSheet = (opts: {
      coverCurrency?: string;
      noteText?: string;
      bannerText?: string;
      findingStatus?: string;
      threeCellGap?: string;
    }): WorkbookTableInput[] => [
      {
        caption: "Cover",
        headings: ["Company", "Acme Ltd"],
        rows: [
          mkRow(
            1,
            1,
            [
              { id: "c1a", text: "Company" },
              { id: "c1b", text: "Acme Ltd" },
            ],
            true,
          ),
          mkRow(2, 1, [
            { id: "c2a", text: "Year end" },
            { id: "c2b", text: "2025", isTyped: true },
          ]),
          mkRow(3, 1, [
            { id: "c3a", text: "Currency" },
            { id: "c3b", text: opts.coverCurrency ?? "GBP thousands" },
          ]),
        ],
      },
      {
        caption: "Notes",
        headings: [],
        rows: [
          mkRow(1, 2, [
            { id: "n1a", text: "1", isTyped: true },
            { id: "n1b", text: opts.noteText ?? "Figures are in £ thousands" },
          ]),
          mkRow(2, 2, [
            { id: "n2a", text: "Convention" },
            { id: "n2b", text: "Figures reported in thousands of pounds" },
          ]),
        ],
      },
      {
        caption: "Findings",
        headings: ["Item", "Status", "Owner", "Notes"],
        rows: [
          mkRow(
            1,
            3,
            [
              { id: "f1a", text: "Item" },
              { id: "f1b", text: "Status" },
              { id: "f1c", text: "Owner" },
              { id: "f1d", text: "Notes" },
            ],
            true,
          ),
          mkRow(2, 3, [
            { id: "f2a", text: opts.bannerText ?? "All figures in £ thousands" },
            { id: "f2b", text: "" },
            { id: "f2c", text: "" },
            { id: "f2d", text: "" },
          ]),
          mkRow(3, 3, [
            { id: "f3a", text: "Lease" },
            { id: "f3b", text: opts.findingStatus ?? "Open" },
            { id: "f3c", text: "Legal" },
            { id: "f3d", text: "Audit p.4" },
          ]),
          mkRow(4, 3, [
            { id: "f4a", text: "Notes" },
            { id: "f4b", text: "Convention" },
            { id: "f4c", text: opts.threeCellGap ?? "Figures reported in thousands of pounds" },
            { id: "f4d", text: "" },
          ]),
        ],
      },
      {
        caption: "P&L",
        headings: ["Item", "Amount"],
        rows: [
          mkRow(
            1,
            4,
            [
              { id: "p1a", text: "Item" },
              { id: "p1b", text: "Amount" },
            ],
            true,
          ),
          mkRow(2, 4, [
            { id: "p2a", ref: "P&L!A2", text: "Revenue" },
            { id: "p2b", ref: "P&L!B2", text: "120", isTyped: true },
          ]),
        ],
      },
    ];
    const basePlHash = resolveWorkbookBasis(multiSheet({}), undefined, new Set()).items.get(
      workbookItemKey("p2b", 0, "120"),
    )?.basisHash;
    // Editing Cover currency (even with typed Year end 2025) invalidates P&L!
    expect(
      resolveWorkbookBasis(
        multiSheet({ coverCurrency: "GBP millions" }),
        undefined,
        new Set(),
      ).items.get(workbookItemKey("p2b", 0, "120"))?.basisHash,
    ).not.toBe(basePlHash);
    // Editing numbered Note row (typed 1 in col 0) invalidates P&L!
    expect(
      resolveWorkbookBasis(
        multiSheet({ noteText: "Figures are in £ millions" }),
        undefined,
        new Set(),
      ).items.get(workbookItemKey("p2b", 0, "120"))?.basisHash,
    ).not.toBe(basePlHash);
    // Editing 1-cell banner on 4-col Findings invalidates P&L!
    expect(
      resolveWorkbookBasis(
        multiSheet({ bannerText: "All figures in £ millions" }),
        undefined,
        new Set(),
      ).items.get(workbookItemKey("p2b", 0, "120"))?.basisHash,
    ).not.toBe(basePlHash);
    // Editing 4-cell Findings row does NOT invalidate P&L!
    expect(
      resolveWorkbookBasis(multiSheet({ findingStatus: "Closed" }), undefined, new Set()).items.get(
        workbookItemKey("p2b", 0, "120"),
      )?.basisHash,
    ).toBe(basePlHash);
    // Documented boundary: 3-cell row on figureless sheet with unknown non-unit words does NOT invalidate P&L.
    expect(
      resolveWorkbookBasis(
        multiSheet({ threeCellGap: "Figures reported in millions of pounds" }),
        undefined,
        new Set(),
      ).items.get(workbookItemKey("p2b", 0, "120"))?.basisHash,
    ).toBe(basePlHash);

    // Headerless row: editing ANY col 2 value (1000, 500, 百万) invalidates col 1 ("120").
    const headerless = (col2: string, isTyped = true): WorkbookTableInput[] => [
      {
        caption: "NoHeader",
        headings: [],
        rows: [
          mkRow(1, 1, [
            { id: "nh-a1", ref: "NoHeader!A1", text: "Revenue" },
            { id: "nh-b1", ref: "NoHeader!B1", text: "120", isTyped: true },
            { id: "nh-c1", ref: "NoHeader!C1", text: col2, isTyped },
          ]),
        ],
      },
    ];
    const nh1000 = resolveWorkbookBasis(headerless("1000"), undefined, new Set()).items.get(
      workbookItemKey("nh-b1", 0, "120"),
    )?.basisHash;
    expect(
      resolveWorkbookBasis(headerless("500"), undefined, new Set()).items.get(
        workbookItemKey("nh-b1", 0, "120"),
      )?.basisHash,
    ).not.toBe(nh1000);
    expect(
      resolveWorkbookBasis(headerless("百万", false), undefined, new Set()).items.get(
        workbookItemKey("nh-b1", 0, "120"),
      )?.basisHash,
    ).not.toBe(nh1000);

    // hashWorkbookTables: identical snapshots match; any edit changes the hash.
    const snapA = plWithBelow("£ thousands");
    const snapA2 = plWithBelow("£ thousands");
    const snapB = plWithBelow("£ millions");
    expect(hashWorkbookTables(snapA)).toBe(hashWorkbookTables(snapA2));
    expect(hashWorkbookTables(snapA)).not.toBe(hashWorkbookTables(snapB));
  });

  test("2-cell non-unit banner above 4-col Findings invalidates Findings itself and P&L while 4-cell rows stay isolated", () => {
    const mkCell = (id: string, text: string, isTyped = false) => ({
      blockId: id,
      text,
      isFormula: false,
      isTyped,
      sentences: text ? [{ blockId: id, occurrence: 0, text }] : [],
    });
    const build = (opts: { banner?: string; leaseStatus?: string }): WorkbookTableInput[] => [
      {
        caption: "Findings",
        headings: ["Item", "Status", "Owner", "Notes"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: true,
            cells: [
              mkCell("h1", "Item"),
              mkCell("h2", "Status"),
              mkCell("h3", "Owner"),
              mkCell("h4", "Notes"),
            ],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              mkCell("b1", "Convention"),
              mkCell("b2", opts.banner ?? "Reported in thousands of pounds"),
              mkCell("b3", ""),
              mkCell("b4", ""),
            ],
          },
          {
            excelRow: 3,
            sheetPage: 1,
            isHeader: false,
            cells: [
              mkCell("r3a", "Lease"),
              mkCell("r3b", opts.leaseStatus ?? "Open"),
              mkCell("r3c", "Legal"),
              mkCell("r3d", "Audit p.4"),
            ],
          },
          {
            excelRow: 4,
            sheetPage: 1,
            isHeader: false,
            cells: [
              mkCell("r4a", "Tax"),
              mkCell("r4b", "Closed"),
              mkCell("r4c", "Finance"),
              mkCell("r4d", "Audit p.9"),
            ],
          },
        ],
      },
      {
        caption: "P&L",
        headings: ["Item", "Amount"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 2,
            isHeader: true,
            cells: [mkCell("ph1", "Item"), mkCell("ph2", "Amount")],
          },
          {
            excelRow: 2,
            sheetPage: 2,
            isHeader: false,
            cells: [mkCell("p2a", "Revenue"), mkCell("p2b", "120", true)],
          },
        ],
      },
    ];

    const base = resolveWorkbookBasis(build({}), undefined, new Set());
    const baseLease = base.items.get(workbookItemKey("r3b", 0, "Open"))?.basisHash;
    const baseTax = base.items.get(workbookItemKey("r4b", 0, "Closed"))?.basisHash;
    const baseRev = base.items.get(workbookItemKey("p2b", 0, "120"))?.basisHash;

    // Editing the 2-cell non-unit-labelled banner invalidates both Findings rows and P&L!
    const afterBanner = resolveWorkbookBasis(
      build({ banner: "Reported in millions of pounds" }),
      undefined,
      new Set(),
    );
    expect(afterBanner.items.get(workbookItemKey("r3b", 0, "Open"))?.basisHash).not.toBe(baseLease);
    expect(afterBanner.items.get(workbookItemKey("r4b", 0, "Closed"))?.basisHash).not.toBe(baseTax);
    expect(afterBanner.items.get(workbookItemKey("p2b", 0, "120"))?.basisHash).not.toBe(baseRev);

    // Editing a 4-cell Findings row isolates to that row (keeps sibling Findings row & P&L intact).
    const afterLeaseEdit = resolveWorkbookBasis(
      build({ leaseStatus: "Resolved" }),
      undefined,
      new Set(),
    );
    expect(afterLeaseEdit.items.get(workbookItemKey("r4b", 0, "Closed"))?.basisHash).toBe(baseTax);
    expect(afterLeaseEdit.items.get(workbookItemKey("p2b", 0, "120"))?.basisHash).toBe(baseRev);
  });

  test("numbered row on 2-col Notes invalidates Row 2 on Notes itself as well as P&L", () => {
    const mkCell = (id: string, text: string, isTyped = false) => ({
      blockId: id,
      text,
      isFormula: false,
      isTyped,
      sentences: text ? [{ blockId: id, occurrence: 0, text }] : [],
    });
    const build = (note1: string): WorkbookTableInput[] => [
      {
        caption: "Notes",
        headings: [],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: false,
            cells: [mkCell("n1a", "1", true), mkCell("n1b", note1)],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [mkCell("n2a", "2", true), mkCell("n2b", "Prepared under IFRS")],
          },
        ],
      },
      {
        caption: "P&L",
        headings: ["Item", "Amount"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 2,
            isHeader: true,
            cells: [mkCell("ph1", "Item"), mkCell("ph2", "Amount")],
          },
          {
            excelRow: 2,
            sheetPage: 2,
            isHeader: false,
            cells: [mkCell("p2a", "Revenue"), mkCell("p2b", "120", true)],
          },
        ],
      },
    ];

    const base = resolveWorkbookBasis(build("Figures are in £ thousands"), undefined, new Set());
    const baseNote2 = base.items.get(workbookItemKey("n2b", 0, "Prepared under IFRS"))?.basisHash;
    const baseRev = base.items.get(workbookItemKey("p2b", 0, "120"))?.basisHash;

    const after = resolveWorkbookBasis(build("Figures are in £ millions"), undefined, new Set());
    expect(after.items.get(workbookItemKey("n2b", 0, "Prepared under IFRS"))?.basisHash).not.toBe(
      baseNote2,
    );
    expect(after.items.get(workbookItemKey("p2b", 0, "120"))?.basisHash).not.toBe(baseRev);
  });
});

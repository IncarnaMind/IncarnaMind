import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { sha256Base64Url } from "../../src/shared/sha256";
import {
  formatWorkbookColumnHeading,
  isOnlyWorkedOutRow,
  isWorkbookClaimCell,
  isWorkbookPeriodOrScaleCell,
  isWorkbookSectionRow,
  isWorkbookTextFigure,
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
  test("pure-TS sha256Base64Url is bit-identical to Node crypto SHA-256 across edge inputs", () => {
    const inputs = [
      "",
      "a",
      "abc",
      "a".repeat(55),
      "a".repeat(56),
      "a".repeat(64),
      "a".repeat(128),
      "Actual!B2: Revenue — 2025: 110\n\n单位：万元 · £k · ✓ ✗ — ×",
      "longer input ".repeat(40),
    ];
    for (const input of inputs) {
      const expected = createHash("sha256").update(input).digest("base64url");
      expect(sha256Base64Url(input)).toBe(expected);
      expect(sha256Base64Url(input, 22)).toBe(expected.slice(0, 22));
    }
    expect(workbookFingerprint("claim", "context")).toBe(
      createHash("sha256").update("claim\n\ncontext").digest("base64url").slice(0, 22),
    );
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

    // Blocker 3: editing "Prepared by" -> "Approved by" withdraws B3 ("Finance team") skip immediately.
    const afterLabelEdit = resolveWorkbookBasis(
      makeTables("£ thousands", "Approved by"),
      sheets,
      allSkips,
    );
    expect(afterLabelEdit.isSkipped("b3", 0, "Finance team")).toBe(false);
    expect(afterLabelEdit.isSkipped("a2", 0, "Units")).toBe(true);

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
});

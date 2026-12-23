import { describe, expect, test, vi } from "vitest";
import { buildSheetFramingPlan, packWorkbookSheets } from "../../src/core/agents/sheetParts";
import { targetHash } from "../../src/shared/proposals";
import {
  formatWorkbookColumnHeading,
  groupedWorkbookFigure,
  hashWorkbookTables,
  isOnlyWorkedOutRow,
  isWorkbookClaimCell,
  isWorkbookPeriodOrScaleCell,
  isWorkbookSectionRow,
  isWorkbookTextFigure,
  isWorkbookUnitLabelledRow,
  liveWorkbookSheets,
  parseWorkbookSkipKey,
  resolveWorkbookBasis,
  resolveWorkbookSheets,
  unmarkedRowAboveChanged,
  WORKBOOK_FRAMING_HEADING,
  type WorkbookRowCell,
  type WorkbookRowInput,
  type WorkbookTableInput,
  workbookCellClaim,
  workbookCellRowNumber,
  workbookCellSpans,
  workbookFingerprint,
  workbookFramingSheets,
  workbookItemKey,
  workbookRowLabel,
  workbookSkipKey,
} from "../../src/shared/workbookTable";

const textCell = (text: string): WorkbookRowCell => ({ text, isFormula: false, isTyped: false });
const typedCell = (text: string): WorkbookRowCell => ({ text, isFormula: false, isTyped: true });
const formulaCell = (text: string): WorkbookRowCell => ({ text, isFormula: true, isTyped: false });

/** Sheets as delivered, each row back under the "Row 8" the basis keeps in place of "PL!8" (#3986). */
const asStored = (sheets: readonly string[]): string =>
  sheets.join("\n").replace(/^[^\n!]+!(\d+): /gm, "Row $1: ");

describe("workbookTable shared rules (#3920)", () => {
  test("repeated cells are split once and returned spans remain independent", () => {
    const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
    try {
      for (const [count, text] of [
        [1250, "Repeated small cell."],
        [5000, "Repeated large cell."],
      ] as const) {
        segment.mockClear();
        for (let index = 0; index < count; index++)
          expect(workbookCellSpans(text)).toEqual([{ from: 0, to: text.length }]);
        expect(segment).toHaveBeenCalledTimes(1);
        const first = workbookCellSpans(text);
        if (first[0]) first[0].from = 2;
        expect(workbookCellSpans(text)).toEqual([{ from: 0, to: text.length }]);
      }
    } finally {
      segment.mockRestore();
    }
  });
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

    // A label of its row's figures only labels it (#3506): each figure's claim carries it.
    const mixed = [textCell("Revenue"), typedCell("100"), formulaCell("110")];
    expect(isWorkbookClaimCell(mixed, 0, undefined, "Item")).toBe(false);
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
    expect(isWorkbookClaimCell(totalWithNote, 0, undefined, "Item")).toBe(false);
    expect(isWorkbookClaimCell(totalWithNote, 1, undefined, "Amount")).toBe(false);
    expect(isWorkbookClaimCell(totalWithNote, 2, undefined, "Sign-off")).toBe(true);

    // A total's label is its row's label though nothing else in the row is an item.
    const total = [textCell("All stations"), formulaCell("132,500")];
    expect(isWorkbookClaimCell(total, 0, undefined, "Station")).toBe(false);
    const saidOfTotal = [textCell("Costs rose after the second quarter"), formulaCell("132,500")];
    expect(isWorkbookClaimCell(saidOfTotal, 0, undefined, "Finding")).toBe(true);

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

    expect(groupedWorkbookFigure("9917500")).toBe("9,917,500");
    expect(groupedWorkbookFigure("10525000")).toBe("10,525,000");
    expect(groupedWorkbookFigure("-421000")).toBe("-421,000");
    expect(groupedWorkbookFigure("15310.50")).toBe("15,310.50");
    expect(groupedWorkbookFigure("2200")).toBe("2,200");
    expect(groupedWorkbookFigure("-2025")).toBe("-2,025");
    expect(groupedWorkbookFigure("2025.5")).toBe("2,025.5");
    expect(groupedWorkbookFigure("2025")).toBeNull();
    expect(groupedWorkbookFigure("1999")).toBeNull();
    expect(groupedWorkbookFigure("134")).toBeNull();
    expect(groupedWorkbookFigure("91.7")).toBeNull();
    expect(groupedWorkbookFigure("01234")).toBeNull();
    expect(groupedWorkbookFigure("9,917,500")).toBeNull();
    expect(groupedWorkbookFigure("GBP 9917500")).toBeNull();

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
    // Row labels only label their rows (#3506): no items, so nothing of theirs is skipped.
    for (const [blockId, text] of [
      ["a2", "Units"],
      ["a3", "Prepared by"],
      ["a4", "Revenue"],
    ] as const)
      expect(firstPass.items.has(workbookItemKey(blockId, 0, text))).toBe(false);
    const b2Hash = firstPass.items.get(workbookItemKey("b2", 0, "£ thousands"))?.basisHash ?? "";
    const withUnitRowSkipped = resolveWorkbookBasis(
      initialTables,
      sheets,
      new Set([workbookSkipKey("b2", 0, b2Hash)]),
    );
    expect(withUnitRowSkipped.isSkipped("b2", 0, "£ thousands")).toBe(true);

    const b3Key =
      withUnitRowSkipped.items.get(workbookItemKey("b3", 0, "Finance team"))?.skipKey ?? "";
    const revBefore =
      withUnitRowSkipped.items.get(workbookItemKey("b4", 0, "100"))?.basisHash ?? "";
    const allSkips = new Set([workbookSkipKey("b2", 0, b2Hash), b3Key]);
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
    expect(afterLabelEdit.isSkipped("b2", 0, "£ thousands")).toBe(false);

    // Blocker 4: editing "£ thousands" -> "£ millions" withdraws Row 2 skips AND invalidates B4!
    const afterUnitEdit = resolveWorkbookBasis(
      makeTables("£ millions", "Prepared by"),
      sheets,
      allSkips,
    );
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

  test("a figure reads the same where its row moved, and not on another sheet (#4972)", () => {
    const readsAsAt = (sheet: string, excelRow: number) => {
      const figure = (blockId: string, column: string, text: string) => ({
        ...textCell(text),
        blockId,
        cellRef: `${sheet}!${column}${excelRow}`,
        sentences: [{ blockId, occurrence: 0, text }],
      });
      const rows = [
        {
          excelRow,
          sheetPage: 1,
          isHeader: false,
          cells: [figure("label", "A", "Heron"), figure("trips", "B", "200")],
        },
      ];
      return resolveWorkbookBasis(
        [{ caption: "", headings: ["Boat", "Trips"], rows }],
        undefined,
        new Set(),
      )
        .items.get(workbookItemKey("trips", 0, "200"))
        ?.readsAs();
    };
    expect(readsAsAt("Plan", 2)).toBeDefined();
    expect(readsAsAt("Plan", 3)).toBe(readsAsAt("Plan", 2));
    expect(readsAsAt("Actual", 2)).not.toBe(readsAsAt("Plan", 2));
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
    // Call 1 skips Row 2's unit (B2) and marks B3; the rows' labels are no items (#3506).
    const pass1 = resolveWorkbookBasis(tables, undefined, new Set());
    const call1Skips = [pass1.items.get(workbookItemKey("b2", 0, "£ thousands"))?.skipKey ?? ""];
    const b3HashCall1 = pass1.items.get(workbookItemKey("b3", 0, "100"))?.basisHash ?? "";

    // Call 2 skips Row 4 (B4) — must NOT collapse Call 1's skips or change B3's basisHash!
    const afterCall1 = resolveWorkbookBasis(tables, undefined, new Set(call1Skips));
    const call2Skips = [
      ...call1Skips,
      afterCall1.items.get(workbookItemKey("b4", 0, "Finance team"))?.skipKey ?? "",
    ];
    const afterCall2 = resolveWorkbookBasis(tables, undefined, new Set(call2Skips));
    expect(afterCall2.isSkipped("b2", 0, "£ thousands")).toBe(true);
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
      ),
    ).toBe(false);
    expect(
      isWorkbookUnitLabelledRow(
        mkRow(2, 1, [
          { id: "a", text: "Units sold" },
          { id: "b", text: "1200", isTyped: true },
        ]),
        ["Item", "Amount"],
      ),
    ).toBe(false);
    expect(
      isWorkbookUnitLabelledRow(
        mkRow(2, 1, [
          { id: "a", text: "单位成本" },
          { id: "b", text: "50", isTyped: true },
        ]),
        ["项目", "金额"],
      ),
    ).toBe(false);
    // Unit-label cells in any column (not only col 0) match even alongside a figure.
    expect(
      isWorkbookUnitLabelledRow(
        mkRow(2, 1, [
          { id: "a", text: "Note 1" },
          { id: "b", text: "Figures are presented in £ thousands" },
          { id: "c", text: "45", isTyped: true },
        ]),
      ),
    ).toBe(true);
    expect(
      isWorkbookUnitLabelledRow(
        mkRow(3, 1, [
          { id: "a", text: "Presentation currency" },
          { id: "b", text: "GBP thousands" },
        ]),
      ),
    ).toBe(true);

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
    // Under the unified rule, any non-figure row (including 3+ and 4-cell Findings rows) frames P&L!
    expect(
      resolveWorkbookBasis(multiSheet({ findingStatus: "Closed" }), undefined, new Set()).items.get(
        workbookItemKey("p2b", 0, "120"),
      )?.basisHash,
    ).not.toBe(basePlHash);
    expect(
      resolveWorkbookBasis(
        multiSheet({ threeCellGap: "Figures reported in millions of pounds" }),
        undefined,
        new Set(),
      ).items.get(workbookItemKey("p2b", 0, "120"))?.basisHash,
    ).not.toBe(basePlHash);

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

  const mkCell = (id: string, text: string, isTyped = false, isFormula = false) => ({
    blockId: id,
    text,
    isFormula,
    isTyped,
    sentences: text ? [{ blockId: id, occurrence: 0, text }] : [],
  });

  const plTable = (sheetPage: number): WorkbookTableInput => ({
    caption: "P&L",
    headings: ["Item", "FY25"],
    rows: [
      {
        excelRow: 1,
        sheetPage,
        isHeader: true,
        cells: [mkCell("pl-h1", "Item"), mkCell("pl-h2", "FY25")],
      },
      {
        excelRow: 2,
        sheetPage,
        isHeader: false,
        cells: [mkCell("pl-a2", "Revenue"), mkCell("pl-b2", "120", true)],
      },
      {
        excelRow: 3,
        sheetPage,
        isHeader: false,
        cells: [mkCell("pl-a3", "Costs"), mkCell("pl-b3", "80", true)],
      },
    ],
  });

  test('Probe 1 — Notes: "Note 1 | Figures are in £ thousands" + "Note 2 | Average employees | 45"', () => {
    const build = (unitText: string, employees: string): WorkbookTableInput[] => [
      {
        caption: "Notes",
        headings: [],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: false,
            cells: [mkCell("n1a", "Note 1"), mkCell("n1b", unitText), mkCell("n1c", "")],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              mkCell("n2a", "Note 2"),
              mkCell("n2b", "Average employees"),
              mkCell("n2c", employees, true),
            ],
          },
        ],
      },
      plTable(2),
    ];
    const base = resolveWorkbookBasis(
      build("Figures are in £ thousands", "45"),
      undefined,
      new Set(),
    );
    const baseRev = base.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash;

    // Editing thousands -> millions invalidates PL!B2.
    const afterUnit = resolveWorkbookBasis(
      build("Figures are in £ millions", "45"),
      undefined,
      new Set(),
    );
    expect(afterUnit.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash).not.toBe(baseRev);

    // Editing ordinary figure 45 -> 50 does NOT change PL!B2.
    const afterEmployees = resolveWorkbookBasis(
      build("Figures are in £ thousands", "50"),
      undefined,
      new Set(),
    );
    expect(afterEmployees.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash).toBe(baseRev);
  });

  test('Probe 2 — Notes: "Note 1 | Amounts in £ thousands" + "Note 2 | Tax rate | 25%"', () => {
    const build = (unitText: string, taxRate: string): WorkbookTableInput[] => [
      {
        caption: "Notes",
        headings: [],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: false,
            cells: [mkCell("n1a", "Note 1"), mkCell("n1b", unitText), mkCell("n1c", "")],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              mkCell("n2a", "Note 2"),
              mkCell("n2b", "Tax rate"),
              mkCell("n2c", taxRate, true),
            ],
          },
        ],
      },
      plTable(2),
    ];
    const base = resolveWorkbookBasis(build("Amounts in £ thousands", "25%"), undefined, new Set());
    const baseRev = base.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash;

    const afterUnit = resolveWorkbookBasis(
      build("Amounts in £ millions", "25%"),
      undefined,
      new Set(),
    );
    expect(afterUnit.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash).not.toBe(baseRev);

    // Editing 25% -> 30% does NOT change PL!B2.
    const afterTax = resolveWorkbookBasis(
      build("Amounts in £ thousands", "30%"),
      undefined,
      new Set(),
    );
    expect(afterTax.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash).toBe(baseRev);
  });

  test('Probe 3 — Cover: "Company | Acme Ltd", "Company number | 01234567", "Presentation currency | GBP thousands" (with and without header)', () => {
    for (const firstRowIsHeader of [false, true]) {
      const build = (company: string, currency: string): WorkbookTableInput[] => [
        {
          caption: "Cover",
          headings: firstRowIsHeader ? ["Company", company] : [],
          rows: [
            {
              excelRow: 1,
              sheetPage: 1,
              isHeader: firstRowIsHeader,
              cells: [mkCell("c1a", "Company"), mkCell("c1b", company)],
            },
            {
              excelRow: 2,
              sheetPage: 1,
              isHeader: false,
              cells: [mkCell("c2a", "Company number"), mkCell("c2b", "01234567")],
            },
            {
              excelRow: 3,
              sheetPage: 1,
              isHeader: false,
              cells: [mkCell("c3a", "Presentation currency"), mkCell("c3b", currency)],
            },
          ],
        },
        plTable(2),
      ];
      const base = resolveWorkbookBasis(build("Acme Ltd", "GBP thousands"), undefined, new Set());
      const baseRev = base.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash;

      // Editing GBP thousands -> GBP millions invalidates PL!B2 in both modes.
      const afterCurrency = resolveWorkbookBasis(
        build("Acme Ltd", "GBP millions"),
        undefined,
        new Set(),
      );
      expect(afterCurrency.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash).not.toBe(
        baseRev,
      );

      // Row 1 (even when imported as isHeader: true) is included in cross-sheet framing.
      const afterHeader = resolveWorkbookBasis(
        build("Acme Holdings Ltd", "GBP thousands"),
        undefined,
        new Set(),
      );
      expect(afterHeader.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash).not.toBe(
        baseRev,
      );
    }
  });

  test('Probe 4 — 附注: "附注1 | 金额单位：万元" + "附注2 | 员工人数 | 45"', () => {
    const build = (unitText: string, headcount: string): WorkbookTableInput[] => [
      {
        caption: "附注",
        headings: [],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: false,
            cells: [mkCell("z1a", "附注1"), mkCell("z1b", unitText), mkCell("z1c", "")],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              mkCell("z2a", "附注2"),
              mkCell("z2b", "员工人数"),
              mkCell("z2c", headcount, true),
            ],
          },
        ],
      },
      plTable(2),
    ];
    const base = resolveWorkbookBasis(build("金额单位：万元", "45"), undefined, new Set());
    const baseRev = base.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash;

    const afterUnit = resolveWorkbookBasis(build("金额单位：亿元", "45"), undefined, new Set());
    expect(afterUnit.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash).not.toBe(baseRev);

    // Editing 45 -> 50 does NOT change PL!B2.
    const afterHeadcount = resolveWorkbookBasis(
      build("金额单位：万元", "50"),
      undefined,
      new Set(),
    );
    expect(afterHeadcount.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash).toBe(baseRev);
  });

  test("Probe 5 — Notes without a figure: 3-cell basis/units shapes invalidate P&L", () => {
    const shapes: [string, string[], string[]][] = [
      [
        "1 | Basis of preparation | Figures are presented in £ thousands",
        ["1", "Basis of preparation", "Figures are presented in £ thousands"],
        ["1", "Basis of preparation", "Figures are presented in £ millions"],
      ],
      ["1 | Units | £ thousands", ["1", "Units", "£ thousands"], ["1", "Units", "£ millions"]],
      [
        "Note 1 | Units | £ thousands",
        ["Note 1", "Units", "£ thousands"],
        ["Note 1", "Units", "£ millions"],
      ],
    ];
    for (const [label, beforeCells, afterCells] of shapes) {
      const build = (rowCells: string[]): WorkbookTableInput[] => [
        {
          caption: "Notes",
          headings: [],
          rows: [
            {
              excelRow: 1,
              sheetPage: 1,
              isHeader: false,
              cells: rowCells.map((text, idx) =>
                mkCell(`s-${idx}`, text, idx === 0 && /^\d+$/.test(text)),
              ),
            },
          ],
        },
        plTable(2),
      ];
      const base = resolveWorkbookBasis(build(beforeCells), undefined, new Set());
      const after = resolveWorkbookBasis(build(afterCells), undefined, new Set());
      expect(after.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash, label).not.toBe(
        base.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash,
      );
    }
  });

  test("6-sheet workbook ordinary figure edits produce 0 cross-sheet fallout", () => {
    interface Overrides {
      budgetC3?: string;
      budgetA2?: string;
      actualB2?: string;
      indentedD4?: string;
      indentedC7?: string;
      noHeaderC1?: string;
      mixedC2?: string;
      mixedD4?: string;
    }
    const buildProofA = (o: Overrides = {}): WorkbookTableInput[] => [
      {
        caption: "Findings",
        headings: ["Finding", "Status", "Owner", "Source"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: true,
            cells: [
              mkCell("f1a", "Finding"),
              mkCell("f1b", "Status"),
              mkCell("f1c", "Owner"),
              mkCell("f1d", "Source"),
            ],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              mkCell("f2a", "Primary cold-chain supplier holds ISO 27001 certification."),
              mkCell("f2b", "Active"),
              mkCell("f2c", "Compliance"),
              mkCell("f2d", "Audit Report p. 4"),
            ],
          },
        ],
      },
      {
        caption: "Budget",
        headings: ["Line (£m)", "Q1", "Q2"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 2,
            isHeader: true,
            cells: [mkCell("b1a", "Line (£m)"), mkCell("b1b", "Q1"), mkCell("b1c", "Q2")],
          },
          {
            excelRow: 2,
            sheetPage: 2,
            isHeader: false,
            cells: [
              mkCell("b2a", o.budgetA2 ?? "Revenue"),
              mkCell("b2b", "110", true),
              mkCell("b2c", "125", true),
            ],
          },
          {
            excelRow: 3,
            sheetPage: 2,
            isHeader: false,
            cells: [
              mkCell("b3a", "Operating costs"),
              mkCell("b3b", "72", true),
              mkCell("b3c", o.budgetC3 ?? "76", true),
            ],
          },
        ],
      },
      {
        caption: "Actual",
        headings: ["Line (£m)", "Q1", "Q2"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 3,
            isHeader: true,
            cells: [mkCell("a1a", "Line (£m)"), mkCell("a1b", "Q1"), mkCell("a1c", "Q2")],
          },
          {
            excelRow: 2,
            sheetPage: 3,
            isHeader: false,
            cells: [
              mkCell("a2a", "Revenue"),
              mkCell("a2b", o.actualB2 ?? "110", true),
              mkCell("a2c", "118", true),
            ],
          },
        ],
      },
      {
        caption: "Indented",
        headings: ["Section", "Line (£m)", "FY2025", "FY2026"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 4,
            isHeader: true,
            cells: [
              mkCell("i1a", "Section"),
              mkCell("i1b", "Line (£m)"),
              mkCell("i1c", "FY2025"),
              mkCell("i1d", "FY2026"),
            ],
          },
          {
            excelRow: 4,
            sheetPage: 4,
            isHeader: false,
            cells: [
              mkCell("i4a", ""),
              mkCell("i4b", "Cost of sales"),
              mkCell("i4c", "420", true),
              mkCell("i4d", o.indentedD4 ?? "450", true),
            ],
          },
          {
            excelRow: 7,
            sheetPage: 4,
            isHeader: false,
            cells: [
              mkCell("i7a", ""),
              mkCell("i7b", "Staff payroll"),
              mkCell("i7c", o.indentedC7 ?? "115", true),
              mkCell("i7d", "138", true),
            ],
          },
        ],
      },
      {
        caption: "NoHeader",
        headings: [],
        rows: [
          {
            excelRow: 1,
            sheetPage: 5,
            isHeader: false,
            cells: [
              mkCell("nh1a", "Revenue (£m)"),
              mkCell("nh1b", "110", true),
              mkCell("nh1c", o.noHeaderC1 ?? "165", true),
            ],
          },
        ],
      },
      {
        caption: "MixedAndUnits",
        headings: ["Line", "2025", "2026", "Unit"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 6,
            isHeader: true,
            cells: [
              mkCell("m1a", "Line"),
              mkCell("m1b", "2025"),
              mkCell("m1c", "2026"),
              mkCell("m1d", "Unit"),
            ],
          },
          {
            excelRow: 2,
            sheetPage: 6,
            isHeader: false,
            cells: [
              mkCell("m2a", "Core revenue"),
              mkCell("m2b", "100", true),
              mkCell("m2c", o.mixedC2 ?? "110", false, true),
              mkCell("m2d", "£m"),
            ],
          },
          {
            excelRow: 4,
            sheetPage: 6,
            isHeader: false,
            cells: [
              mkCell("m4a", "Operating profit"),
              mkCell("m4b", "40", true),
              mkCell("m4c", "45", true),
              mkCell("m4d", o.mixedD4 ?? "£k"),
            ],
          },
        ],
      },
    ];

    const base = resolveWorkbookBasis(buildProofA(), undefined, new Set());
    const sheetCheckKeys: Record<string, string> = {
      Findings: workbookItemKey("f2b", 0, "Active"),
      Budget: workbookItemKey("b2b", 0, "110"),
      Actual: workbookItemKey("a2c", 0, "118"),
      Indented: workbookItemKey("i4c", 0, "420"),
      NoHeader: workbookItemKey("nh1b", 0, "110"),
      MixedAndUnits: workbookItemKey("m4b", 0, "40"),
    };
    const edits: { name: string; ownSheet: string; override: Overrides }[] = [
      { name: "Budget!C3 (76->80)", ownSheet: "Budget", override: { budgetC3: "80" } },
      {
        name: "Budget!A2 (Revenue->Turnover)",
        ownSheet: "Budget",
        override: { budgetA2: "Turnover" },
      },
      { name: "Actual!B2 (110->100)", ownSheet: "Actual", override: { actualB2: "100" } },
      { name: "Indented!D4 (450->485)", ownSheet: "Indented", override: { indentedD4: "485" } },
      { name: "Indented!C7 (115->124)", ownSheet: "Indented", override: { indentedC7: "124" } },
      { name: "NoHeader!C1 (165->150)", ownSheet: "NoHeader", override: { noHeaderC1: "150" } },
      {
        name: "MixedAndUnits!C2 (110->120)",
        ownSheet: "MixedAndUnits",
        override: { mixedC2: "120" },
      },
      { name: "MixedAndUnits!D4 (£k->£m)", ownSheet: "MixedAndUnits", override: { mixedD4: "£m" } },
    ];
    for (const edit of edits) {
      const after = resolveWorkbookBasis(buildProofA(edit.override), undefined, new Set());
      for (const [sheet, key] of Object.entries(sheetCheckKeys)) {
        if (sheet === edit.ownSheet) continue;
        expect(after.items.get(key)?.basisHash, `${edit.name} -> ${sheet}`).toBe(
          base.items.get(key)?.basisHash,
        );
      }
    }
  });

  test("residual gap: unit prose embedded inside a numeric data row without a unit-label cell does not frame other sheets", () => {
    const build = (prose: string): WorkbookTableInput[] => [
      {
        caption: "Notes",
        headings: [],
        rows: [
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [mkCell("g1", "Note 2"), mkCell("g2", prose), mkCell("g3", "120", true)],
          },
        ],
      },
      plTable(2),
    ];
    const base = resolveWorkbookBasis(build("Revenue (in £ thousands)"), undefined, new Set());
    const after = resolveWorkbookBasis(build("Revenue (in £ millions)"), undefined, new Set());
    expect(after.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash).toBe(
      base.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash,
    );
  });

  test("deleted imported Cover table is not resurrected from storedSheets, while unimported Cover sheet is kept", () => {
    const storedSheets: Record<string, string> = {
      "1": 'Sheet "Cover"\nRow 1: Units | £ thousands',
      "2": 'Sheet "UnimportedNotes"\nRow 1: Prepared under IFRS',
      "3": 'Sheet "P&L"\nRow 1: Item | FY25\nRow 2: Revenue | 120',
    };
    const coverTable: WorkbookTableInput = {
      caption: "Cover",
      headings: [],
      rows: [
        {
          excelRow: 1,
          sheetPage: 1,
          isHeader: false,
          cells: [mkCell("cov-a1", "Units"), mkCell("cov-b1", "£ thousands")],
        },
      ],
    };
    const pl = plTable(3);
    // Page 1 (Cover) and Page 3 (P&L) were imported into the Note; Page 2 (UnimportedNotes) was not.
    const importedPages = new Set(["1", "3"]);

    const withCover = resolveWorkbookBasis(
      [coverTable, pl],
      storedSheets,
      new Set(),
      importedPages,
    );
    const withCoverDeleted = resolveWorkbookBasis([pl], storedSheets, new Set(), importedPages);

    const beforeCtx = withCover.items.get(workbookItemKey("pl-b2", 0, "120"))?.context ?? "";
    const afterCtx = withCoverDeleted.items.get(workbookItemKey("pl-b2", 0, "120"))?.context ?? "";
    expect(beforeCtx).toContain("£ thousands");
    expect(beforeCtx).toContain("Prepared under IFRS");
    // Deleted imported Cover table is NOT resurrected from storedSheets["1"]!
    expect(afterCtx).not.toContain("£ thousands");
    // Truly unimported Cover/Notes sheet (page "2") IS kept!
    expect(afterCtx).toContain("Prepared under IFRS");
    expect(withCoverDeleted.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash).not.toBe(
      withCover.items.get(workbookItemKey("pl-b2", 0, "120"))?.basisHash,
    );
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

  // protects=every framing row in resolveWorkbookBasis is also given in liveWorkbookSheets and vice versa across 50/500/5000 rows with unit line first/middle/last, while keeping general preview bounded (#3974); fails_when=a framing row past the 8,000-char preview cut appears in mark standing but not in live sheet text or vice versa, or non-framing rows past the cut bloat the preview
  test("parity between liveWorkbookSheets and resolveWorkbookBasis for 50, 500 and 5,000 rows with unit line first, middle and last (#3974)", () => {
    const MAX_PREVIEW_CHARS = 8_000;
    const mkCell = (id: string, text: string, isTyped = false, cellRef?: string) => ({
      blockId: id,
      ...(cellRef && { cellRef }),
      text,
      isFormula: false,
      isTyped,
      sentences: text ? [{ blockId: id, occurrence: 0, text }] : [],
    });

    const buildSheet = (totalRows: number, unitPos: "first" | "middle" | "last") => {
      const unitRow =
        unitPos === "first" ? 2 : unitPos === "middle" ? Math.floor(totalRows / 2) : totalRows;
      const rows: WorkbookRowInput[] = [];
      const rawLines: string[] = [];
      const headerRow = {
        excelRow: 1,
        sheetPage: 1,
        isHeader: true,
        cells: [mkCell("r1a", "Line item"), mkCell("r1b", "Amount")],
      };
      rows.push(headerRow);
      rawLines.push("Row 1: Line item | Amount");

      for (let r = 2; r <= totalRows; r++) {
        if (r === unitRow) {
          rows.push({
            excelRow: r,
            sheetPage: 1,
            isHeader: false,
            cells: [
              mkCell(`r${r}a`, "Units", false, `PL!A${r}`),
              mkCell(`r${r}b`, "£ thousands", false, `PL!B${r}`),
            ],
          });
          rawLines.push(`Row ${r}: Units | £ thousands`);
        } else {
          const label = `Operating expense line item number ${String(r).padStart(4, "0")} (${"x".repeat(25)})`;
          const val = String(10_000 + r);
          rows.push({
            excelRow: r,
            sheetPage: 1,
            isHeader: false,
            cells: [
              mkCell(`r${r}a`, label, false, `PL!A${r}`),
              mkCell(`r${r}b`, val, true, `PL!B${r}`),
            ],
          });
          rawLines.push(`Row ${r}: ${label} | ${val}`);
        }
      }

      // Build the exact 8,000-char capped stored preview that `sheetText` produces at import time.
      const header = 'Sheet "PL":';
      const previewLines = [header];
      let size = header.length;
      for (const line of rawLines) {
        if (size + line.length + 1 > MAX_PREVIEW_CHARS) {
          previewLines.push(`… (${rawLines.length - (previewLines.length - 1)} more rows omitted)`);
          break;
        }
        previewLines.push(line);
        size += line.length + 1;
      }
      const storedSheets = { "1": previewLines.join("\n") };
      const tables: WorkbookTableInput[] = [
        { caption: "PL", headings: ["Line item", "Amount"], rows },
      ];
      return { tables, storedSheets, unitRow };
    };

    for (const totalRows of [50, 500, 5_000] as const) {
      for (const unitPos of ["first", "middle", "last"] as const) {
        const { tables, storedSheets, unitRow } = buildSheet(totalRows, unitPos);
        const imported = new Set(["1"]);
        const live = liveWorkbookSheets(tables, storedSheets, imported);
        const resolvedSheets = resolveWorkbookSheets(tables, storedSheets, imported);
        const basis = resolveWorkbookBasis(tables, storedSheets, new Set(), imported);

        const sampleDataRow = unitRow === 2 ? 3 : 2;
        const sampleItem = basis.items.get(
          workbookItemKey(`r${sampleDataRow}b`, 0, String(10_000 + sampleDataRow)),
        );
        expect(sampleItem).toBeDefined();
        const basisContext = sampleItem?.context ?? "";
        const liveText = live?.["1"] ?? "";
        const framingLines = resolvedSheets?.["1"]?.framingLines ?? [];

        // Extract every `Row N: ...` framing line from the mark's basis context.
        const basisFramingRows = basisContext.split("\n").filter((line) => /^Row \d+: /.test(line));
        expect(framingLines).toEqual(basisFramingRows);

        // Every framing row in mark standing MUST be in what the AI is given (`liveText`),
        // and every line under WORKBOOK_FRAMING_HEADING in `liveText` MUST be in mark standing.
        for (const line of basisFramingRows) {
          expect(liveText).toContain(line);
        }
        const headingIdx = liveText.indexOf(WORKBOOK_FRAMING_HEADING);
        if (headingIdx >= 0) {
          const appendedLines = liveText
            .slice(headingIdx + WORKBOOK_FRAMING_HEADING.length)
            .split("\n")
            .filter(Boolean);
          for (const line of appendedLines) {
            expect(basisFramingRows).toContain(line);
          }
        }
        // End-to-end `packWorkbookSheets` parity: every framing row reaches the packed output.
        const framingText = resolvedSheets?.["1"]?.framingText ?? "";
        const packed = packWorkbookSheets({
          sheets: [liveText],
          framingSheets: framingText ? [framingText] : [],
          from: undefined,
          buildResult: (partSheets, sheetsNext) => ({
            how: "Judge.",
            sheets: partSheets,
            ...(sheetsNext !== undefined && { sheetsNext }),
          }),
        });
        const packedText = asStored(packed.sheets);
        for (const line of basisFramingRows) {
          expect(packedText).toContain(line);
        }
        const unitLine = `Row ${unitRow}: Units | £ thousands`;
        expect(liveText).toContain('Sheet "PL":');
        expect(liveText).toContain(unitLine);
        expect(basisContext).toContain(unitLine);

        // General preview stays bounded: for 500 and 5,000 rows, non-framing rows past the cut
        // are omitted while the past-cut unit line is still delivered under WORKBOOK_FRAMING_HEADING.
        if (totalRows >= 500) {
          expect(liveText).toContain("more rows omitted");
          expect(liveText.length).toBeLessThanOrEqual(MAX_PREVIEW_CHARS + 500);
          const omittedDataRow = unitRow === totalRows ? totalRows - 1 : totalRows;
          expect(liveText).not.toContain(`Row ${omittedDataRow}:`);
          if (unitPos !== "first") {
            expect(liveText).toContain(WORKBOOK_FRAMING_HEADING);
          }
        }
      }
    }
  });

  // protects=a row deleted from an imported sheet is not sent while a row merely omitted by the 8,000-char preview is sent (#3974); fails_when=deleted imported framing row leaks from stored preview or preview-omitted live framing row is dropped
  test("deleted imported framing row is not sent, while preview-omitted live framing row is sent (#3974)", () => {
    const mkCell = (id: string, text: string, isTyped = false) => ({
      blockId: id,
      text,
      isFormula: false,
      isTyped,
      sentences: text ? [{ blockId: id, occurrence: 0, text }] : [],
    });

    const rows: WorkbookTableInput["rows"] = [
      {
        excelRow: 1,
        sheetPage: 1,
        isHeader: true,
        cells: [mkCell("r1a", "Item"), mkCell("r1b", "Amount")],
      },
      // Row 2 ("Units | £ millions") was in stored preview, then DELETED from the live table!
      // Rows 3..250 are data rows.
      ...Array.from({ length: 248 }, (_, index) => {
        const r = index + 3;
        return {
          excelRow: r,
          sheetPage: 1,
          isHeader: false,
          cells: [
            mkCell(`r${r}a`, `Line item ${r} ${"z".repeat(45)}`),
            mkCell(`r${r}b`, String(r), true),
          ],
        };
      }),
      // Row 251 ("Units | £ thousands") is LIVE in the table but omitted by the 8,000-char preview!
      {
        excelRow: 251,
        sheetPage: 1,
        isHeader: false,
        cells: [mkCell("r251a", "Units"), mkCell("r251b", "£ thousands")],
      },
    ];

    const storedSheets = {
      "1": [
        'Sheet "PL":',
        "Row 1: Item | Amount",
        "Row 2: Units | £ millions",
        `Row 3: Line item 3 ${"z".repeat(45)} | 3`,
        "… (248 more rows omitted)",
      ].join("\n"),
    };
    const tables: WorkbookTableInput[] = [{ caption: "PL", headings: ["Item", "Amount"], rows }];
    const imported = new Set(["1"]);

    const live = liveWorkbookSheets(tables, storedSheets, imported);
    const basis = resolveWorkbookBasis(tables, storedSheets, new Set(), imported);
    const row3Context = basis.items.get(workbookItemKey("r3b", 0, "3"))?.context ?? "";

    // Deleted imported Row 2 is absent from both live sheet text and mark standing.
    expect(live?.["1"]).not.toContain("£ millions");
    expect(row3Context).not.toContain("£ millions");

    // Preview-omitted live Row 251 IS present in both live sheet text and mark standing.
    expect(live?.["1"]).toContain(WORKBOOK_FRAMING_HEADING);
    expect(live?.["1"]).toContain("Row 251: Units | £ thousands");
    expect(row3Context).toContain("Row 251: Units | £ thousands");

    // Deleting live Row 251 too removes it from both.
    const tablesWithout251: WorkbookTableInput[] = [
      { caption: "PL", headings: ["Item", "Amount"], rows: rows.slice(0, -1) },
    ];
    const liveAfterDelete = liveWorkbookSheets(tablesWithout251, storedSheets, imported);
    const basisAfterDelete = resolveWorkbookBasis(
      tablesWithout251,
      storedSheets,
      new Set(),
      imported,
    );
    expect(liveAfterDelete?.["1"]).not.toContain("£ thousands");
    expect(basisAfterDelete.items.get(workbookItemKey("r3b", 0, "3"))?.context ?? "").not.toContain(
      "£ thousands",
    );
  });

  // protects=preamble rows above header (Item 4), unit-suffixed figures 1.2亿元/4.5bn/25bp (Item 5), second table on a sheet parity (Blocker 1), and single WORKBOOK_FRAMING_HEADING (Item 7.1) (#3974); fails_when=preamble rows are dropped, 1.2亿元/4.5bn/25bp frame other rows, second-table framing is missing from first table's basis, or WORKBOOK_FRAMING_HEADING is emitted twice
  test("preamble rows, unit-suffixed figures (1.2亿元, 4.5bn, 25bp), second-table parity, and no duplicate framing heading (#3974)", () => {
    // Item 5: unit-suffixed figures are recognized as figures (not framing rows).
    expect(isWorkbookTextFigure("1.2亿元")).toBe(true);
    expect(isWorkbookTextFigure("4.5bn")).toBe(true);
    expect(isWorkbookTextFigure("25bp")).toBe(true);

    const mkCell = (id: string, text: string, isTyped = false) => ({
      blockId: id,
      text,
      isFormula: false,
      isTyped,
      sentences: text ? [{ blockId: id, occurrence: 0, text }] : [],
    });

    // Item 4: preamble rows above the header row are framing whatever they hold.
    const preambleTables: WorkbookTableInput[] = [
      {
        caption: "PL",
        headings: ["Line item", "FY24"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: false,
            cells: [mkCell("p1a", "Figures ×"), mkCell("p1b", "1,000", true)],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [mkCell("p2a", "Rounded to"), mkCell("p2b", "1,000", true)],
          },
          {
            excelRow: 3,
            sheetPage: 1,
            isHeader: true,
            cells: [mkCell("p3a", "Line item"), mkCell("p3b", "FY24")],
          },
          {
            excelRow: 4,
            sheetPage: 1,
            isHeader: false,
            cells: [mkCell("p4a", "营业收入"), mkCell("p4b", "1.2亿元")],
          },
          {
            excelRow: 5,
            sheetPage: 1,
            isHeader: false,
            cells: [mkCell("p5a", "Revenue"), mkCell("p5b", "4.5bn")],
          },
          {
            excelRow: 6,
            sheetPage: 1,
            isHeader: false,
            cells: [mkCell("p6a", "Spread"), mkCell("p6b", "25bp")],
          },
        ],
      },
    ];
    const preambleStored = { "1": 'Sheet "PL":\nRow 3: Line item | FY24\n… (5 more rows omitted)' };
    const preambleBasis = resolveWorkbookBasis(
      preambleTables,
      preambleStored,
      new Set(),
      new Set(["1"]),
    );
    const preambleLive = liveWorkbookSheets(preambleTables, preambleStored, new Set(["1"]));
    const revCtx = preambleBasis.items.get(workbookItemKey("p5b", 0, "4.5bn"))?.context ?? "";
    expect(revCtx).toContain("Row 1: Figures × | 1,000");
    expect(revCtx).toContain("Row 2: Rounded to | 1,000");
    expect(revCtx).not.toContain("Row 4: 营业收入 | 1.2亿元");
    expect(revCtx).not.toContain("Row 6: Spread | 25bp");
    expect(preambleLive?.["1"]).toContain("Row 1: Figures × | 1,000");
    expect(preambleLive?.["1"]).toContain("Row 2: Rounded to | 1,000");

    // Blocker 1.2: second table on the same sheet is in BOTH first table's mark basis AND liveSheetText.
    const twoTableSheet: WorkbookTableInput[] = [
      {
        caption: "Summary",
        headings: ["Line item", "Unit", "FY24"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: true,
            cells: [mkCell("t1h1", "Line item"), mkCell("t1h2", "Unit"), mkCell("t1h3", "FY24")],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              mkCell("t1r2a", "Revenue"),
              mkCell("t1r2b", "£k"),
              mkCell("t1r2c", "45000", true),
            ],
          },
        ],
      },
      {
        caption: "Footnotes",
        headings: ["Note", "Detail"],
        rows: [
          {
            excelRow: 10,
            sheetPage: 1,
            isHeader: true,
            cells: [mkCell("t2h1", "Note"), mkCell("t2h2", "Detail")],
          },
          {
            excelRow: 11,
            sheetPage: 1,
            isHeader: false,
            cells: [mkCell("t2r11a", "Units"), mkCell("t2r11b", "All figures in £ thousands")],
          },
        ],
      },
    ];
    const twoStored = {
      "1": 'Sheet "Summary":\nRow 1: Line item | Unit | FY24\nRow 2: Revenue | £k | 45000\n… (2 more rows omitted)',
    };
    const twoBasis = resolveWorkbookBasis(twoTableSheet, twoStored, new Set(), new Set(["1"]));
    const twoLive = liveWorkbookSheets(twoTableSheet, twoStored, new Set(["1"]));
    const revItem = twoBasis.items.get(workbookItemKey("t1r2c", 0, "45000"));
    expect(revItem?.context).toContain("Row 11: Units | All figures in £ thousands");
    expect(revItem?.rowText).toBe("Summary\nRow 2: Line item: Revenue | Unit: £k | FY24: 45000");
    expect(twoLive?.["1"]).toContain("Row 11: Units | All figures in £ thousands");

    // Item 7.1: never emits a second WORKBOOK_FRAMING_HEADING when stored text already has one.
    const alreadyHeadedStored = {
      "1": [
        'Sheet "Summary":',
        "Row 1: Line item | Unit | FY24",
        "… (2 more rows omitted)",
        WORKBOOK_FRAMING_HEADING,
        "Row 10: Note | Detail",
      ].join("\n"),
    };
    const noDupLive =
      liveWorkbookSheets(twoTableSheet, alreadyHeadedStored, new Set(["1"]))?.["1"] ?? "";
    expect(noDupLive.split(WORKBOOK_FRAMING_HEADING)).toHaveLength(2);
    expect(noDupLive).toContain("Row 11: Units | All figures in £ thousands");
  });

  test("O(1) per-item memory and time on 5,000-row × 4,000-item sheet (#3974)", () => {
    const buildSheet = (totalRows: number) => {
      const numericRows = Math.round(totalRows * 0.8);
      const sheetRows: WorkbookRowInput[] = [
        {
          excelRow: 1,
          sheetPage: 1,
          isHeader: true,
          cells: [mkCell("h1", "Item"), mkCell("h2", "FY25")],
        },
      ];
      for (let r = 2; r <= numericRows + 1; r++) {
        sheetRows.push({
          excelRow: r,
          sheetPage: 1,
          isHeader: false,
          cells: [mkCell(`a${r}`, `Metric ${r}`), mkCell(`b${r}`, String(10_000 + r), true)],
        });
      }
      for (let r = numericRows + 2; r <= totalRows; r++) {
        sheetRows.push({
          excelRow: r,
          sheetPage: 1,
          isHeader: false,
          cells: [
            mkCell(`a${r}`, `Commentary ${r}`),
            mkCell(`b${r}`, `Note text ${"x".repeat(70)}`),
          ],
        });
      }
      const tables: WorkbookTableInput[] = [
        { caption: "Big", headings: ["Item", "FY25"], rows: sheetRows },
      ];
      const stored = {
        "1": `Sheet "Big":\nRow 1: Item | FY25\n… (${totalRows - 1} more rows omitted)`,
      };
      return { tables, stored };
    };

    const big = buildSheet(5_000);
    const small = buildSheet(1_000);

    const heapBefore = process.memoryUsage().heapUsed;
    const basis = resolveWorkbookBasis(big.tables, big.stored, new Set(), new Set(["1"]));
    const sheets = resolveWorkbookSheets(big.tables, big.stored, new Set(["1"]));
    const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);

    expect(basis.items.size).toBeGreaterThanOrEqual(4_000);
    expect(sheets?.["1"]?.class2Lines.length).toBe(999);
    // Memory bound stays below 150 MB (vs OOM at >2 GB previously).
    expect(heapDeltaMb).toBeLessThan(150);

    const timeSheet = (input: ReturnType<typeof buildSheet>, reps: number) => {
      const t0 = performance.now();
      for (let i = 0; i < reps; i += 1) {
        resolveWorkbookBasis(input.tables, input.stored, new Set(), new Set(["1"]));
        resolveWorkbookSheets(input.tables, input.stored, new Set(["1"]));
      }
      return performance.now() - t0;
    };
    // Warm up JIT, then compare five 1,000-row sheets (5,000 rows) against one 5,000-row sheet, best of three.
    timeSheet(small, 1);
    const smallSamples: number[] = [];
    const bigSamples: number[] = [];
    for (let r = 0; r < 3; r += 1) {
      smallSamples.push(timeSheet(small, 5));
      bigSamples.push(timeSheet(big, 1));
    }
    // Same 5,000 total rows: linear O(N) stays near 1×; O(N²) scales ~5×.
    expect(Math.min(...bigSamples)).toBeLessThan(Math.min(...smallSamples) * 2.5);
  });

  test("strict basis-vs-delivered invariant across full previews, fallback, parts, and capped modes × {50, 500, 5000} rows + second table (#3974)", () => {
    for (const count of [50, 500, 5_000]) {
      const notesRows: WorkbookRowInput[] = [
        {
          excelRow: 1,
          sheetPage: 1,
          isHeader: true,
          cells: [mkCell(`n-${count}-h1`, "Note"), mkCell(`n-${count}-h2`, "Detail")],
        },
        ...Array.from({ length: count }, (_, idx) => ({
          excelRow: idx + 2,
          sheetPage: 1,
          isHeader: false,
          cells: [
            mkCell(`n-${count}-a${idx}`, `Note ${idx + 1}`),
            mkCell(`n-${count}-b${idx}`, `Detail ${idx + 1} ${"d".repeat(75)}`),
          ],
        })),
        {
          excelRow: count + 2,
          sheetPage: 1,
          isHeader: false,
          cells: [mkCell(`n-${count}-ua`, "Units"), mkCell(`n-${count}-ub`, "£ thousands")],
        },
      ];
      const plTables: WorkbookTableInput[] = [
        { caption: "Notes", headings: ["Note", "Detail"], rows: notesRows },
        {
          caption: "PL",
          headings: ["Item", "Unit", "FY25"],
          rows: [
            {
              excelRow: 1,
              sheetPage: 2,
              isHeader: true,
              cells: [
                mkCell(`p-${count}-h1`, "Item"),
                mkCell(`p-${count}-h2`, "Unit"),
                mkCell(`p-${count}-h3`, "FY25"),
              ],
            },
            {
              excelRow: 2,
              sheetPage: 2,
              isHeader: false,
              cells: [
                mkCell(`p-${count}-a2`, "Revenue"),
                mkCell(`p-${count}-b2`, "£k"),
                mkCell(`p-${count}-c2`, "120", true),
              ],
            },
          ],
        },
        {
          caption: "PL Footnotes",
          headings: ["Key", "Value"],
          rows: [
            {
              excelRow: 10,
              sheetPage: 2,
              isHeader: true,
              cells: [mkCell(`f-${count}-h1`, "Key"), mkCell(`f-${count}-h2`, "Value")],
            },
            {
              excelRow: 11,
              sheetPage: 2,
              isHeader: false,
              cells: [mkCell(`f-${count}-a11`, "Basis"), mkCell(`f-${count}-b11`, "Audited IFRS")],
            },
          ],
        },
      ];
      const stored = {
        "1": `Sheet "Notes":\nRow 1: Note | Detail\n… (${count + 1} more rows omitted)`,
        "2": 'Sheet "PL":\nRow 1: Item | Unit | FY25\nRow 2: Revenue | £k | 120\n… (2 more rows omitted)',
      };
      const imported = new Set(["1", "2"]);
      const basis = resolveWorkbookBasis(plTables, stored, new Set(), imported);
      const resolved = resolveWorkbookSheets(plTables, stored, imported);
      if (!resolved) throw new Error("Missing resolved sheets.");

      const sheets = [resolved["1"]?.text ?? "", resolved["2"]?.text ?? ""];
      const framingSheets = [resolved["1"]?.framingText ?? "", resolved["2"]?.framingText ?? ""];
      const plan = buildSheetFramingPlan(
        [resolved["1"], resolved["2"]].flatMap((s) =>
          s
            ? [{ headerLine: s.headerLine, class1Lines: s.class1Lines, class2Lines: s.class2Lines }]
            : [],
        ),
        ["PL"],
      );

      // Collect everything automatically delivered across parts (stops at plan.autoEnd).
      const deliveredParts: string[] = [];
      let cursor: number | undefined;
      for (let step = 0; step < 20; step++) {
        const packed = packWorkbookSheets({
          sheets,
          framingSheets,
          plan,
          from: cursor,
          buildResult: (partSheets, sheetsNext) => ({
            sheets: partSheets,
            ...(sheetsNext !== undefined && { sheetsNext }),
          }),
        });
        deliveredParts.push(...packed.sheets);
        cursor = packed.sheetsNext;
        if (cursor === undefined) break;
      }
      const deliveredText = asStored(deliveredParts);

      const revItem = basis.items.get(workbookItemKey(`p-${count}-c2`, 0, "120"));
      expect(revItem?.rowText).toBe("PL\nRow 2: Item: Revenue | Unit: £k | FY25: 120");
      const basisContext = revItem?.context ?? "";

      // Every Class 1 line + second table framing on PL is in BOTH basis and delivered output.
      expect(basisContext).toContain(`Row ${count + 2}: Units | £ thousands`);
      expect(deliveredText).toContain(`Row ${count + 2}: Units | £ thousands`);
      expect(basisContext).toContain("Row 11: Basis | Audited IFRS");
      expect(deliveredText).toContain("Row 11: Basis | Audited IFRS");

      if (count === 5_000) {
        // Capped mode: last Notes commentary row (past 4-part cap) is in NEITHER delivered NOR basis!
        const omittedLine = `Row ${count + 1}: Note ${count} | Detail ${count} ${"d".repeat(75)}`;
        expect(plan.omittedCrossSheet).toHaveLength(1);
        expect(deliveredText).not.toContain(omittedLine);
        expect(basisContext).not.toContain(omittedLine);

        // Editing an omitted cross-sheet Class 2 row invalidates 0 marks on PL!
        const editedNotesRows = notesRows.map((row) =>
          row.excelRow === count + 1
            ? {
                ...row,
                cells: [
                  mkCell(`n-${count}-a${count - 1}`, `Note ${count}`),
                  mkCell(`n-${count}-b${count - 1}`, `EDITED ${count} ${"e".repeat(75)}`),
                ],
              }
            : row,
        );
        const [notesTable, ...restTables] = plTables;
        if (!notesTable) throw new Error("Missing Notes table.");
        const editedBasis = resolveWorkbookBasis(
          [{ ...notesTable, rows: editedNotesRows }, ...restTables],
          stored,
          new Set(),
          imported,
        );
        expect(editedBasis.items.get(workbookItemKey(`p-${count}-c2`, 0, "120"))?.basisHash).toBe(
          revItem?.basisHash,
        );
      }
    }

    // Item 4 + Item 5: table caption included in rowText; >400-char cell containing "excl. VAT" /
    // "restated" survives intact inside the 4,000-byte row budget; >4,000-byte row shows visible cut mark!
    const mediumColTable: WorkbookTableInput[] = [
      {
        caption: "All figures in £ thousands (unaudited)",
        headings: ["Description", "FY25", "Unit"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: true,
            cells: [mkCell("mh1", "Description"), mkCell("mh2", "FY25"), mkCell("mh3", "Unit")],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              mkCell("ma2", `${"a".repeat(600)} excl. VAT (restated)`),
              mkCell("mb2", "45000", true),
              mkCell("mc2", "£k"),
            ],
          },
        ],
      },
    ];
    const medBasis = resolveWorkbookBasis(mediumColTable, undefined, new Set());
    const medItem = medBasis.items.get(workbookItemKey("mb2", 0, "45000"));
    expect(medItem?.rowText).toContain("All figures in £ thousands (unaudited)");
    expect(medItem?.rowText).toContain("excl. VAT (restated)");
    expect(medItem?.rowText).toContain("Unit: £k");
    expect(medItem?.rowText).not.toContain("… [truncated]");

    const over4kTable: WorkbookTableInput[] = [
      {
        caption: "Wide",
        headings: ["Description", "FY25", "Unit"],
        rows: [
          {
            excelRow: 1,
            sheetPage: 1,
            isHeader: true,
            cells: [mkCell("wh1", "Description"), mkCell("wh2", "FY25"), mkCell("wh3", "Unit")],
          },
          {
            excelRow: 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              mkCell("wa2", `Long description ${"z".repeat(4_500)}`),
              mkCell("wb2", "45000", true),
              mkCell("wc2", "£k"),
            ],
          },
        ],
      },
    ];
    const wideBasis = resolveWorkbookBasis(over4kTable, undefined, new Set());
    const wideItem = wideBasis.items.get(workbookItemKey("wb2", 0, "45000"));
    expect(wideItem?.rowText).toContain("… [truncated]");
    expect(new TextEncoder().encode(wideItem?.rowText ?? "").length).toBeLessThanOrEqual(4_000);

    // Non-first-row header with no unit word survives workbookFramingSheets even after an earlier
    // sheet exhausts the 96,000-byte Class 2 budget (#3974).
    const heavyNotes: WorkbookTableInput = {
      caption: "Notes",
      headings: ["Note", "Detail"],
      rows: [
        {
          excelRow: 1,
          sheetPage: 1,
          isHeader: true,
          cells: [mkCell("hn-h1", "Note"), mkCell("hn-h2", "Detail")],
        },
        ...Array.from({ length: 1_500 }, (_, i) => ({
          excelRow: i + 2,
          sheetPage: 1,
          isHeader: false,
          cells: [
            mkCell(`hn-a${i}`, `Note ${i + 1}`),
            mkCell(`hn-b${i}`, `Commentary ${i + 1} ${"n".repeat(75)}`),
          ],
        })),
      ],
    };
    const preambleHeaderSheet: WorkbookTableInput = {
      caption: "Schedule",
      headings: ["Line item", "FY24"],
      rows: [
        {
          excelRow: 1,
          sheetPage: 2,
          isHeader: false,
          cells: [mkCell("ph-p1", "Board pack draft")],
        },
        {
          excelRow: 2,
          sheetPage: 2,
          isHeader: false,
          cells: [mkCell("ph-p2", "Internal review")],
        },
        {
          excelRow: 3,
          sheetPage: 2,
          isHeader: true,
          cells: [mkCell("ph-h1", "Line item"), mkCell("ph-h2", "FY24")],
        },
        {
          excelRow: 4,
          sheetPage: 2,
          isHeader: false,
          cells: [mkCell("ph-a4", "Revenue"), mkCell("ph-b4", "120", true)],
        },
      ],
    };
    const boundedFraming = workbookFramingSheets(
      [heavyNotes, preambleHeaderSheet],
      {
        "1": 'Sheet "Notes":\nRow 1: Note | Detail\n… (1500 more rows omitted)',
        "2": 'Sheet "Schedule":\nRow 1: Board pack draft\nRow 2: Internal review\nRow 3: Line item | FY24\nRow 4: Revenue | 120',
      },
      new Set(["1", "2"]),
    );
    expect(boundedFraming?.["2"]).toContain("Row 3: Line item | FY24");
  });
});

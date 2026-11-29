import { describe, expect, test } from "vitest";
import {
  formatWorkbookColumnHeading,
  isOnlyWorkedOutRow,
  isWorkbookClaimCell,
  isWorkbookClaimRow,
  isWorkbookSectionRow,
  isWorkbookTextFigure,
  type WorkbookRowCell,
  workbookCellClaim,
  workbookCellRowNumber,
  workbookRowLabel,
  workbookSkipKey,
} from "../../src/shared/workbookTable";

const textCell = (text: string): WorkbookRowCell => ({ text, isFormula: false, isTyped: false });
const typedCell = (text: string): WorkbookRowCell => ({ text, isFormula: false, isTyped: true });
const formulaCell = (text: string): WorkbookRowCell => ({ text, isFormula: true, isTyped: false });

describe("workbookTable shared rules (#3920)", () => {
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

  test("emits col-A text cells and formula cells on mixed rows while excluding section/formula-only rows and punctuation-only cells", () => {
    const findings = [textCell("Supplier holds ISO 27001 certification"), textCell("Audit p.4")];
    expect(isWorkbookClaimRow(findings)).toBe(true);
    expect(isWorkbookClaimCell(findings, 0)).toBe(true);
    expect(isWorkbookClaimCell(findings, 1)).toBe(true);

    const mixed = [textCell("Revenue"), typedCell("100"), formulaCell("110")];
    expect(isWorkbookClaimCell(mixed, 0)).toBe(true);
    expect(isWorkbookClaimCell(mixed, 1)).toBe(true);
    expect(isWorkbookClaimCell(mixed, 2)).toBe(true);

    const dash = [textCell("Revenue"), textCell("—")];
    expect(isWorkbookClaimCell(dash, 0)).toBe(true);
    expect(isWorkbookClaimCell(dash, 1)).toBe(false);

    const totalOnly = [textCell("Total"), formulaCell("500")];
    expect(isWorkbookClaimRow(totalOnly)).toBe(false);
    expect(isWorkbookClaimCell(totalOnly, 0)).toBe(false);
    expect(isWorkbookClaimCell(totalOnly, 1)).toBe(false);

    const section = [textCell("Expenses:"), textCell("")];
    expect(isWorkbookClaimRow(section)).toBe(false);
    expect(isWorkbookClaimCell(section, 0)).toBe(false);
  });

  test("reads row label from the first non-empty text cell to the left", () => {
    // Indented P&L: empty col A, label in col B, figure in col C.
    const indented = [textCell(""), textCell("Cost of sales"), typedCell("110")];
    expect(workbookRowLabel(indented, 0)).toBe("");
    expect(workbookRowLabel(indented, 1)).toBe("");
    expect(workbookRowLabel(indented, 2)).toBe("Cost of sales");

    // Numbered rows: typed row number in col A, text label in col B, figure in col C.
    const numbered = [typedCell("1"), textCell("Lease agreement"), typedCell("14000")];
    expect(workbookRowLabel(numbered, 1)).toBe("");
    expect(workbookRowLabel(numbered, 2)).toBe("Lease agreement");

    // Multi-column text table: leftmost text cell is the row label.
    const terms = [textCell("Liability cap"), textCell("Clause 12.1"), textCell("GBP 500,000")];
    expect(workbookRowLabel(terms, 0)).toBe("");
    expect(workbookRowLabel(terms, 1)).toBe("Liability cap");
    expect(workbookRowLabel(terms, 2)).toBe("Liability cap");
  });

  test("formats claims, headings, text-figures, cell row numbers, and block/occurrence/text skip keys", () => {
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

    // Distinct by blockId, occurrence, and text.
    const a = workbookSkipKey("blk-budget-b2", 0, "100");
    const b = workbookSkipKey("blk-actual-b2", 0, "100");
    const c = workbookSkipKey("blk-budget-b2", 1, "100");
    const d = workbookSkipKey("blk-budget-b2", 0, "150");
    expect(new Set([a, b, c, d]).size).toBe(4);
  });
});

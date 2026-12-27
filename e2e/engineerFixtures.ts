/**
 * Generated engineering test files for Whole-task journey 8 (#332):
 * - Structural Specification (Word .docx, Rev A and Rev B with one changed limit)
 * - Bridge Design Standard BDS-204 (2-page PDF with clauses, units, and a table across two pages)
 * - Site Readings (Excel .xlsx with dates, units, one hidden sheet, and one SUM total)
 * - Site Inspection Notes (Word .docx with an embedded photo)
 */
import { WorkbookBuilder } from "../tests/helpers/financeWorkbooks";
import { buildPdf } from "../tests/helpers/pdf";
import { gradientPng } from "../tests/helpers/png";
import { paragraph, picture, table, wordFile } from "../tests/helpers/word";

/** Structural specification in Word with numbered clauses and a table of design limits. */
export function buildSpecificationDocx(bearingLimitKpa: number): Buffer {
  return wordFile({
    body: [
      paragraph("Harbour Crossing Pier Structural Specification", { style: "Heading1" }),
      paragraph("4. Concrete and Reinforcement", { style: "Heading2" }),
      paragraph(
        "Clause 4.1: Concrete compressive strength at 28 days shall be at least 40 MPa for pier columns.",
      ),
      paragraph("Clause 4.2: Minimum reinforcement cover in coastal exposure shall be 65 mm."),
      paragraph("5. Foundation Bearing", { style: "Heading2" }),
      paragraph(
        `Clause 5.1: Allowable bearing pressure on weathered granite shall not exceed ${bearingLimitKpa} kPa.`,
      ),
      paragraph("6. Settlement Limits", { style: "Heading2" }),
      paragraph(
        "Clause 6.2: Maximum differential settlement across adjacent piers shall not exceed 18 mm.",
      ),
      paragraph("Design Limit Summary", { style: "Heading2" }),
      table([
        ["Element", "Parameter", "Limit", "Clause"],
        ["Pier column", "Compressive strength", "40 MPa", "4.1"],
        ["Coastal pile", "Reinforcement cover", "65 mm", "4.2"],
        ["Footing base", "Allowable bearing pressure", `${bearingLimitKpa} kPa`, "5.1"],
        ["Adjacent piers", "Differential settlement", "18 mm", "6.2"],
      ]),
    ].join(""),
  });
}

/** Two-page engineering standard PDF with clauses, units, and one table spanning both pages. */
export function buildStandardPdf(): Uint8Array {
  return buildPdf(
    [
      {
        lines: [
          "Bridge Design Standard BDS-204",
          "Section 8.1 Thermal Expansion",
          "Thermal expansion coefficient for structural steel is 12 microstrain per degree Celsius.",
          "Table 8.2 Load Combination Factors",
          "Load Case | Factor | Clause",
          "Dead load | 1.35 | Clause 8.2.1",
          "Live traffic load | 1.50 | Clause 8.2.2",
        ],
      },
      {
        lines: [
          "Table 8.2 Load Combination Factors (continued)",
          "Wind load | 1.40 | Clause 8.2.3",
          "Thermal gradient | 1.20 | Clause 8.2.4",
          "Section 9.4 Scour Protection",
          "Riprap armour thickness around river piers shall be at least 900 mm.",
        ],
      },
    ],
    { info: { Title: "Bridge Design Standard BDS-204", Author: "Civil Standards Board" } },
  );
}

/** Site readings Excel workbook with dates, units, one hidden sheet, and one SUM total. */
export function buildSiteReadingsXlsx(): Buffer {
  const book = new WorkbookBuilder();
  book
    .sheet("Readings")
    .text("A1", "Location")
    .text("B1", "Date")
    .text("C1", "Parameter")
    .text("D1", "Reading")
    .text("E1", "Unit")
    .text("A2", "Borehole BH-04")
    .text("B2", "2026-09-14")
    .text("C2", "Pier settlement")
    .number("D2", 11.4)
    .text("E2", "mm")
    .text("A3", "Borehole BH-05")
    .text("B3", "2026-09-16")
    .text("C3", "Pier settlement")
    .number("D3", 12.6)
    .text("E3", "mm")
    .text("A4", "Combined piers")
    .text("B4", "2026-09-16")
    .text("C4", "Total settlement")
    .formula("D4", "SUM(D2:D3)", 24.0)
    .text("E4", "mm")
    .text("A5", "Core C-12")
    .text("B5", "2026-09-18")
    .text("C5", "Compressive strength")
    .number("D5", 44.2)
    .text("E5", "MPa");
  const hidden = book.sheet("Calibration Scratch");
  hidden.text("A1", "Internal gauge offset").number("B1", 999).text("C1", "mm");
  hidden.state = "hidden";
  return book.xlsx();
}

/** Site inspection notes in Word with an embedded inspection photo. */
export function buildSiteNotesDocx(): Buffer {
  return wordFile({
    body: [
      paragraph("Site Inspection Notes — Pier 2", { style: "Heading1" }),
      paragraph(
        "Pier 2 north face showed hairline shrinkage cracks under 0.2 mm width during the September 18 inspection.",
      ),
      paragraph("Field readings were verified with a calibrated digital dial gauge."),
      paragraph(picture("rIdImg1", "Pier 2 north face crack inspection photo")),
    ].join(""),
    media: {
      rIdImg1: { name: "media/image1.png", data: gradientPng(64, 40) },
    },
  });
}

const TOTAL_SETTLEMENT_WORKING = {
  inputs: [
    { name: "bh04", value: 11.4, sourceQuote: "11.4" },
    { name: "bh05", value: 12.6, sourceQuote: "12.6" },
  ],
  expression: "bh04 + bh05",
  figure: "24.0 mm",
};

const SHARED_SUPPORTED_TRUTH = [
  {
    match: "totals 24.0 mm",
    verdict: "supported",
    working: TOTAL_SETTLEMENT_WORKING,
  },
  {
    match: "Wind load factor under Clause 8.2.3 is 1.40.",
    verdict: "supported",
    sourceQuote: "Wind load | 1.40 | Clause 8.2.3",
  },
  {
    match: "11.4",
    verdict: "supported",
    sourceQuote: "11.4",
  },
  {
    match: "12.6",
    verdict: "supported",
    sourceQuote: "12.6",
  },
  {
    match: "Borehole BH-04",
    verdict: "supported",
    sourceQuote: "Borehole BH-04",
  },
  {
    match: "Borehole BH-05",
    verdict: "supported",
    sourceQuote: "Borehole BH-05",
  },
  {
    match: "1.35",
    verdict: "supported",
    sourceQuote: "Dead load | 1.35 | Clause 8.2.1",
  },
  {
    match: "1.40",
    verdict: "supported",
    sourceQuote: "Wind load | 1.40 | Clause 8.2.3",
  },
];

/** Scripted check verdicts for Step 4 (three planted mistakes + supported tables/working). */
export const ENGINEER_INITIAL_CHECK_TRUTH = [
  {
    match: "450 MPa",
    verdict: "contradicted",
    sourceQuote:
      "Clause 5.1: Allowable bearing pressure on weathered granite shall not exceed 450 kPa.",
    explanation: "Clause 5.1 limits bearing pressure to 450 kPa, not 450 MPa.",
    change: { replace: "450 MPa", with: "450 kPa" },
  },
  {
    match: "BH-09",
    verdict: "not found",
    explanation: "No Document records Borehole BH-09 or 88.5 mm drawdown.",
  },
  {
    match: "Under Section 8.1, riprap armour",
    verdict: "contradicted",
    sourceQuote: "Riprap armour thickness around river piers shall be at least 900 mm.",
    explanation: "Riprap armour thickness is in Section 9.4, not Section 8.1.",
    change: { replace: "Section 8.1", with: "Section 9.4" },
  },
  ...SHARED_SUPPORTED_TRUTH,
];

/** Scripted check verdicts for Step 5 after all three planted mistakes are fixed. */
export const ENGINEER_RECHECK_TRUTH = [
  {
    match: "450 kPa",
    verdict: "supported",
    sourceQuote:
      "Clause 5.1: Allowable bearing pressure on weathered granite shall not exceed 450 kPa.",
  },
  {
    match: "Under Section 9.4, riprap armour",
    verdict: "supported",
    sourceQuote: "Riprap armour thickness around river piers shall be at least 900 mm.",
  },
  {
    match: "Borehole BH-04 recorded pier settlement of 11.4 mm",
    verdict: "supported",
    sourceQuote: "11.4",
  },
  ...SHARED_SUPPORTED_TRUTH,
];

import { describe, expect, test } from "vitest";
import type {  UnreadFile } from "../../src/core";
import { unreadDocumentsNote } from "../../src/core/answers/prompt";







describe("unreadDocumentsNote", () => {
  const scan = (name: string): UnreadFile => ({
    id: name,
    name,
    reason: "scan",
    extension: null,
    documentId: name,
    pages: [],
  });

  test("is empty when nothing couldn't be read", () => {
    expect(unreadDocumentsNote([])).toBe("");
  });

  test("names up to five Documents, then counts the rest", () => {
    const note = unreadDocumentsNote(
      ["A.pdf", "B.pdf", "C.pdf", "D.pdf", "E.pdf", "F.pdf", "G.pdf"].map(scan),
    );

    expect(note).toContain(
      '"A.pdf" (a scan with no text), "B.pdf" (a scan with no text), "C.pdf" (a scan with no text), "D.pdf" (a scan with no text), "E.pdf" (a scan with no text), and 2 more.',
    );
    expect(note).not.toContain("F.pdf");
  });

  test("leaves out a workbook or PDF read in part: the rest of it gives Passages", () => {
    const note = unreadDocumentsNote([
      {
        ...scan("Budget 2026.xlsx"),
        reason: "parts",
        parts: { hiddenSheets: ["Q3 raw"], rowsCut: [], sheetsNotRead: [] },
      },
      {
        ...scan("Tariff schedule.pdf"),
        reason: "pages",
        pages: [2],
        partial: true,
      },
      scan("Scan.pdf"),
    ]);

    expect(note).toContain('"Scan.pdf" (a scan with no text)');
    expect(note).not.toContain("Budget 2026.xlsx");
    expect(note).not.toContain("Tariff schedule.pdf");
  });

  test("says why each couldn't be read, and which pages", () => {
    const note = unreadDocumentsNote([
      { ...scan("Pages.pdf"), reason: "pages", pages: [3, 7] },
      { ...scan("Whole.pdf"), reason: "pages", pages: [], forms: true },
      { ...scan("Locked.docx"), reason: "password" },
      { ...scan("Broken.pdf"), reason: "damaged" },
      { ...scan("Huge.docx"), reason: "too-large" },
    ]);

    expect(note).toContain('"Pages.pdf" (scanned pages 3, 7 weren\'t read)');
    expect(note).toContain('"Whole.pdf" (some page content couldn\'t be read)');
    expect(note).toContain("Values missing from its Passages are unknown");
    expect(note).toContain("[?] is IncarnaMind's unreadable-field status");
    expect(note).toContain('"Locked.docx" (password-protected)');
    expect(note).toContain('"Broken.pdf" (damaged or couldn\'t be opened)');
    expect(note).toContain('"Huge.docx" (too large to open)');
  });

  test("ordinary scanned pages do not get the PDF form marker explanation", () => {
    const note = unreadDocumentsNote([{ ...scan("Scan.pdf"), reason: "pages", pages: [2] }]);

    expect(note).toContain('"Scan.pdf" (scanned page 2 wasn\'t read)');
    expect(note).not.toContain("PDF form text");
    expect(note).not.toContain("unreadable-field status");
  });
});

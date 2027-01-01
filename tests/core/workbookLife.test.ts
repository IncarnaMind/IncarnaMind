/**
 * A workbook's whole life, end to end: seeded office workbooks added, read (including hidden
 * settings and charts), edited externally as Excel saves them, Citations rechecked, Note and Word
 * report checked against them before and after the change, and every app workbook export read back
 * through both the app's own reader and plain XML.
 *
 * WORKBOOK_LIFE="<first seed>:<count>" runs other seed ranges (default 1:12; Nightly runs 300).
 */
import { writeFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import type { CitationRecheck, RecheckResult } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  createSourceFolder,
  linkAndProcess,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { xlsxOf } from "../helpers/office";
import { walkWorkbookLife } from "../helpers/workbookLifeWalk";

const [FIRST = 1, COUNT = 12] = (process.env.WORKBOOK_LIFE ?? "1:12").split(":").map(Number);
if (!(FIRST >= 0 && COUNT > 0)) throw new Error('WORKBOOK_LIFE is "<first seed>:<count>"');
const seeds = Array.from({ length: COUNT }, (_, at) => FIRST + at);
const TIMEOUT = 60_000 + COUNT * 4_000;

const checked = (result: RecheckResult): CitationRecheck => {
  if ("keptInside" in result) throw new Error("Unexpected keptInside.");
  return result;
};

describe("workbook Citations stay on their named sheet across Excel edits", () => {
  test("reordering sheets keeps untouched Citations on their own sheets and never falsely matches a changed cell on another sheet", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const library = await createSourceFolder();
      const path = await writeSourceFile(
        library,
        "Model.xlsx",
        xlsxOf([
          {
            name: "Income",
            rows: [
              ["Item", "Amount"],
              ["North quay", 1200],
              ["Total", 100],
            ],
          },
          {
            name: "Summary",
            rows: [
              ["Metric", "Amount"],
              ["Fixed retainer", 5400],
              ["Total", 100],
            ],
          },
        ]),
      );
      const [doc] = await linkAndProcess(core, library);
      if (!doc) throw new Error("Missing doc.");
      const pages = (await core.readDocumentText(doc.id)).pages;
      const summaryPage = pages.find((p) => p.label?.sheet === "Summary");
      const incomePage = pages.find((p) => p.label?.sheet === "Income");
      if (!summaryPage || !incomePage) throw new Error("Missing sheets.");

      const retainerCite = await core.citeSelection({
        documentId: doc.id,
        parts: [{ unit: summaryPage.page, text: "Fixed retainer\t5400" }],
      });
      const summaryTotalCite = await core.citeSelection({
        documentId: doc.id,
        parts: [{ unit: summaryPage.page, text: "Total\t100" }],
      });
      const incomeCite = await core.citeSelection({
        documentId: doc.id,
        parts: [{ unit: incomePage.page, text: "North quay\t1200" }],
      });
      expect(retainerCite).toMatchObject({
        check: "found",
        location: { kind: "rows", sheet: "Summary", from: 2, to: 2 },
      });
      expect(summaryTotalCite).toMatchObject({
        check: "found",
        location: { kind: "rows", sheet: "Summary", from: 3, to: 3 },
      });

      // Reorder Summary before Income AND change Summary's Total from 100 to 200 (while Income still has Total 100!).
      await writeFile(
        path,
        xlsxOf([
          {
            name: "Summary",
            rows: [
              ["Metric", "Amount"],
              ["Fixed retainer", 5400],
              ["Total", 200],
            ],
          },
          {
            name: "Income",
            rows: [
              ["Item", "Amount"],
              ["North quay", 1200],
              ["Total", 100],
            ],
          },
        ]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [doc.id]);

      // Untouched Citations follow their named sheets to their new Unit numbers.
      expect(
        checked(
          await core.recheckCitation({
            mindId: null,
            documentId: doc.id,
            contentHash: retainerCite.contentHash,
            pageFrom: retainerCite.pageFrom,
            pageTo: retainerCite.pageTo,
            location: retainerCite.location,
            quote: retainerCite.quote,
          }),
        ),
      ).toMatchObject({
        check: "found",
        pageFrom: 1,
        pageTo: 1,
        location: { kind: "rows", sheet: "Summary", from: 2, to: 2 },
      });
      expect(
        checked(
          await core.recheckCitation({
            mindId: null,
            documentId: doc.id,
            contentHash: incomeCite.contentHash,
            pageFrom: incomeCite.pageFrom,
            pageTo: incomeCite.pageTo,
            location: incomeCite.location,
            quote: incomeCite.quote,
          }),
        ),
      ).toMatchObject({
        check: "found",
        pageFrom: 2,
        pageTo: 2,
        location: { kind: "rows", sheet: "Income", from: 2, to: 2 },
      });

      // Changed Total on Summary must NOT match Income's identical "Total\t100" at old unit 2!
      expect(
        checked(
          await core.recheckCitation({
            mindId: null,
            documentId: doc.id,
            contentHash: summaryTotalCite.contentHash,
            pageFrom: summaryTotalCite.pageFrom,
            pageTo: summaryTotalCite.pageTo,
            location: summaryTotalCite.location,
            quote: summaryTotalCite.quote,
          }),
        ),
      ).toMatchObject({
        check: "not-found",
        location: { kind: "rows", sheet: "Summary", from: 3, to: 3 },
      });
    } finally {
      core.close();
    }
  });

  test("hiding Tab 1 reports hidden-sheet even when Tab 2 holds identical words and slides into unit 1", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const library = await createSourceFolder();
      const path = await writeSourceFile(
        library,
        "Shared.xlsx",
        xlsxOf([
          {
            name: "Draft",
            rows: [
              ["Region", "Amount"],
              ["North", 500],
            ],
          },
          {
            name: "Final",
            rows: [
              ["Region", "Amount"],
              ["North", 500],
            ],
          },
        ]),
      );
      const [doc] = await linkAndProcess(core, library);
      if (!doc) throw new Error("Missing doc.");
      const draftPage = (await core.readDocumentText(doc.id)).pages.find(
        (p) => p.label?.sheet === "Draft",
      );
      if (!draftPage) throw new Error("Missing Draft.");
      const cited = await core.citeSelection({
        documentId: doc.id,
        parts: [{ unit: draftPage.page, text: "North\t500" }],
      });
      expect(cited).toMatchObject({
        check: "found",
        location: { kind: "rows", sheet: "Draft", from: 2, to: 2 },
      });

      // Hide Draft so Final slides into unit 1 with the exact same row text.
      await writeFile(
        path,
        xlsxOf([
          {
            name: "Draft",
            state: "hidden",
            rows: [
              ["Region", "Amount"],
              ["North", 500],
            ],
          },
          {
            name: "Final",
            rows: [
              ["Region", "Amount"],
              ["North", 500],
            ],
          },
        ]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [doc.id]);

      expect(
        checked(
          await core.recheckCitation({
            mindId: null,
            documentId: doc.id,
            contentHash: cited.contentHash,
            pageFrom: cited.pageFrom,
            pageTo: cited.pageTo,
            location: cited.location,
            quote: cited.quote,
          }),
        ),
      ).toMatchObject({
        check: "cant-check",
        checkReason: "hidden-sheet",
        location: { kind: "rows", sheet: "Draft", from: 2, to: 2 },
      });
    } finally {
      core.close();
    }
  });

  test("short edited figure on a multi-unit sheet does not jump to an unrelated copy on a later unit", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const library = await createSourceFolder();
      const makeLong = (row2Rate: string) =>
        xlsxOf([
          {
            name: "Rates",
            rows: [
              ["Line", "Description", "Rate"],
              ...Array.from({ length: 70 }, (_, i) => [
                `Item ${i + 1}`,
                `Standard harbour schedule entry number ${i + 1} for annual review`,
                i === 0 ? row2Rate : i === 65 ? "5%" : `${12 + i * 2}%`,
              ]),
            ],
          },
        ]);
      const path = await writeSourceFile(library, "LongRates.xlsx", makeLong("5%"));
      const [doc] = await linkAndProcess(core, library);
      if (!doc) throw new Error("Missing doc.");
      const pages = (await core.readDocumentText(doc.id)).pages;
      expect(pages.length).toBeGreaterThan(1);
      const firstPage = pages[0];
      if (!firstPage) throw new Error("Missing first page.");
      const cited = await core.citeSelection({
        documentId: doc.id,
        parts: [{ unit: firstPage.page, text: "5%" }],
      });
      expect(cited).toMatchObject({
        check: "found",
        location: { kind: "rows", sheet: "Rates", from: 2, to: 2 },
      });

      // Row 2 changes from 5% to 7.12%; row 67 (in a later unit of the same sheet) still holds 5%.
      await writeFile(path, makeLong("7.12%"));
      await core.reconcileDocuments();
      const [updated] = await waitForProcessing(core, [doc.id]);
      expect(updated?.contentHash).not.toBe(doc.contentHash);

      const rechecked = checked(
        await core.recheckCitation({
          mindId: null,
          documentId: doc.id,
          contentHash: cited.contentHash,
          pageFrom: cited.pageFrom,
          pageTo: cited.pageTo,
          location: cited.location,
          quote: cited.quote,
        }),
      );
      expect(rechecked).toMatchObject({ check: "not-found" });
    } finally {
      core.close();
    }
  });

  test("edited long row on a multi-unit sheet does not jump to an unrelated duplicate copy on a later unit", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const library = await createSourceFolder();
      const makeLong = (row2Amount: number) =>
        xlsxOf([
          {
            name: "Rates",
            rows: [
              ["Line", "Description", "Amount"],
              ...Array.from({ length: 70 }, (_, i) => [
                i === 0 || i === 65 ? "Annual retainer" : `Item ${i + 1}`,
                `Standard harbour schedule entry number ${i + 1} for annual review`,
                i === 0 ? row2Amount : i === 65 ? 100 : 300 + i,
              ]),
            ],
          },
        ]);
      const path = await writeSourceFile(library, "LongRetainer.xlsx", makeLong(100));
      const [doc] = await linkAndProcess(core, library);
      if (!doc) throw new Error("Missing doc.");
      const pages = (await core.readDocumentText(doc.id)).pages;
      expect(pages.length).toBeGreaterThan(1);
      const firstPage = pages[0];
      if (!firstPage) throw new Error("Missing first page.");
      const cited = await core.citeSelection({
        documentId: doc.id,
        parts: [{ unit: firstPage.page, text: "Annual retainer" }],
      });
      // Cite the full row with both label and figure (>16 chars, contains tab) on row 2.
      const row2Line = firstPage.text.split("\n")[1] ?? "";
      const row2Cited = await core.citeSelection({
        documentId: doc.id,
        parts: [{ unit: firstPage.page, text: row2Line }],
      });
      expect(cited).toMatchObject({
        check: "found",
        location: { kind: "rows", sheet: "Rates", from: 2, to: 2 },
      });
      expect(row2Cited).toMatchObject({
        check: "found",
        location: { kind: "rows", sheet: "Rates", from: 2, to: 2 },
      });

      // Row 2 changes from 100 to 200; row 67 (in a later unit) still holds "Annual retainer ... 100".
      await writeFile(path, makeLong(200));
      await core.reconcileDocuments();
      const [updated] = await waitForProcessing(core, [doc.id]);
      expect(updated?.contentHash).not.toBe(doc.contentHash);

      const rechecked = checked(
        await core.recheckCitation({
          mindId: null,
          documentId: doc.id,
          contentHash: row2Cited.contentHash,
          pageFrom: row2Cited.pageFrom,
          pageTo: row2Cited.pageTo,
          location: row2Cited.location,
          quote: row2Cited.quote,
        }),
      );
      expect(rechecked).toMatchObject({ check: "not-found" });
      expect(rechecked.location).not.toMatchObject({ from: 67 });
    } finally {
      core.close();
    }
  });

  test("renamed, renamed-and-moved, deleted, moved, and slid sheets behave cleanly", async () => {
    const revRows = [
      ["Quay", "Revenue"],
      ["North quay berth", "4813"],
      ["South quay berth", "9177"],
    ];
    const otherRows = [
      ["Crew", "Shift"],
      ["Pilot", "Night"],
    ];
    type SheetDef = { name: string; rows: (string | number)[][]; state?: "hidden" };
    const cases: {
      name: string;
      first: SheetDef[];
      next: SheetDef[];
      expectResult: Record<string, unknown>;
    }[] = [
      {
        name: "renamed",
        first: [
          { name: "Plan", rows: otherRows },
          { name: "Revenue", rows: revRows },
        ],
        next: [
          { name: "Plan", rows: otherRows },
          { name: "Revenue 2026", rows: revRows },
        ],
        expectResult: {
          check: "found",
          pageFrom: 2,
          pageTo: 2,
          location: { kind: "rows", sheet: "Revenue 2026", from: 2, to: 2 },
        },
      },
      {
        name: "renamed and moved",
        first: [
          { name: "Plan", rows: otherRows },
          { name: "Revenue", rows: revRows },
        ],
        next: [
          { name: "Revenue 2026", rows: revRows },
          { name: "Plan", rows: otherRows },
        ],
        expectResult: {
          check: "found",
          pageFrom: 1,
          pageTo: 1,
          location: { kind: "rows", sheet: "Revenue 2026", from: 2, to: 2 },
        },
      },
      {
        name: "gone",
        first: [
          { name: "Plan", rows: otherRows },
          { name: "Revenue", rows: revRows },
        ],
        next: [{ name: "Plan", rows: otherRows }],
        expectResult: {
          check: "not-found",
          location: { kind: "rows", sheet: "Revenue", from: 2, to: 2 },
        },
      },
      {
        name: "moved",
        first: [
          { name: "Plan", rows: otherRows },
          { name: "Revenue", rows: revRows },
        ],
        next: [
          { name: "Revenue", rows: revRows },
          { name: "Plan", rows: otherRows },
        ],
        expectResult: {
          check: "found",
          pageFrom: 1,
          pageTo: 1,
          location: { kind: "rows", sheet: "Revenue", from: 2, to: 2 },
        },
      },
      {
        name: "slid (hidden Revenue, Plan slides into unit 1 with matching text)",
        first: [
          { name: "Revenue", rows: revRows },
          { name: "Plan", rows: otherRows },
        ],
        next: [
          { name: "Revenue", rows: otherRows, state: "hidden" },
          { name: "Plan", rows: revRows },
        ],
        expectResult: {
          check: "cant-check",
          checkReason: "hidden-sheet",
          location: { kind: "rows", sheet: "Revenue", from: 2, to: 2 },
        },
      },
      {
        name: "hidden Revenue plus a brand-new sheet with matching text still reports hidden-sheet",
        first: [
          { name: "Revenue", rows: revRows },
          { name: "Plan", rows: otherRows },
        ],
        next: [
          { name: "Revenue", rows: revRows, state: "hidden" },
          { name: "Revenue Copy", rows: revRows },
        ],
        expectResult: {
          check: "cant-check",
          checkReason: "hidden-sheet",
          location: { kind: "rows", sheet: "Revenue", from: 2, to: 2 },
        },
      },
      {
        name: "two new sheets hold the quote: takes the one at the cited Unit",
        first: [
          { name: "Plan", rows: otherRows },
          { name: "Revenue", rows: revRows },
        ],
        next: [
          { name: "Plan", rows: otherRows },
          { name: "Revenue 2026", rows: revRows },
          { name: "Revenue Backup", rows: revRows },
        ],
        expectResult: {
          check: "found",
          pageFrom: 2,
          pageTo: 2,
          location: { kind: "rows", sheet: "Revenue 2026", from: 2, to: 2 },
        },
      },
      {
        name: "two new sheets hold the quote and neither is at the cited Unit: not-found",
        first: [
          { name: "Plan", rows: otherRows },
          { name: "Revenue", rows: revRows },
        ],
        next: [
          { name: "Revenue A", rows: revRows },
          { name: "Plan", rows: otherRows },
          { name: "Revenue B", rows: revRows },
        ],
        expectResult: {
          check: "not-found",
          location: { kind: "rows", sheet: "Revenue", from: 2, to: 2 },
        },
      },
    ];

    for (const item of cases) {
      const core = startCore(await createTempDataFolder());
      try {
        const library = await createSourceFolder();
        const path = await writeSourceFile(library, "Budget.xlsx", xlsxOf(item.first));
        const [book] = await linkAndProcess(core, library);
        if (!book) throw new Error(`Missing book for ${item.name}`);
        const unit = (await core.readDocumentText(book.id)).pages.find(
          (p) => p.label?.sheet === "Revenue",
        );
        const line = unit?.text.split("\n").find((l) => l.includes("4813")) ?? "";
        const cited = await core.citeSelection({
          documentId: book.id,
          parts: [{ unit: unit?.page ?? 0, text: line }],
        });
        await writeFile(path, xlsxOf(item.next));
        await core.reconcileDocuments();
        await waitForProcessing(core, [book.id]);
        const rechecked = checked(
          await core.recheckCitation({
            mindId: null,
            documentId: book.id,
            contentHash: cited.contentHash,
            pageFrom: cited.pageFrom,
            pageTo: cited.pageTo,
            location: cited.location,
            quote: cited.quote,
          }),
        );
        expect(rechecked, item.name).toMatchObject(item.expectResult);
      } finally {
        core.close();
      }
    }
  });

  test("renamed sheet falls back to the cited Unit when the cited version's text is no longer kept", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const library = await createSourceFolder();
      const rows = [
        ["Quay", "Revenue"],
        ["North quay berth", "4813"],
      ];
      const other = [
        ["Crew", "Shift"],
        ["Pilot", "Night"],
      ];
      const path = await writeSourceFile(
        library,
        "Budget.xlsx",
        xlsxOf([
          { name: "Plan", rows: other },
          { name: "Revenue", rows },
        ]),
      );
      const [book] = await linkAndProcess(core, library);
      if (!book) throw new Error("Missing book.");
      const unit = (await core.readDocumentText(book.id)).pages.find(
        (p) => p.label?.sheet === "Revenue",
      );
      const line = unit?.text.split("\n").find((l) => l.includes("4813")) ?? "";
      const cited = await core.citeSelection({
        documentId: book.id,
        parts: [{ unit: unit?.page ?? 0, text: line }],
      });
      await writeFile(
        path,
        xlsxOf([
          { name: "Plan", rows: other },
          { name: "Revenue 2026", rows },
        ]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [book.id]);

      // Simulate an unkept cited version (unknown/missing contentHash): falls back to cited Unit.
      const rechecked = checked(
        await core.recheckCitation({
          mindId: null,
          documentId: book.id,
          contentHash: "unkept-version-hash",
          pageFrom: cited.pageFrom,
          pageTo: cited.pageTo,
          location: cited.location,
          quote: cited.quote,
        }),
      );
      expect(rechecked).toMatchObject({
        check: "found",
        pageFrom: 2,
        pageTo: 2,
        location: { kind: "rows", sheet: "Revenue 2026", from: 2, to: 2 },
      });
    } finally {
      core.close();
    }
  });
});

test("a workbook's whole life: read, external Excel edits, Citations, checks, and workbook exports", {
  timeout: TIMEOUT,
}, async () => {
  const bad: string[] = [];
  for (const seed of seeds) {
    const { language, mutations, faults } = await walkWorkbookLife(seed);
    if (faults.length > 0) {
      bad.push(`seed ${seed} (${language}, ${mutations.join(" + ")}):\n  ${faults.join("\n  ")}`);
    }
  }
  expect(bad).toEqual([]);
});

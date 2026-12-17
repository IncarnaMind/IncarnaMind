/**
 * Rows a workbook keeps out of view, as Excel, LibreOffice and openpyxl save them (#3963): a row
 * hidden by hand is marked hidden wherever an agent reads it, in the Tools, the conversation's
 * copy of the file and the check's sheet, and a quote of it says so on its Citation; rows a filter
 * or a collapsed group hides are current rows, named once in a line above the rows.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { documentTextOf } from "../../src/core/agents/conversationFilesGather";
import { sheetText } from "../../src/core/answers/checks/verifyWorkbook";
import type { Document } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { workbookModel } from "../../src/core/workbooks/model";
import { translate } from "../../src/shared/i18n";
import { formatLocation } from "../../src/shared/locations";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkedResult } from "../helpers/citations";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { libraryOf } from "../helpers/documentText";
import { structured } from "../helpers/handedFiles";
import { replyingModel } from "../helpers/models";
import { filtered, rowsHidden, withParts } from "../helpers/workbookParts";

const FIXTURES = join(import.meta.dirname, "../fixtures");
const fixture = (path: string) => readFileSync(join(FIXTURES, path));
const out = (said: string) => `[rows out of view in the file but current: ${said}]`;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The line of `row` starts with these marks and words. */
const lineStarting = (start: string, book: Book) =>
  new RegExp(`^${escaped(start)}${escaped(book.hidden.starts)}`, "m");

interface Book {
  name: string;
  bytes: Buffer;
  language: "en" | "zh-CN";
  /** The row hidden by hand: its number, the start of its line, and its sheet. */
  hidden: { row: number; starts: string; sheet: string };
  /** The rows a collapsed group hides, and those a filter hides, as the line above says them. */
  collapsed: string;
  filtered: string;
}

const SHEET1 = "xl/worksheets/sheet1.xml";
const cedar = fixture("comparisons/Cedar Q3 2026 final.xlsx");
const xuesong = fixture("comparisons/雪松控股2026年三季度终稿.xlsx");
const dcf = fixture("workbooks/dcf.xlsx");

const BOOKS: Book[] = [
  {
    name: "openpyxl ledger.xlsx",
    bytes: fixture("workbooks/rows-out-of-view.xlsx"),
    language: "en",
    hidden: { row: 3, starts: "Fuel (old)", sheet: "Ledger" },
    collapsed: "rows 4–5 in a collapsed group",
    filtered: "row 3 filtered out",
  },
  {
    name: "openpyxl 台账.xlsx",
    bytes: fixture("workbooks/rows-out-of-view-zh.xlsx"),
    language: "zh-CN",
    hidden: { row: 3, starts: "燃料（旧）", sheet: "台账" },
    collapsed: "rows 4–5 in a collapsed group",
    filtered: "row 3 filtered out",
  },
  {
    // Excel's own file: a row hidden by hand and a collapsed group on its one sheet, filtered in a copy.
    name: "Cedar hidden.xlsx",
    bytes: withParts(cedar, { [SHEET1]: rowsHidden([7], [10, 11]) }),
    language: "en",
    hidden: { row: 7, starts: "Net debt", sheet: "Q3 2026" },
    collapsed: "rows 10–11 in a collapsed group",
    filtered: "rows 8–9 filtered out",
  },
  {
    name: "雪松 hidden.xlsx",
    bytes: withParts(xuesong, { [SHEET1]: rowsHidden([6], [7, 8]) }),
    language: "zh-CN",
    hidden: { row: 6, starts: "净负债", sheet: "2026年三季度" },
    collapsed: "rows 7–8 in a collapsed group",
    filtered: "rows 7–8 filtered out",
  },
  {
    // LibreOffice's own file.
    name: "DCF hidden.xlsx",
    bytes: withParts(dcf, { [SHEET1]: rowsHidden([12], [10, 11]) }),
    language: "en",
    hidden: { row: 12, starts: "Net debt", sheet: "Assumptions" },
    collapsed: "rows 10–11 in a collapsed group",
    filtered: "rows 4–5 filtered out",
  },
];

/** Each writer's book filtered: openpyxl's has its own filtered sheet. */
const FILTERED = [
  {
    name: "Cedar filtered.xlsx",
    bytes: withParts(cedar, {
      [SHEET1]: filtered("A4:E11", ["Revenue", "Gross profit", "Net debt"], [8, 9]),
    }),
    said: "rows 8–9 filtered out",
  },
  {
    name: "雪松 filtered.xlsx",
    bytes: withParts(xuesong, { [SHEET1]: filtered("A4:E8", ["营业收入", "净负债"], [7, 8]) }),
    said: "rows 7–8 filtered out",
  },
  {
    name: "DCF filtered.xlsx",
    bytes: withParts(dcf, { [SHEET1]: filtered("A1:B14", ["Assumptions"], [4, 5]) }),
    said: "rows 4–5 filtered out",
  },
];

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

interface Read {
  documents: { document: string; passages: { text: string; location: string | null }[] }[];
}

describe("an agent reads rows out of view as the file keeps them", { timeout: 120_000 }, () => {
  test("in the Tools: hidden rows marked, filtered and grouped rows named above as current", async () => {
    const { core } = await startAgentsCore(replyingModel("ok"));
    const sources = await createSourceFolder();
    const all = [...BOOKS, ...FILTERED];
    const added = await addAndProcess(
      core,
      await Promise.all(all.map((book) => writeSourceFile(sources, book.name, book.bytes))),
    );
    const folder = await core.createLibraryGroup({ name: "Books", description: "" });
    for (const doc of added) await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [folder.id] });
    const agent = await connectLegacyAgent(launch);
    const read = structured<Read & { parts: number }>(
      await agent.callTool({ name: "read_passages", arguments: { folderId: folder.id } }),
    );
    expect(read.parts).toBe(1);
    const textOf = (name: string) =>
      read.documents
        .find((each) => each.document === name.replace(/\.xlsx$/, ""))
        ?.passages.map((passage) => passage.text)
        .join("\n") ?? "";

    for (const book of BOOKS) {
      const text = textOf(book.name);
      expect(text, book.name).toMatch(lineStarting(`[row ${book.hidden.row}, hidden] `, book));
      expect(text, book.name).toContain(out(book.collapsed));
      // Only the row hidden by hand is marked line by line: the group's rows read as data.
      expect(text.match(/\[row \d+, hidden\]/g), book.name).toHaveLength(1);
    }
    for (const book of BOOKS.filter((each) => each.name.startsWith("openpyxl")))
      expect(textOf(book.name), book.name).toContain(out(book.filtered));
    for (const book of FILTERED) {
      expect(textOf(book.name), book.name).toContain(out(book.said));
      expect(textOf(book.name), book.name).not.toContain(", hidden]");
    }

    // A search that finds the hidden row's figure reads it marked too.
    const found = structured<{ passages: { document: string; passageId: string; text: string }[] }>(
      await agent.callTool({ name: "search", arguments: { query: "Fuel" } }),
    );
    const ledger = found.passages.find((each) => each.document === "openpyxl ledger");
    expect(ledger?.text).toMatch(/^\[row 3, hidden\] Fuel \(old\)\t777/m);

    // A quote copied with the line naming rows out of view is found without it, and keeps none of it.
    const { citations } = structured<{ citations: { cite: string | null; quote: string }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: [
            {
              passageId: ledger?.passageId,
              quote: `${out("rows 4–5 in a collapsed group")}\nRent\t1200`,
            },
          ],
        },
      }),
    );
    expect(citations[0]?.cite).not.toBeNull();
    expect(citations[0]?.quote).toBe("Rent\t1200");
    core.close();
  });

  test("in the conversation's copy of the file and in the check's sheet, in English and Chinese", async () => {
    const library = await libraryOf(async (core, sourceDir) => {
      const added = await addAndProcess(
        core,
        await Promise.all(BOOKS.map((book) => writeSourceFile(sourceDir, book.name, book.bytes))),
      );
      return added.map((doc) => doc.id);
    });
    for (const [index, book] of BOOKS.entries()) {
      const id = library.ids[index] ?? "";
      const copy = documentTextOf(library.source, id);
      expect(copy, book.name).toMatch(lineStarting(`[row ${book.hidden.row}, hidden] `, book));
      // Once for the sheet, under its first label.
      expect(copy.split(out(book.collapsed)).length - 1, book.name).toBe(1);

      const model = workbookModel(id, "", library.source.readUnits(id));
      const sheet = model?.byName.get(book.hidden.sheet.toUpperCase());
      if (!sheet) throw new Error(`No sheet ${book.hidden.sheet}`);
      const text = sheetText(sheet, null);
      expect(text, book.name).toMatch(lineStarting(`Row ${book.hidden.row} (hidden): `, book));
      expect(text, book.name).toContain(`Out of view in the file but current: ${book.collapsed}.`);
    }
    library.close();
  });
});

describe("a quote of a row hidden by hand says so where it is cited", { timeout: 60_000 }, () => {
  test("its place says the row is hidden, in English and Chinese; a row in view says nothing", async () => {
    const { core } = await startAgentsCore(replyingModel("ok"));
    const sources = await createSourceFolder();
    const [ledger, zh] = (await addAndProcess(core, [
      await writeSourceFile(sources, "ledger.xlsx", fixture("workbooks/rows-out-of-view.xlsx")),
      await writeSourceFile(sources, "台账.xlsx", fixture("workbooks/rows-out-of-view-zh.xlsx")),
    ])) as [Document, Document];
    const placeOf = async (doc: Document, quote: string, language: "en" | "zh-CN") => {
      const checked = checkedResult(
        await core.recheckCitation({
          documentId: doc.id,
          quote,
          pageFrom: 1,
          pageTo: 1,
          mindId: null,
        }),
      );
      expect(checked.check).toBe("found");
      if (!checked.location) throw new Error("No place.");
      return formatLocation(checked.location, (key, params) => translate(language, key, params));
    };
    expect(await placeOf(ledger, "Fuel (old)\t777", "en")).toBe("Ledger, row 3 (hidden)");
    expect(await placeOf(ledger, "Rent\t1200", "en")).toBe("Ledger, row 2");
    // A row in a collapsed group is current, so its place says nothing more.
    expect(await placeOf(ledger, "Boats\t888", "en")).toBe("Ledger, row 4");
    expect(await placeOf(zh, "燃料（旧）\t777", "zh-CN")).toBe("台账，第 3 行（已隐藏）");
    expect(await placeOf(zh, "房租\t1200", "zh-CN")).toBe("台账，第 2 行");
    core.close();
  });
});

test("a workbook read before is read again once: its Citation is still found, in the same place", {
  timeout: 60_000,
}, async () => {
  const dataDir = await createTempDataFolder();
  const first = startCore(dataDir);
  const sources = await createSourceFolder();
  const [book] = (await addAndProcess(first, [
    await writeSourceFile(sources, "ledger.xlsx", fixture("workbooks/rows-out-of-view.xlsx")),
  ])) as [Document];
  const quote = { documentId: book.id, quote: "Nets\t889", pageFrom: 1, pageTo: 1, mindId: null };
  const before = checkedResult(await first.recheckCitation(quote));
  expect(before.check).toBe("found");
  const hidden = { ...quote, quote: "Fuel (old)\t777" };
  const hiddenBefore = checkedResult(await first.recheckCitation(hidden));
  expect(hiddenBefore.check).toBe("found");
  first.close();

  // As version 35 left it: rows a filter or a group hides not named.
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.transaction(() => {
      db.run("UPDATE documents SET processing_version = 35");
      for (const { id, label } of db.all<{ id: string; label: string }>(
        "SELECT id, label FROM document_pages WHERE label IS NOT NULL",
      )) {
        const { filteredRows: _f, collapsedRows: _c, ...rest } = JSON.parse(label);
        db.run("UPDATE document_pages SET label = ? WHERE id = ?", [JSON.stringify(rest), id]);
      }
    });
  } finally {
    db.close();
  }
  const named = () =>
    queryDatabase<{ label: string }>(
      dataDir,
      "SELECT label FROM document_pages WHERE document_id = ? AND deleted_at IS NULL",
      [book.id],
    ).some((row) => row.label.includes("collapsedRows"));
  expect(named()).toBe(false);

  const second = startCore(dataDir);
  expect((await second.listDocuments()).map((doc) => doc.status)).toEqual(["queued"]);
  await waitForProcessing(second, [book.id]);
  expect(named()).toBe(true);
  // Its text and Passages come out as they were: the same quote is found in the same place.
  expect(checkedResult(await second.recheckCitation(quote))).toEqual({
    ...before,
    passageId: expect.any(String),
  });
  // A Citation of the row hidden by hand, too.
  expect(checkedResult(await second.recheckCitation(hidden))).toEqual({
    ...hiddenBefore,
    passageId: expect.any(String),
  });
  second.close();
});

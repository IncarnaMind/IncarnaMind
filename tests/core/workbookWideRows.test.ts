/**
 * A sheet 200 columns wide, as openpyxl, Excel and LibreOffice save it, in English and Chinese
 * (#3963): each row is its own Unit under its header repeated. An agent reads each row with every
 * cell after its column's label and the header not repeated, in the Tools and the conversation's
 * copy of the file; a search for a figure far to the right shows it beside its label; and a quote
 * copied with the labels is found without them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { documentTextOf } from "../../src/core/agents/conversationFilesGather";
import { resolveReportFileQuote } from "../../src/core/agents/reportFileQuote";
import type { Citation } from "../../src/core/api";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { libraryOf } from "../helpers/documentText";
import { structured } from "../helpers/handedFiles";
import { replyingModel } from "../helpers/models";
import { gridOf, rowsHidden, withParts } from "../helpers/workbookParts";

const FIXTURES = join(import.meta.dirname, "../fixtures");
const fixture = (path: string) => readFileSync(join(FIXTURES, path));

interface Book {
  name: string;
  bytes: Buffer;
  /** The labels of the first two columns, of the figure's and of the one before it. */
  first: [string, string];
  figure: string;
  before: string;
}

/** The sheet the openpyxl fixtures hold: 199 figures a row after the row's name, 424242 in row 9's 180th column. */
function grid(item: string, label: (column: number) => string, line: (row: number) => string) {
  const rows: (string | number)[][] = [
    [item, ...Array.from({ length: 199 }, (_, c) => label(c + 1))],
  ];
  for (let r = 2; r <= 12; r++)
    rows.push([
      line(r),
      ...Array.from({ length: 199 }, (_, c) => Math.round((r * 13.7 + (c + 1) * 2.31) * 100) / 100),
    ]);
  (rows[8] as (string | number)[])[179] = 424242;
  return rows;
}
const english = grid(
  "Item",
  (c) => `Month ${c}`,
  (r) => `Line ${r}`,
);
const chinese = grid(
  "项目",
  (c) => `${2010 + Math.floor((c - 1) / 12)}年${((c - 1) % 12) + 1}月`,
  (r) => `科目${r}`,
);
const SHEET1 = "xl/worksheets/sheet1.xml";
/** The figure left of 424242 in its row. */
const BEFORE = english[8]?.[178];

type Labels = Omit<Book, "name" | "bytes">;
const ENGLISH: Labels = { first: ["Item", "Month 1"], figure: "Month 179", before: "Month 178" };
const CHINESE: Labels = {
  first: ["项目", "2010年1月"],
  figure: "2024年11月",
  before: "2024年10月",
};
const BOOKS: Book[] = [
  { name: "openpyxl wide.xlsx", bytes: fixture("workbooks/wide-sheet.xlsx"), ...ENGLISH },
  { name: "openpyxl 宽表.xlsx", bytes: fixture("workbooks/wide-sheet-zh.xlsx"), ...CHINESE },
  {
    // Excel's own file, its one sheet's cells made wide.
    name: "Cedar wide.xlsx",
    bytes: withParts(fixture("comparisons/Cedar Q3 2026 final.xlsx"), {
      [SHEET1]: gridOf(english),
    }),
    ...ENGLISH,
  },
  {
    name: "雪松 宽表.xlsx",
    bytes: withParts(fixture("comparisons/雪松控股2026年三季度终稿.xlsx"), {
      [SHEET1]: gridOf(chinese),
    }),
    ...CHINESE,
  },
  {
    // LibreOffice's own file.
    name: "DCF wide.xlsx",
    bytes: withParts(fixture("workbooks/dcf.xlsx"), { [SHEET1]: gridOf(english) }),
    ...ENGLISH,
  },
];

const header = (book: Book) => `${book.first[0]}\t${book.first[1]}\t`;
const figure = (book: Book) => `[${book.figure}] 424242`;

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

interface Read {
  plan?: string;
  parts: number;
  documents: {
    document: string;
    passages: { passageId: string; text: string; location: string | null }[];
  }[];
}

describe("a wide sheet's rows read with their labels", { timeout: 180_000 }, () => {
  test("in the Tools: each row's cells after their labels, the header not repeated, a quote with labels found", async () => {
    const { core } = await startAgentsCore(replyingModel("ok"));
    const sources = await createSourceFolder();
    const added = await addAndProcess(
      core,
      await Promise.all(BOOKS.map((book) => writeSourceFile(sources, book.name, book.bytes))),
    );
    const folder = await core.createLibraryGroup({ name: "Books", description: "" });
    for (const doc of added) await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [folder.id] });
    const agent = await connectLegacyAgent(launch);

    const first = structured<Read>(
      await agent.callTool({ name: "read_passages", arguments: { folderId: folder.id } }),
    );
    const parts = [first];
    for (let part = 2; part <= first.parts; part++)
      parts.push(
        structured<Read>(
          await agent.callTool({ name: "read_passages", arguments: { plan: first.plan, part } }),
        ),
      );
    const passagesOf = (book: Book) =>
      parts.flatMap(
        (part) =>
          part.documents.find((each) => each.document === book.name.replace(/\.xlsx$/, ""))
            ?.passages ?? [],
      );

    for (const book of BOOKS) {
      const passages = passagesOf(book);
      const text = passages.map((passage) => passage.text).join("\n");
      // The header row once, as the sheet's first row; no Passage left holding only its repeat.
      expect(text.split(header(book)).length - 1, book.name).toBe(1);
      expect(
        passages.every((passage) => passage.text.trim() !== ""),
        book.name,
      ).toBe(true);
      expect(text, book.name).toContain(`[${book.before}] `);
      expect(text, book.name).toContain(figure(book));
      // Every row below the header row reads labelled: no cell is left apart by a tab.
      const rows = passages.filter((passage) => !/ rows? 1(?:–|$)/.test(passage.location ?? ""));
      expect(rows.length, book.name).toBeGreaterThan(9);
      for (const passage of rows) expect(passage.text, book.name).not.toContain("\t");
    }

    // A search for the figure far to the right shows it beside its label, in a result as long as before.
    const found = structured<{ passages: { document: string; passageId: string; text: string }[] }>(
      await agent.callTool({ name: "search", arguments: { query: "424242" } }),
    );
    for (const book of BOOKS) {
      const result = found.passages.find(
        (each) => each.document === book.name.replace(/\.xlsx$/, ""),
      );
      expect(result?.text, book.name).toContain(figure(book));
      expect(result?.text.length, book.name).toBeLessThanOrEqual(1202);

      // A quote copied as the result reads, labels and all, is found where the same cells quoted
      // as stored are, as a Citation made before the labels holds them, and keeps no label.
      const labelled = `[${book.before}] ${BEFORE} ${figure(book)}`;
      const { citations } = structured<{
        citations: { cite: string | null; quote: string; location: string | null }[];
      }>(
        await agent.callTool({
          name: "cite",
          arguments: {
            citations: [labelled, `${BEFORE}\t424242`].map((quote) => ({
              passageId: result?.passageId,
              quote,
            })),
          },
        }),
      );
      const [withLabels, asStored] = citations;
      expect(asStored?.cite, book.name).not.toBeNull();
      expect(withLabels?.cite, book.name).not.toBeNull();
      expect(withLabels?.location, book.name).toBe(asStored?.location);
      expect(withLabels?.location, book.name).toMatch(/9/);
      expect(withLabels?.quote, book.name).toBe(`${BEFORE} 424242`);
    }
    core.close();
  });

  test("in the conversation's copy of the file, whose quotes are found without the labels", async () => {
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
      expect(copy.split(header(book)).length - 1, book.name).toBe(1);
      expect(copy, book.name).toContain(figure(book));

      const given: string[] = [];
      const outcome = resolveIn(
        library,
        id,
        book.name,
        `[${book.before}] ${BEFORE} ${figure(book)}`,
        given,
      );
      expect(outcome.kind, book.name).toBe("found");
      expect(given.at(-1), book.name).toBe(`${BEFORE} 424242`);
      // An ellipsis after a label is the quote's, as one without labels drops it.
      const cut = resolveIn(
        library,
        id,
        book.name,
        `[${book.before}] …${BEFORE} ${figure(book)}`,
        given,
      );
      expect(cut.kind, book.name).toBe("found");
      expect(given.at(-1), book.name).toBe(`${BEFORE} 424242`);
    }
    library.close();
  });

  test("a quote of one labelled cell whose figure is in two places is not placed in either", async () => {
    // 424242 also in row 4, under Month 3: without its label the quote can't tell the two apart.
    const twice = english.map((row) => [...row]);
    (twice[3] as (string | number)[])[3] = 424242;
    const library = await libraryOf(async (core, sourceDir) => {
      const bytes = withParts(fixture("comparisons/Cedar Q3 2026 final.xlsx"), {
        [SHEET1]: gridOf(twice),
      });
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sourceDir, "Twice.xlsx", bytes),
      ]);
      return [doc?.id ?? ""];
    });
    const id = library.ids[0] ?? "";
    expect(resolveIn(library, id, "Twice", "[Month 179] 424242", []).kind).not.toBe("found");
    const given: string[] = [];
    const both = resolveIn(library, id, "Twice", `[Month 178] ${BEFORE} [Month 179] 424242`, given);
    expect(both.kind).toBe("found");
    expect(given.at(-1)).toBe(`${BEFORE} 424242`);
    library.close();
  });
});

test("a wide row hidden by hand reads marked hidden before its labels, in the Tools and the file copy", {
  timeout: 120_000,
}, async () => {
  const bytes = withParts(fixture("comparisons/Cedar Q3 2026 final.xlsx"), {
    [SHEET1]: (xml) => rowsHidden([9])(gridOf(english)(xml) ?? xml),
  });
  const marked = /^\[row 9, hidden\] \[Item\] Line 9 \[Month 1\] /m;
  const { core } = await startAgentsCore(replyingModel("ok"));
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, "Hidden wide.xlsx", bytes),
  ]);
  const folder = await core.createLibraryGroup({ name: "Books", description: "" });
  await core.assignDocumentGroup(doc?.id ?? "", folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [folder.id] });
  const agent = await connectLegacyAgent(launch);
  const text = (await readAll(agent, folder.id))
    .flatMap((part) => part.documents.flatMap((each) => each.passages))
    .map((passage) => passage.text)
    .join("\n");
  expect(text).toMatch(marked);
  expect(text.match(/\[row \d+, hidden\]/g)?.every((mark) => mark === "[row 9, hidden]")).toBe(
    true,
  );
  core.close();

  const library = await libraryOf(async (each, sourceDir) => {
    const [added] = await addAndProcess(each, [
      await writeSourceFile(sourceDir, "Hidden wide.xlsx", bytes),
    ]);
    return [added?.id ?? ""];
  });
  expect(documentTextOf(library.source, library.ids[0] ?? "")).toMatch(marked);
  library.close();
});

test("a wide row whose first cell opens a bracket a later cell closes keeps each cell under its label", {
  timeout: 120_000,
}, async () => {
  const grid = english.map((row) => [...row]);
  (grid[5] as (string | number)[])[0] = "[draft";
  (grid[5] as (string | number)[])[1] = "final] 7";
  const bytes = withParts(fixture("comparisons/Cedar Q3 2026 final.xlsx"), {
    [SHEET1]: (xml) => gridOf(grid)(xml) ?? xml,
  });
  const { core } = await startAgentsCore(replyingModel("ok"));
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [await writeSourceFile(sources, "Brackets.xlsx", bytes)]);
  const folder = await core.createLibraryGroup({ name: "Books", description: "" });
  await core.assignDocumentGroup(doc?.id ?? "", folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [folder.id] });
  const agent = await connectLegacyAgent(launch);
  const text = (await readAll(agent, folder.id))
    .flatMap((part) => part.documents.flatMap((each) => each.passages))
    .map((passage) => passage.text)
    .join("\n");
  expect(text).toContain("[Item] [draft [Month 1] final] 7 [Month 2] ");
  core.close();
});

/** Rows of words, each cell's words naming its row and column; row 3's 15th column 5,000 characters long. */
function wordGrid(): string[][] {
  const word = (r: number, c: number, k: number) => `r${r}c${c}w${String(k).padStart(4, "0")}`;
  const rows = [["Item", ...Array.from({ length: 29 }, (_, c) => `Col ${c + 1}`)]];
  for (let r = 2; r <= 4; r++)
    rows.push([
      `Line ${r}`,
      ...Array.from({ length: 29 }, (_, c) => {
        const count = r === 3 && c + 1 === 15 ? 455 : 8;
        return Array.from({ length: count }, (_, k) => word(r, c + 1, k + 1)).join(" ");
      }),
    ]);
  return rows;
}

test("a cell longer than a Passage, or cut at a Passage's edge, is read in pieces under its label", {
  timeout: 120_000,
}, async () => {
  const grid = wordGrid();
  expect(grid[2]?.[15]?.length).toBeGreaterThan(5000);
  const books = {
    "Cedar words.xlsx": withParts(fixture("comparisons/Cedar Q3 2026 final.xlsx"), {
      [SHEET1]: gridOf(grid),
    }),
    "DCF words.xlsx": withParts(fixture("workbooks/dcf.xlsx"), { [SHEET1]: gridOf(grid) }),
  };
  const { core } = await startAgentsCore(replyingModel("ok"));
  const sources = await createSourceFolder();
  const added = await addAndProcess(
    core,
    await Promise.all(
      Object.entries(books).map(([name, bytes]) => writeSourceFile(sources, name, bytes)),
    ),
  );
  const folder = await core.createLibraryGroup({ name: "Books", description: "" });
  for (const doc of added) await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [folder.id] });
  const agent = await connectLegacyAgent(launch);
  const parts = await readAll(agent, folder.id);
  for (const name of Object.keys(books)) {
    const passages = parts.flatMap(
      (part) => part.documents.find((each) => `${each.document}.xlsx` === name)?.passages ?? [],
    );
    const words = new Set<string>();
    for (const { text } of passages) {
      // Each word reads under its own column's label.
      for (const line of text.split("\n")) {
        let label = "";
        for (const [, mark, row, column] of line.matchAll(/\[([^\]]+)\]|r(\d)c(\d+)w\d{4}/g)) {
          if (mark !== undefined) label = mark;
          else expect(label, `${name}: r${row}c${column}`).toBe(`Col ${column}`);
        }
      }
      for (const [word] of text.matchAll(/r\dc\d+w\d{4}/g)) words.add(word);
    }
    const missing = grid
      .slice(1)
      .flatMap((cells) => cells.slice(1).flatMap((cell) => cell.split(" ")))
      .filter((word) => !words.has(word));
    expect(missing, name).toEqual([]);
    // The long cell says where it goes on.
    const text = passages.map((passage) => passage.text).join("\n");
    expect(text, name).toMatch(/\[Col 15\] …r3c15w\d{4}/);
    expect(text, name).toMatch(/r3c15w\d{4}…/);
  }
  core.close();
});

/** A report's quote of the Document `id` resolved as the conversation's file check resolves it; the quotes cited go in `given`. */
function resolveIn(
  library: Awaited<ReturnType<typeof libraryOf>>,
  id: string,
  name: string,
  quote: string,
  given: string[],
) {
  const units = library.source.readUnits(id);
  const passages = library.documents.passagesCovering(id, null, null);
  const cite = (passageId: string, quoted: string) => {
    given.push(quoted);
    return { passageId, quote: quoted, check: "found", checkReason: null } as Citation;
  };
  return resolveReportFileQuote(
    { file: `library/${name}.md`, quote },
    {
      lookupFile: () => ({
        kind: "document",
        documentId: id,
        name,
        contentHash: "h",
        fullRelPath: `library/${name}.md`,
      }),
      liveById: new Map([[id, { name, contentHash: "h" }]]),
      usableInScope: () => true,
      notCited: () => false,
      pageTexts: () => units,
      passagesOf: () => passages,
      citeQuote: cite,
      citeUnit: cite,
    },
  );
}

/** Every part of a folder's Documents as `read_passages` gives them. */
async function readAll(agent: Awaited<ReturnType<typeof connectLegacyAgent>>, folderId: string) {
  const first = structured<Read>(
    await agent.callTool({ name: "read_passages", arguments: { folderId } }),
  );
  const parts = [first];
  for (let part = 2; part <= first.parts; part++)
    parts.push(
      structured<Read>(
        await agent.callTool({ name: "read_passages", arguments: { plan: first.plan, part } }),
      ),
    );
  return parts;
}

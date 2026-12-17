/**
 * Formulas a workbook saved no result for, as openpyxl writes them and as Excel's and
 * LibreOffice's files read once their results are gone (#3963): an agent reads each such cell as
 * what IncarnaMind worked it out to, or "[no saved value]" where it couldn't, with one line saying
 * how many it worked out and how many of them read a hidden sheet, in the Tools and the
 * conversation's copy of the file, in English and Chinese. A quote copied with the values is found
 * where the file holds the cells blank, in the same place; a wrong value is not.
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
import { sheetsHidden, withoutResults, withParts } from "../helpers/workbookParts";

const FIXTURES = join(import.meta.dirname, "../fixtures");
const fixture = (path: string) => readFileSync(join(FIXTURES, path));

interface Book {
  name: string;
  bytes: Buffer;
  /** The line above the rows read, and lines of the rows as read. */
  lead: string;
  lines: string[];
  /** A quote with a worked-out value, as the file holds it, with a wrong value, and its row. */
  quote: { filled: string; stored: string; wrong: string; place: string };
  /** Quotes made only of worked-out values, one joined by "…": the file holds nothing there. */
  workedOnly?: string[];
}

const BOOKS: Book[] = [
  {
    name: "openpyxl plan.xlsx",
    bytes: fixture("workbooks/plan-no-values.xlsx"),
    lead: `[IncarnaMind worked out 7 formula results the file didn't save (6 from the hidden sheet "Rates"); 1 has no saved value and couldn't be worked out]`,
    lines: ["Fares\t1250\t750\t2000", "Fees\t125\t75\t200", "Looked up\t[no saved value]"],
    quote: {
      filled: "Fares\t1250\t750\t2000",
      stored: "Fares\t1250\t750",
      wrong: "Fares\t1250\t750\t2001",
      place: "row 4",
    },
    workedOnly: ["125\t75\t200"],
  },
  {
    name: "openpyxl 计划.xlsx",
    bytes: fixture("workbooks/plan-no-values-zh.xlsx"),
    lead: `[IncarnaMind worked out 7 formula results the file didn't save (6 from the hidden sheet "费率"); 1 has no saved value and couldn't be worked out]`,
    lines: ["票款\t1250\t750\t2000", "费用\t125\t75\t200", "查找\t[no saved value]"],
    quote: {
      filled: "净额\t1125\t675\t1800",
      stored: "净额",
      wrong: "净额\t1125\t675\t1900",
      place: "row 6",
    },
    workedOnly: ["1125\t675\t1800"],
  },
  {
    // Excel's own file, its totals' results gone.
    name: "Excel revenue.xlsx",
    bytes: withParts(fixture("formats/Regional Revenue.xlsx"), {
      "xl/worksheets/sheet1.xml": withoutResults,
    }),
    lead: "[IncarnaMind worked out 9 formula results the file didn't save]",
    lines: [
      "North\t£412,000\t£398,500\t£455,250\t£470,000\t£1,735,750",
      "All regions\t£1,580,600\t£1,637,750\t£1,734,450\t£1,859,300\t£6,812,100",
    ],
    quote: {
      filled: "West\t£350,200\t£389,600\t£421,800\t£466,100\t£1,627,700",
      stored: "West\t£350,200\t£389,600\t£421,800\t£466,100",
      wrong: "West\t£350,200\t£389,600\t£421,800\t£466,100\t£1,627,800",
      place: "row 7",
    },
  },
  {
    // LibreOffice's own file, its results gone and its assumptions on a hidden sheet.
    name: "LibreOffice DCF.xlsx",
    bytes: withParts(fixture("workbooks/dcf.xlsx"), {
      "xl/worksheets/sheet1.xml": withoutResults,
      "xl/worksheets/sheet2.xml": withoutResults,
      "xl/workbook.xml": sheetsHidden(["Assumptions"]),
    }),
    lead: `[IncarnaMind worked out 70 formula results the file didn't save (65 from the hidden sheet "Assumptions")]`,
    lines: ["Revenue\t1,000.0\t1,050.0\t1,102.5\t1,157.6\t1,215.5\t1,276.3", "Exit year\t2029"],
    quote: {
      filled: "EBITDA\t\t231.0\t242.6",
      stored: "EBITDA",
      wrong: "EBITDA\t\t231.0\t242.7",
      place: "row 5",
    },
    workedOnly: ["1,000.0\t1,050.0\t1,102.5\t1,157.6 … 199.5\t209.5\t219.9\t230.9"],
  },
];

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

describe("formulas with no saved result read as worked out", { timeout: 180_000 }, () => {
  test("in the Tools: each cell's value or [no saved value], and one line saying so", async () => {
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
    const read = structured<{
      documents: { document: string; passages: { passageId: string; text: string }[] }[];
    }>(await agent.callTool({ name: "read_passages", arguments: { folderId: folder.id } }));
    for (const book of BOOKS) {
      const passages =
        read.documents.find((each) => `${each.document}.xlsx` === book.name)?.passages ?? [];
      const text = passages.map((passage) => passage.text).join("\n");
      expect(text.split(book.lead).length - 1, book.name).toBe(1);
      expect(text, book.name).toMatch(new RegExp(`^${escaped(book.lead)}$`, "m"));
      for (const line of book.lines) expect(text, book.name).toMatch(lineOf(line));

      // A quote copied as the row reads is found where the same cells quoted as stored are, and
      // keeps no worked-out value; the row with a value it doesn't work out to is not found.
      const passage = passages.find((each) => each.text.includes(book.quote.filled));
      const { citations } = structured<{
        citations: { cite: string | null; quote: string; location: string | null }[];
      }>(
        await agent.callTool({
          name: "cite",
          arguments: {
            citations: [
              book.quote.filled,
              book.quote.stored,
              book.quote.wrong,
              ...(book.workedOnly ?? []),
            ].map((quote) => ({
              passageId: passage?.passageId,
              quote,
            })),
          },
        }),
      );
      const [withValues, asStored, wrong, ...workedOnly] = citations;
      expect(asStored?.cite, book.name).not.toBeNull();
      expect(withValues?.cite, book.name).not.toBeNull();
      expect(withValues?.location, book.name).toBe(asStored?.location);
      expect(withValues?.location, book.name).toContain(book.quote.place);
      expect(withValues?.quote.replace(/\s+/g, " "), book.name).toBe(
        book.quote.stored.replace(/\s+/g, " "),
      );
      expect(wrong?.cite, book.name).toBeNull();
      for (const each of workedOnly) expect(each?.cite, book.name).toBeNull();
    }

    // A row quoted as it reads where a formula couldn't be worked out is found too.
    const plan = read.documents.find((each) => each.document === "openpyxl plan")?.passages[0];
    const unworked = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: [{ passageId: plan?.passageId, quote: "Looked up\t[no saved value]" }],
        },
      }),
    );
    expect(unworked.citations[0]?.cite).not.toBeNull();

    // A search that finds a row reads its worked-out values too.
    const found = structured<{ passages: { document: string; text: string }[] }>(
      await agent.callTool({ name: "search", arguments: { query: "Fares" } }),
    );
    const fares = found.passages.find((each) => each.document === "openpyxl plan");
    expect(fares?.text).toMatch(lineOf("Fares\t1250\t750\t2000"));
    core.close();
  });

  test("in the conversation's copy of the file, once for the sheet", async () => {
    const library = await libraryOf(async (core, sourceDir) => {
      const added = await addAndProcess(
        core,
        await Promise.all(BOOKS.map((book) => writeSourceFile(sourceDir, book.name, book.bytes))),
      );
      return added.map((doc) => doc.id);
    });
    for (const [index, book] of BOOKS.entries()) {
      const copy = documentTextOf(library.source, library.ids[index] ?? "");
      expect(copy.split(book.lead).length - 1, book.name).toBe(1);
      for (const line of book.lines) expect(copy, book.name).toMatch(lineOf(line));
    }
    library.close();
  });
});

describe("a quote copied with worked-out values", { timeout: 120_000 }, () => {
  test("in a report written from the conversation's copy of the file", async () => {
    const library = await libraryOf(async (core, sourceDir) => {
      const added = await addAndProcess(
        core,
        await Promise.all(BOOKS.map((book) => writeSourceFile(sourceDir, book.name, book.bytes))),
      );
      return added.map((doc) => doc.id);
    });
    for (const [index, book] of BOOKS.entries()) {
      const id = library.ids[index] ?? "";
      const units = library.source.readUnits(id);
      const passages = library.documents.passagesCovering(id, null, null);
      const given: string[] = [];
      const cite = (passageId: string, quote: string) => {
        given.push(quote);
        return { passageId, quote, check: "found", checkReason: null } as Citation;
      };
      const resolve = (quote: string) =>
        resolveReportFileQuote(
          { file: `library/${book.name}.md`, quote },
          {
            lookupFile: () => ({
              kind: "document",
              documentId: id,
              name: book.name,
              contentHash: "h",
              fullRelPath: `library/${book.name}.md`,
            }),
            liveById: new Map([[id, { name: book.name, contentHash: "h" }]]),
            usableInScope: () => true,
            notCited: () => false,
            pageTexts: () => units,
            passagesOf: () => passages,
            citeQuote: cite,
            citeUnit: cite,
          },
        );
      // As a model copies a row: its cells apart by spaces.
      expect(resolve(book.quote.filled.replace(/\t+/g, " ")).kind, book.name).toBe("found");
      expect(given.at(-1)?.replace(/\s+/g, " "), book.name).toBe(
        book.quote.stored.replace(/\s+/g, " "),
      );
      expect(resolve(book.quote.wrong.replace(/\t+/g, " ")).kind, book.name).not.toBe("found");
      for (const quote of book.workedOnly ?? [])
        expect(resolve(quote.replace(/\t+/g, " ")).kind, `${book.name}: ${quote}`).not.toBe(
          "found",
        );
    }
    library.close();
  });
});

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A whole line of the text read, after any marks the line starts with. */
const lineOf = (line: string) => new RegExp(`^(?:\\[[^\\]\\n]*\\] )*${escaped(line)}\\t*$`, "m");

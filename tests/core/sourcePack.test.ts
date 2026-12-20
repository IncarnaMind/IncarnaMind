/**
 * The source pack (#134): the pages a Mind cites as one PDF, from the pages saved when its
 * Citations were made. The printer gets the pack as HTML: a cover list, then a page for each
 * cited Location with its quotes marked and numbered as the Mind numbers its Citations.
 */
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import {
  
  type CitationAttributes,
  type CitationLocation,
  
  type Document,
  FOOTNOTE_NODE,
  PROPOSAL_ATTRIBUTE,
  type Printer,
} from "../../src/core";
import { createTempDataFolder, manualClock, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess,  writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { fakePrinter } from "../helpers/printer";


/** A mark's left, top, width and height, in percent of its picture. */
const place = (style: string) =>
  [...style.matchAll(/(?:left|top|width|height):([^;]+)/g)].map(([, share]) => share).join(" ");

/** What the printer was given for a pack, taken apart. */
function pack(body: string) {
  const cover = body.slice(0, body.indexOf('<section class="pack-page"'));
  const rows = [
    ...cover.matchAll(
      /<tr><td class="pack-number">(\d+)<\/td><td>([^<]*?)( <span class="unverified">[^<]*<\/span>)?<\/td><td class="pack-ref" data-pack="(\d+)"><\/td><\/tr>/g,
    ),
  ].map(([, number, source, unverified, sheet]) => ({
    number: Number(number),
    source,
    unverified: unverified !== undefined,
    sheet: Number(sheet),
  }));
  const sheets = [
    ...body.matchAll(/<section class="pack-page" data-pack="\d+">([\s\S]*?)<\/section>/g),
  ].map(([, html = ""]) => {
    const heading =
      /<h2 class="pack-title"><span class="pack-numbers">([^<]*)<\/span> ([^<]*)<\/h2>/.exec(html);
    return {
      numbers: heading?.[1],
      source: heading?.[2],
      picture: /<img src="data:([^;]+);base64,/.exec(html)?.[1] ?? null,
      marks: [...html.matchAll(/<span class="pack-mark" style="([^"]+)">/g)].map(([, style = ""]) =>
        place(style),
      ),
      badges: [...html.matchAll(/<span class="pack-badge"[^>]*>(\d+)<\/span>/g)].map(([, number]) =>
        Number(number),
      ),
      notes: [...html.matchAll(/<p class="pack-note[^"]*">([^<]*)<\/p>/g)].map(([, note]) => note),
      quotes: [...html.matchAll(/<p class="pack-quote">.*? (“[^<]*”)<\/p>/g)].map(
        ([, quote]) => quote,
      ),
    };
  });
  return { cover, rows, sheets };
}






/** A Citation of a Document's page, as a Mind holds one. */
const citation = (
  document: Pick<Document, "id" | "name" | "contentHash">,
  page: number,
  attributes: Partial<CitationAttributes> = {},
): JSONContent => ({
  type: "citation",
  attrs: {
    passageId: "passage-1",
    documentId: document.id,
    documentName: document.name,
    contentHash: document.contentHash,
    pageFrom: page,
    pageTo: page,
    location: { kind: "page", from: page, to: page } satisfies CitationLocation,
    quote: "Spring tides happen at new moon.",
    check: "found",
    checkReason: null,
    ...attributes,
  },
});

const text = (value: string): JSONContent => ({ type: "text", text: value });
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const footnote = (...content: JSONContent[]): JSONContent => ({ type: FOOTNOTE_NODE, content });

/** A core with three Documents and a Mind, whose cited pages were never saved. */
async function setUp({ printer }: { printer?: Printer } = {}) {
  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const core = startCore(dataDir, { now: manualClock().now, ...(printer && { printer }) });
  const [tides, moon, harbour] = (await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.txt", "Spring tides happen at new moon."),
    await writeSourceFile(sources, "Moon.txt", "The Moon's pull raises the tides."),
    await writeSourceFile(sources, "潮汐.txt", "大潮出现在新月和满月前后。"),
  ])) as [Document, Document, Document];
  const mind = await core.createMind({ title: "Tides" });
  const client = await connectToMind(core, mind.id);
  return { core, mind, client, tides, moon, harbour, sources, dataDir };
}



describe("the source pack: after the file is gone, and without the page", () => {

  test("a Citation whose page wasn't saved gets a page with its quote as words, and says so; a deleted Document is named as it was", async () => {
    const { printed, printer } = fakePrinter();
    const { core, mind, client, tides, moon } = await setUp({ printer });
    writeMind(client, [
      paragraph(text("Spring tides"), citation(tides, 2), text(".")),
      paragraph(
        text("The Moon"),
        citation(moon, 1, { quote: "The Moon's pull raises the tides.", check: "not-found" }),
      ),
    ]);
    await client.settled();
    await core.deleteDocument(moon.id);

    await core.exportMind(mind.id, { format: "source-pack" });

    const { rows, sheets } = pack(printed[0]?.body ?? "");
    expect(rows).toEqual([
      { number: 1, source: "Tides, p. 2", unverified: false, sheet: 0 },
      { number: 2, source: "Moon, p. 1", unverified: true, sheet: 1 },
    ]);
    expect(sheets.map((sheet) => [sheet.numbers, sheet.picture, sheet.marks])).toEqual([
      ["1", null, []],
      ["2", null, []],
    ]);
    const unsaved = "This page wasn’t saved when it was cited, so only the quotes are shown.";
    expect(sheets.map((sheet) => sheet.notes)).toEqual([[unsaved], [unsaved]]);
    expect(sheets.map((sheet) => [sheet.badges, sheet.quotes])).toEqual([
      [[1], ["“Spring tides happen at new moon.”"]],
      [[2], ["“The Moon&#39;s pull raises the tides.”"]],
    ]);
  });

  test("a quote a PDF's line end cut is words on a page that wasn't saved, and a quote with nothing to read it by is joined", async () => {
    const { printed, printer } = fakePrinter();
    const { core, mind, client, tides, moon } = await setUp({ printer });
    writeMind(client, [
      paragraph(
        text("Spring tides"),
        citation(tides, 2, {
          quote: "Spring tides happen at new moon.\nThen, em-\nployment ends.",
        }),
        text("."),
      ),
      paragraph(
        text("The Moon"),
        citation(moon, 1, {
          quote: "The Moon's pull raises the av-\nerage tide.",
          check: "not-found",
        }),
      ),
    ]);
    await client.settled();
    await core.deleteDocument(moon.id);

    await core.exportMind(mind.id, { format: "source-pack" });

    const { sheets } = pack(printed[0]?.body ?? "");
    expect(sheets.map((sheet) => sheet.quotes)).toEqual([
      ["“Spring tides happen at new moon. Then, employment ends.”"],
      ["“The Moon&#39;s pull raises the average tide.”"],
    ]);
  });

  test("a Mind with no Citations has no pack: the preview counts none, and the export says so, in the interface language", async () => {
    const { printed, printer } = fakePrinter();
    const { core, mind, client } = await setUp({ printer });
    writeMind(client, [paragraph(text("Nothing is cited."))]);
    await client.settled();

    expect(await core.previewMindExport(mind.id, { format: "source-pack" })).toMatchObject({
      fileName: "Tides - source pack.pdf",
      citations: 0,
    });
    await expect(core.exportMind(mind.id, { format: "source-pack" })).rejects.toThrow(
      "No Citations yet, so no cited pages to export.",
    );
    await core.updateSettings({ user: { language: "zh-CN" } });
    await expect(core.exportMind(mind.id, { format: "source-pack" })).rejects.toThrow(
      "还没有引用，没有可导出的引用页面。",
    );
    expect(printed).toEqual([]);
  });

  test("a pack the printer couldn't lay out saves nothing, and says the PDF wasn't laid out", async () => {
    const { core, mind, client, tides, sources } = await setUp({
      printer: {
        print: async () => {
          throw new Error("The PDF took too long to lay out.");
        },
      },
    });
    writeMind(client, [paragraph(text("Spring tides"), citation(tides, 2))]);
    await client.settled();
    await core.setOutputLocation(sources);

    await expect(core.saveMindExport(mind.id, { format: "source-pack" })).rejects.toMatchObject({
      name: "PdfLayoutError",
      message: "Couldn’t lay out the PDF.",
      wording: { key: "error.pdf.notLaidOut" },
      cause: new Error("The PDF took too long to lay out."),
    });
    expect(readdirSync(sources).filter((name) => name.endsWith(".pdf"))).toEqual([]);
  });

  test("a pack is refused where nothing can print a PDF", async () => {
    const { core, mind, client, tides } = await setUp();
    writeMind(client, [paragraph(text("Tides"), citation(tides, 2))]);
    await client.settled();

    await expect(core.exportMind(mind.id, { format: "source-pack" })).rejects.toMatchObject({
      wording: { key: "error.checkRecord.noPdf" },
    });
  });
});

describe("the source pack: the numbers of the Mind's Citations", () => {
  /** Two Citations side by side, a footnote of the User's, one Citation on its own, and the first again. */
  async function numbered(style: "numbered" | "chicago-notes" | "apa") {
    const { printed, printer } = fakePrinter();
    const { core, mind, client, tides, moon, harbour } = await setUp({ printer });
    writeMind(client, [
      paragraph(
        text("Tides "),
        citation(tides, 2),
        text(" "),
        citation(moon, 2),
        text(" rise"),
        footnote(text("Mine.")),
        text(". Harbours "),
        citation(harbour, 2),
      ),
      paragraph(text("Again"), citation(tides, 2)),
    ]);
    await client.settled();
    await core.setMindCitationStyle(mind.id, style);
    await core.exportMind(mind.id, { format: "source-pack" });
    const { rows, sheets } = pack(printed[0]?.body ?? "");
    return {
      cover: rows.map((row) => row.number),
      pages: sheets.map((sheet) => `${sheet.source?.split(",")[0]} ${sheet.numbers}`),
    };
  }

  // The same Mind, numbered as every surface numbers it (tests/renderer/citationClusters.test.ts).
  test("Numbered: one footnote for each source and place, the User's footnote one too", async () => {
    expect(await numbered("numbered")).toEqual({
      cover: [1, 2, 4],
      pages: ["Tides 1", "Moon 2", "潮汐 4"],
    });
  });

  test("a note style: Citations side by side are one note, one number", async () => {
    expect(await numbered("chicago-notes")).toEqual({
      cover: [1, 3, 4],
      pages: ["Tides 1, 4", "Moon 1", "潮汐 3"],
    });
  });

  test("a style that cites in the text: the Citations are numbered among themselves", async () => {
    expect(await numbered("apa")).toEqual({
      cover: [1, 2, 3, 4],
      pages: ["Tides 1, 4", "Moon 2", "潮汐 3"],
    });
  });
});

describe("the source pack: Chinese, a huge Mind, and the file", () => {

  test("a Mind of 300 Citations of as many Locations gets 300 pages and a cover list of 300 rows", async () => {
    const { printed, printer } = fakePrinter();
    const { core, mind, client, tides } = await setUp({ printer });
    writeMind(
      client,
      Array.from({ length: 300 }, (_, index) =>
        paragraph(text(`Claim ${index + 1}`), citation(tides, index + 1)),
      ),
    );
    await client.settled();

    await core.exportMind(mind.id, { format: "source-pack" });

    const { rows, sheets } = pack(printed[0]?.body ?? "");
    expect(rows.map((row) => row.number)).toEqual(Array.from({ length: 300 }, (_, i) => i + 1));
    expect(sheets.map((sheet) => sheet.numbers)).toEqual(
      Array.from({ length: 300 }, (_, i) => String(i + 1)),
    );
  });

  test("saved, the file's fingerprint is recorded as a source pack's; saved again it takes the next free name", async () => {
    const { printer } = fakePrinter();
    const { core, mind, client, tides, sources, dataDir } = await setUp({ printer });
    writeMind(client, [paragraph(text("Spring tides"), citation(tides, 2))]);
    await client.settled();
    await core.setOutputLocation(sources);

    const first = await core.saveMindExport(mind.id, { format: "source-pack" });
    const second = await core.saveMindExport(mind.id, { format: "source-pack" });

    expect(first).toMatchObject({
      status: "saved",
      file: { name: "Tides - source pack.pdf" },
      citations: 1,
    });
    expect(second).toMatchObject({ status: "saved", file: { name: "Tides - source pack 2.pdf" } });
    expect(
      readdirSync(sources)
        .filter((name) => name.endsWith(".pdf"))
        .sort(),
    ).toEqual(["Tides - source pack 2.pdf", "Tides - source pack.pdf"]);
    // Checks leave it out of their evidence wherever it goes (#80): one fingerprint, for the same bytes.
    expect(queryDatabase(dataDir, "SELECT content_hash, kind FROM own_files")).toEqual([
      {
        content_hash: createHash("sha256").update("%PDF-stand-in").digest("hex"),
        kind: "source-pack",
      },
    ]);
  });
});

describe("the source pack: a waiting change and a quote said twice (#2292)", () => {
  /** A pack of a TXT cited at page 1, each Citation as given, and its body read back. */
  async function packOf(cites: readonly { quote: string; pending?: boolean }[]) {
    const { printed, printer } = fakePrinter();
    const core = startCore(await createTempDataFolder(), { now: manualClock().now, printer });
    const sources = await createTempDataFolder();
    const path = await writeSourceFile(sources, "Tides.txt", "The tide rises twice a day.");
    const [tides] = await addAndProcess(core, [path]);
    const mind = await core.createMind({ title: "Memo" });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      cites.map(({ quote, pending }, index) => ({
        type: "paragraph",
        content: [
          text(`Sentence ${index + 1}.`),
          {
            type: "citation",
            attrs: {
              passageId: "passage-1",
              documentId: tides?.id ?? "",
              documentName: "Tides",
              contentHash: tides?.contentHash ?? null,
              pageFrom: 1,
              pageTo: 1,
              quote,
              check: "found",
              checkReason: null,
              ...(pending && {
                [PROPOSAL_ATTRIBUTE]: {
                  id: `pending-${index}`,
                  request: "request",
                  kind: "insert",
                },
              }),
            },
          },
        ],
      })),
    );
    await client.settled();
    await core.exportMind(mind.id, { format: "source-pack" });
    return pack(printed[0]?.body ?? "");
  }

  test("a Citation a change still waiting adds is in the pack, with a note of its own", async () => {
    const quote = "The tide rises twice a day.";
    const { rows, sheets } = await packOf([{ quote, pending: true }, { quote }]);
    // Before, the waiting Citation was left out of the pack, so its note had no mark at all.
    expect(rows.map((row) => row.number)).toEqual([1, 2]);
    expect(sheets[0]?.badges).toEqual([1, 2]);
  });

  test("two Citations of one place with one quote say it once, under its one number", async () => {
    const quote = "The tide rises twice a day.";
    const { rows, sheets } = await packOf([{ quote }, { quote }]);
    expect(rows.map((row) => row.number)).toEqual([1]);
    expect(sheets[0]?.badges).toEqual([1]);
    expect(sheets[0]?.quotes).toHaveLength(1);
  });
});

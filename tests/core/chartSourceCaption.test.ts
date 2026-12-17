/**
 * A Chart's sources take no number in any file (#2412): the Note shows none for them, so Word, the
 * PDF and Markdown write them as a plain caption under the Chart, naming each Document and its
 * place, and every Citation reads the same number in the Note, the files, Copy with Citations and
 * the source pack. A failed check of a Chart's source still says so in every file. Through the
 * core's exports, as the app makes them.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { CHART_NODE, type Core, type Language } from "../../src/core";
import { numberFootnotes } from "../../src/renderer/src/editor/citationNumbers";
import { citationsIn, noteNumbers } from "../../src/renderer/src/editor/copyNotes";
import type { NodeJSON } from "../../src/shared/blockJson";
import { chartFromTable, gridOfTable } from "../../src/shared/charts";
import type { PrintDocument } from "../../src/shared/printDocument";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { footnotesOf, paragraphsOf, part, shownMarks, unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { fakePrinter } from "../helpers/printer";

interface Source {
  id: string;
  name: string;
  contentHash: string;
}

/** A Citation of a source's page; "not-found" is a failed check. */
const cite = (
  source: Source,
  page: number,
  check: "found" | "not-found" = "found",
): JSONContent => ({
  type: "citation",
  attrs: {
    passageId: randomUUID(),
    documentId: source.id,
    documentName: source.name,
    contentHash: source.contentHash,
    pageFrom: page,
    pageTo: page,
    quote: "A quoted sentence.",
    check,
    checkReason: null,
  },
});
const words = (value: string): JSONContent => ({ type: "text", text: value });
const said = (value: string, ...cites: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content: [words(value), ...cites],
});

/** A Chart of revenue by quarter, each value cited as given, or not cited with null. */
function chart(values: [Source | null, ("found" | "not-found")?][]): JSONContent {
  const cell = (type: string, content: JSONContent[]) => ({
    type,
    attrs: { colspan: 1, rowspan: 1 },
    content: [{ type: "paragraph", content }],
  });
  const table = {
    type: "table",
    content: [
      {
        type: "tableRow",
        content: [cell("tableHeader", [words("Quarter")]), cell("tableHeader", [words("Revenue")])],
      },
      ...values.map(([source, check], at) => ({
        type: "tableRow",
        content: [
          cell("tableCell", [words(`Q${at + 1}`)]),
          cell("tableCell", [words(`${10 + at} `), ...(source ? [cite(source, 1, check)] : [])]),
        ],
      })),
    ],
  };
  const made = chartFromTable(gridOfTable(table as NodeJSON), {
    blockId: null,
    title: "Revenue",
    language: "en",
  });
  if (!made) throw new Error("The table made no Chart.");
  return { type: CHART_NODE, attrs: { id: randomUUID(), ...made } };
}

interface Library {
  core: Core;
  client: MindClient;
  mindId: string;
  printed: PrintDocument[];
  alpha: Source;
  beta: Source;
  gamma: Source;
}

async function library(language: Language = "en"): Promise<Library> {
  const { printed, printer } = fakePrinter();
  const core = startCore(await createTempDataFolder(), { now: manualClock().now, printer });
  await core.updateSettings({ user: { language } });
  const folder = await createTempDataFolder();
  const [alpha, beta, gamma] = await addAndProcess(core, [
    await writeSourceFile(folder, "Alpha.txt", "Alpha says one."),
    await writeSourceFile(folder, "Beta.txt", "Beta says two."),
    await writeSourceFile(folder, "Gamma.txt", "Gamma says three."),
  ]);
  if (!alpha || !beta || !gamma) throw new Error("The Documents weren't added.");
  const mind = await core.createMind({ title: "Memo" });
  const client = await connectToMind(core, mind.id);
  return { core, client, mindId: mind.id, printed, alpha, beta, gamma };
}

const decoded = (data: Uint8Array | string) =>
  typeof data === "string" ? data : new TextDecoder().decode(data);

/** The numbers each surface shows at the Note's Citations, and the Chart's caption in each file. */
async function surfaces(at: Library, blocks: JSONContent[], language: Language = "en") {
  writeMind(at.client, blocks);
  await at.client.settled();
  const documents = await at.core.listDocuments();
  const doc = readMind(at.client);

  const word = unzip(
    (await at.core.exportMind(at.mindId, { format: "docx", commentFailedChecks: true })).data,
  );
  const wordText = part(word, "word/document.xml");
  await at.core.exportMind(at.mindId, { format: "pdf" });
  const pdf = at.printed.at(-1)?.body ?? "";
  const pdfNotes = at.printed.at(-1)?.notes ?? [];
  const markdown = decoded((await at.core.exportMind(at.mindId, { format: "markdown" })).data);
  await at.core.exportMind(at.mindId, { format: "source-pack" });
  const pack = at.printed.at(-1)?.body ?? "";

  const captionLine = /^(Source|数据来源)/;
  return {
    note: numberFootnotes(doc, "numbered", { documents }).citations.map((each) => each.number),
    copy: noteNumbers(citationsIn(doc.content), { language, documents, kept: [] }),
    word: shownMarks(wordText).map((each) => each.shows),
    wordNotes: footnotesOf(part(word, "word/footnotes.xml")),
    pdf: [...pdf.matchAll(/<sup class="note-ref" data-note="(\d+)"/g)].map((found) =>
      Number(found[1]),
    ),
    markdown: [...markdown.matchAll(/\[\^(\d+)\](?!:)/g)].map((found) => Number(found[1])),
    pack: [...pack.matchAll(/<td class="pack-number">(\d+)<\/td>/g)].map((found) =>
      Number(found[1]),
    ),
    captions: {
      word: paragraphsOf(wordText)
        .filter((each) => each.style === "Caption" && captionLine.test(each.text))
        .map((each) => each.text),
      pdf: [...pdf.matchAll(/<p class="caption chart-sources">(.*?)<\/p>/g)].map((found) =>
        (found[1] ?? "").replace(/<[^>]+>/g, "").replaceAll("&amp;", "&"),
      ),
      markdown: markdown.split("\n").filter((line) => captionLine.test(line)),
    },
    wordText,
    pdfNotes,
    pdfText: pdf.replace(/<[^>]+>/g, "").replace(/\s+/g, " "),
    comments: word.has("word/comments.xml") ? part(word, "word/comments.xml") : "",
  };
}

/** Every surface reads `numbers` at the Note's Citations; the pack lists each place once. */
function readTheSame(read: Awaited<ReturnType<typeof surfaces>>, numbers: number[]) {
  expect(read.note).toEqual(numbers);
  expect(read.copy).toEqual(numbers);
  expect(read.word).toEqual(numbers);
  expect(read.pdf).toEqual(numbers);
  expect(read.markdown).toEqual(numbers);
  expect(read.pack).toEqual([...new Set(numbers)]);
  // No marker without its note, and no note without its marker.
  expect(Object.keys(read.wordNotes)).toHaveLength(new Set(numbers).size);
}

describe("a Chart's sources in the files (#2412)", () => {
  test.each([
    ["en", "Source: Alpha, p. 1; Beta, p. 1.", { "1": "Gamma, p. 1" }],
    ["zh-CN", "数据来源：Alpha，第 1 页；Beta，第 1 页。", { "1": "Gamma，第 1 页" }],
  ] as const)(
    "a Chart citing two Documents, then a Citation of a third, read 1 everywhere in %s",
    async (language, caption, notes) => {
      const at = await library(language);
      const read = await surfaces(
        at,
        [chart([[at.alpha], [at.beta]]), said("Later.", cite(at.gamma, 1))],
        language,
      );
      readTheSame(read, [1]);
      expect(read.wordNotes).toEqual(notes);
      expect(read.captions).toEqual({ word: [caption], pdf: [caption], markdown: [caption] });
    },
  );

  test("two Charts, then a Citation of a Document the second one charts", async () => {
    const at = await library();
    const read = await surfaces(at, [
      chart([[at.alpha], [at.beta]]),
      chart([[at.beta], [at.gamma]]),
      said("Later.", cite(at.gamma, 1)),
    ]);
    readTheSame(read, [1]);
    expect(read.captions.word).toEqual([
      "Source: Alpha, p. 1; Beta, p. 1.",
      "Source: Beta, p. 1; Gamma, p. 1.",
    ]);
  });

  test("a Chart between two Citations moves no number after it", async () => {
    const at = await library();
    const read = await surfaces(at, [
      said("First.", cite(at.gamma, 1)),
      chart([[at.alpha], [at.beta]]),
      said("Later.", cite(at.beta, 2)),
    ]);
    readTheSame(read, [1, 2]);
  });

  test("a later Citation of a Chart's own source and place has a note of its own", async () => {
    const at = await library();
    const read = await surfaces(at, [
      chart([[at.alpha], [at.beta]]),
      said("Later.", cite(at.alpha, 1)),
    ]);
    readTheSame(read, [1]);
    expect(read.wordNotes).toEqual({ "1": "Alpha, p. 1" });
  });

  // protects=in a citation style, numeric or note, a Chart's sources take no number and no entry, as in the Note; fails_when=the style numbers or lists them, so a later Citation reads higher in the file
  test.each(["ieee", "chicago-notes"] as const)(
    "in %s, a Chart's sources are named in its caption and the style numbers and lists only the rest",
    async (style) => {
      const at = await library();
      await at.core.setMindCitationStyle(at.mindId, style);
      const read = await surfaces(at, [
        chart([[at.alpha], [at.beta, "not-found"]]),
        said("Later.", cite(at.gamma, 1)),
      ]);
      const caption = "Source: Alpha, p. 1; Beta, p. 1 [unverified].";
      expect(read.captions).toEqual({ word: [caption], pdf: [caption], markdown: [caption] });
      // Each source is named once, in the caption: the style numbers, notes and lists only Gamma.
      expect(read.pdfText.match(/Alpha/g)).toHaveLength(1);
      expect(read.pdfText.match(/Beta/g)).toHaveLength(1);
      if (style === "ieee") {
        expect(read.pdfText).toContain("Later.[1, p. 1]");
        expect(read.pdfText).toContain("[1] Gamma.");
      } else {
        expect(read.wordNotes).toEqual({ "1": "“Gamma,” n.d., 1." });
        expect(read.pdfNotes).toEqual(["“Gamma,” n.d., 1."]);
      }
    },
  );

  test("ten values from three places name each place once, in the order they first appear", async () => {
    const at = await library();
    const { alpha, beta, gamma } = at;
    const read = await surfaces(at, [
      chart([
        [beta],
        [alpha],
        [beta, "not-found"],
        [gamma],
        [alpha],
        [beta],
        [gamma],
        [alpha],
        [beta],
        [gamma],
      ]),
      said("Later.", cite(alpha, 2)),
    ]);
    readTheSame(read, [1]);
    expect(read.wordNotes).toEqual({ "1": "Alpha, p. 2" });
    // Beta has a good value and a failed one: the place says unverified.
    const caption = "Source: Beta, p. 1 [unverified]; Alpha, p. 1; Gamma, p. 1.";
    expect(read.captions).toEqual({ word: [caption], pdf: [caption], markdown: [caption] });
  });

  test("a Chart's source whose check failed is marked in every file, and commented in Word", async () => {
    const at = await library();
    const read = await surfaces(at, [
      chart([[at.alpha], [at.beta, "not-found"]]),
      said("Later.", cite(at.gamma, 1)),
    ]);
    readTheSame(read, [1]);
    const caption = "Source: Alpha, p. 1; Beta, p. 1 [unverified].";
    expect(read.captions).toEqual({ word: [caption], pdf: [caption], markdown: [caption] });
    // The comment sits on that source's words in the caption, not on the other's.
    const line = read.wordText.slice(
      read.wordText.lastIndexOf("<w:p>", read.wordText.indexOf("Alpha, p. 1")),
    );
    const start = line.indexOf("<w:commentRangeStart");
    expect(start).toBeGreaterThan(line.indexOf("Alpha, p. 1"));
    expect(start).toBeLessThan(line.indexOf("Beta, p. 1"));
    expect(line.indexOf("<w:commentRangeEnd")).toBeGreaterThan(line.indexOf("Beta, p. 1"));
    expect(read.comments).toContain("Beta, p. 1");
    expect(read.comments).not.toContain("Alpha, p. 1");
  });

  test("a Chart with a value that has no Citation keeps saying so, and gains no Citation", async () => {
    const at = await library();
    const read = await surfaces(at, [
      chart([[at.alpha], [null]]),
      said("Later.", cite(at.gamma, 1)),
    ]);
    readTheSame(read, [1]);
    const caption = "Source: Alpha, p. 1. 1 value has no Citation.";
    expect(read.captions).toEqual({ word: [caption], pdf: [caption], markdown: [caption] });
  });
});

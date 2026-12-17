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
import { CHART_NODE, type Core, type Language, MIND_SETTINGS_FIELD } from "../../src/core";
import { numberFootnotes } from "../../src/renderer/src/editor/citationNumbers";
import { citationsIn, noteNumbers } from "../../src/renderer/src/editor/copyNotes";
import type { NodeJSON } from "../../src/shared/blockJson";
import { chartFromTable, gridOfTable } from "../../src/shared/charts";
import { setBibliographyShown } from "../../src/shared/mindBibliography";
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
    markdownText: markdown,
    wordParagraphs: paragraphsOf(wordText).map((each) => each.text),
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
  const numericShapes = [
    {
      shape: "the Chart, then a Citation",
      blocks: (at: Library) => [chart([[at.alpha], [at.beta]]), said("Later.", cite(at.gamma, 1))],
      text: "Later.[1, p. 1]",
      listed: "[1] Gamma.",
      lead: "Later.",
      entry: "Gamma. Cited: p. 1",
    },
    {
      shape: "a Citation, then the Chart",
      blocks: (at: Library) => [
        said("Earlier.", cite(at.gamma, 1)),
        chart([[at.alpha], [at.beta]]),
      ],
      text: "Earlier.[1, p. 1]",
      listed: "[1] Gamma.",
      lead: "Earlier.",
      entry: "Gamma. Cited: p. 1",
    },
    {
      shape: "a Document cited by both",
      blocks: (at: Library) => [chart([[at.alpha], [at.beta]]), said("Later.", cite(at.alpha, 2))],
      text: "Later.[1, p. 2]",
      listed: "[1] Alpha.",
      lead: "Later.",
      entry: "Alpha. Cited: p. 2",
    },
  ];

  test.each(numericShapes)(
    "in IEEE, $shape: the caption names the Chart's sources, and only the text's Citation is numbered and listed",
    async ({ blocks, text, listed }) => {
      const at = await library();
      await at.core.setMindCitationStyle(at.mindId, "ieee");
      const read = await surfaces(at, blocks(at));
      const caption = "Source: Alpha, p. 1; Beta, p. 1.";
      expect(read.captions).toEqual({ word: [caption], pdf: [caption], markdown: [caption] });
      const files = {
        word: read.wordParagraphs.join("\n").replaceAll("\t", " "),
        pdf: read.pdfText,
        markdown: read.markdownText.replaceAll("\\[", "[").replaceAll("\\]", "]"),
      };
      for (const file of Object.values(files)) {
        expect(file).toContain(text);
        expect(file).toContain(listed);
        expect(file).not.toContain("[2");
        // Beta, cited only by the Chart, is named in its caption and nowhere else.
        expect(file.match(/Beta/g)).toHaveLength(1);
      }
      expect(read.wordNotes).toEqual({});
      expect(read.pdfNotes).toEqual([]);
    },
  );

  test.each(["vancouver", "gb-t-7714-2015-numeric", "gb-t-7714-2025-numeric"])(
    "in %s, the caption names a Chart's sources by Document and place",
    async (style) => {
      const at = await library();
      await at.core.setMindCitationStyle(at.mindId, style);
      const read = await surfaces(at, numericShapes[0]?.blocks(at) ?? []);
      const caption = "Source: Alpha, p. 1; Beta, p. 1.";
      expect(read.captions).toEqual({ word: [caption], pdf: [caption], markdown: [caption] });
    },
  );

  test("in APA, a Document cited only by a Chart keeps its words in the caption and its entry in the References, and takes no note", async () => {
    const at = await library();
    await at.core.setMindCitationStyle(at.mindId, "apa");
    const read = await surfaces(at, numericShapes[0]?.blocks(at) ?? []);
    const caption = "Source: (Alpha, n.d., p. 1; Beta, n.d., p. 1).";
    expect(read.captions).toEqual({
      word: [caption],
      pdf: [caption],
      markdown: ["Source: (*Alpha*, n.d., p. 1; *Beta*, n.d., p. 1)."],
    });
    expect(read.pdfText).toContain("ReferencesAlpha.Beta.Gamma.");
    expect(read.wordParagraphs.slice(-4)).toEqual(["References", "Alpha.", "Beta.", "Gamma."]);
    expect(read.markdownText).toContain("## References\n\nAlpha.\n\nBeta.\n\nGamma.\n");
    expect(read.wordNotes).toEqual({});
    expect(read.pdfNotes).toEqual([]);
  });

  test.each(numericShapes)(
    "in Numbered as a list, and with its Bibliography shown, $shape: the Chart's sources take no number and no entry",
    async ({ blocks, lead, entry }) => {
      const at = await library();
      writeMind(at.client, blocks(at));
      await at.client.settled();
      const wordOf = async (citationPlace?: "list") =>
        paragraphsOf(
          part(
            unzip((await at.core.exportMind(at.mindId, { format: "docx", citationPlace })).data),
            "word/document.xml",
          ),
        ).map((each) => each.text);
      const pdfOf = async (citationPlace?: "list") => {
        await at.core.exportMind(at.mindId, { format: "pdf", citationPlace });
        return (at.printed.at(-1)?.body ?? "").replace(/<[^>]+>/g, "");
      };
      const caption = "Source: Alpha, p. 1; Beta, p. 1.";

      const listWord = await wordOf("list");
      const listPdf = await pdfOf("list");
      expect(listWord).toContain(caption);
      expect(listWord).toContain(`${lead}[1]`);
      expect(listWord.at(-1)).toBe(`[1]\t${entry}`);
      expect(listPdf).toContain(caption);
      expect(listPdf).toContain(`${lead}[1]`);
      expect(listPdf).toMatch(new RegExp(`Bibliography\\[1\\] ${entry}$`));

      setBibliographyShown(at.client.doc.getMap(MIND_SETTINGS_FIELD), true);
      await at.client.settled();
      const shownWord = await wordOf();
      const shownPdf = await pdfOf();
      expect(shownWord.slice(-2)).toEqual(["Bibliography", entry]);
      expect(shownPdf).toMatch(new RegExp(`Bibliography${entry}$`));

      // Beta, cited only by the Chart, is named in its caption and nowhere else.
      for (const file of [listWord.join("\n"), listPdf, shownWord.join("\n"), shownPdf]) {
        expect(file.match(/Beta/g)).toHaveLength(1);
        expect(file).not.toContain("[2");
      }
    },
  );

  test.each([
    {
      shape: "a Chart, then a note of its work",
      style: "oscola",
      blocks: (at: Library) => [chart([[at.alpha]]), said("Later.", cite(at.alpha, 1))],
      caption: "Source: ‘Alpha’ 1.",
      notes: { "1": "‘Alpha’ 1." },
    },
    {
      shape: "a note, a Chart of the same work, a note",
      style: "oscola",
      blocks: (at: Library) => [
        said("First.", cite(at.alpha, 1)),
        chart([[at.alpha]]),
        said("Later.", cite(at.alpha, 1)),
      ],
      caption: "Source: ‘Alpha’ 1.",
      notes: { "1": "‘Alpha’ 1.", "2": "ibid." },
    },
    {
      shape: "a note, a Chart of another work, a note",
      style: "oscola",
      blocks: (at: Library) => [
        said("First.", cite(at.alpha, 1)),
        chart([[at.beta]]),
        said("Later.", cite(at.alpha, 1)),
      ],
      caption: "Source: ‘Beta’ 1.",
      notes: { "1": "‘Alpha’ 1.", "2": "ibid." },
    },
    {
      shape: "a Chart, then a note of its work",
      style: "chicago-notes",
      blocks: (at: Library) => [chart([[at.alpha]]), said("Later.", cite(at.alpha, 1))],
      caption: "Source: “Alpha,” n.d., 1.",
      notes: { "1": "“Alpha,” n.d., 1." },
    },
  ])(
    "in $style, $shape: the caption names its sources in full and the notes read as if the Chart weren't there",
    async ({ style, blocks, caption, notes }) => {
      const at = await library();
      await at.core.setMindCitationStyle(at.mindId, style);
      const read = await surfaces(at, blocks(at));
      expect(read.captions).toEqual({ word: [caption], pdf: [caption], markdown: [caption] });
      expect(read.wordNotes).toEqual(notes);
      expect(read.pdfNotes).toEqual(Object.values(notes));
      // A work cited only by the Chart keeps its entry.
      expect(read.wordParagraphs).toContain(caption.includes("Beta") ? "Beta." : "Alpha.");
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

  test("in a note style, a failed source the style ends with a full stop takes no second one", async () => {
    const at = await library();
    await at.core.setMindCitationStyle(at.mindId, "oscola");
    const read = await surfaces(at, [
      chart([[at.alpha, "not-found"]]),
      said("Later.", cite(at.alpha, 1)),
    ]);
    const caption = "Source: ‘Alpha’ 1. [unverified]";
    const markdown = "Source: ‘Alpha’ 1. \\[unverified\\]";
    expect(read.captions).toEqual({ word: [caption], pdf: [caption], markdown: [markdown] });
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

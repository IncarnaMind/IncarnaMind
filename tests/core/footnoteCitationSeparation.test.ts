/**
 * Citations inside exported footnotes stay cleanly separated from the surrounding sentence across
 * Word (.docx), PDF (print HTML), and web page (.html), matching each citation style's body-text
 * form (in-text parenthetical, in-text numeric, raised numeric, note style, numbered footnotes,
 * and numbered list), in English and Chinese.
 */
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import type { CitationLocation, Document, ReferencePatch } from "../../src/core";
import { FOOTNOTE_NODE, MIND_CONTENT_FIELD } from "../../src/core/api";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { footnotesOf, paragraphsOf, part, shownMarks, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { editMind, writeMind } from "../helpers/minds";
import {
  paragraph as docxParagraph,
  run as docxRun,
  table as docxTable,
  wordFile,
} from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const KAHNEMAN: ReferencePatch = {
  type: "article-journal",
  title: "Prospect theory: An analysis of decision under risk",
  authors: [
    { family: "Kahneman", given: "Daniel" },
    { family: "Tversky", given: "Amos" },
  ],
  issued: "1979-03",
  containerTitle: "Econometrica",
  volume: "47",
  issue: "2",
  pages: "263–291",
  language: "en",
};

const QIAN: ReferencePatch = {
  type: "article-journal",
  title: "一个科学新领域——开放的复杂巨系统及其方法论",
  authors: [{ literal: "钱学森" }, { literal: "于景元" }],
  issued: "1990",
  containerTitle: "自然杂志",
  volume: "13",
  issue: "1",
  pages: "3–10",
  language: "zh",
};

const text = (value: string): JSONContent => ({ type: "text", text: value });
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const footnote = (...content: JSONContent[]): JSONContent => ({
  type: FOOTNOTE_NODE,
  attrs: { id: randomUUID() },
  content,
});
const citation = (doc: Document, location: CitationLocation): JSONContent => ({
  type: "citation",
  attrs: {
    documentId: doc.id,
    documentName: doc.name,
    contentHash: doc.contentHash,
    location,
    quote: "verified",
    check: "found",
    checkReason: null,
  },
});

async function setUp(language: "en" | "zh-CN" = "en") {
  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const printed: { body: string; notes: string[] }[] = [];
  const core = startCore(dataDir, {
    now: manualClock().now,
    printer: {
      print: async ({ body, notes }) => {
        printed.push({ body, notes });
        return new Uint8Array([0x25, 0x50, 0x44, 0x46]);
      },
    },
  });
  await core.updateSettings({ user: { language } });
  const paths = await Promise.all([
    writeSourceFile(sources, "prospect.txt", "Field readings were verified with a dial gauge."),
    writeSourceFile(sources, "qian.txt", "现场读数经数显千分表核实。"),
  ]);
  const added = await addAndProcess(core, paths);
  const prospect = await core.updateReference(
    (added.find((each) => each.name === "prospect") as Document).id,
    KAHNEMAN,
  );
  const qian = await core.updateReference(
    (added.find((each) => each.name === "qian") as Document).id,
    QIAN,
  );
  const mind = await core.createMind({ title: "Site Report" });
  const client = await connectToMind(core, mind.id);
  return { core, mind, client, prospect, qian, printed };
}

async function exportAll(
  core: Awaited<ReturnType<typeof setUp>>["core"],
  mindId: string,
  printed: { body: string; notes: string[] }[],
  extra: { citationPlace?: "footnotes" | "list" } = {},
) {
  const docx = unzip((await core.exportMind(mindId, { format: "docx", ...extra })).data);
  const docxNotes = Object.values(footnotesOf(part(docx, "word/footnotes.xml")));

  printed.length = 0;
  await core.exportMind(mindId, { format: "pdf", ...extra });
  const pdfNotes = (printed.at(-1)?.notes ?? []).map((n) =>
    n.replace(/<[^>]+>/g, "").replaceAll("&amp;", "&"),
  );
  const pdfNotesHtml = printed.at(-1)?.notes ?? [];

  const html = new TextDecoder()
    .decode((await core.exportMind(mindId, { format: "html", ...extra })).data)
    .replaceAll("&amp;", "&");
  return { docxNotes, pdfNotes, pdfNotesHtml, html };
}

describe("Citation separation inside exported footnotes (Word, PDF, web page)", () => {
  test("Numbered (footnotes): wraps inline citation in parentheses with a space in English and full-width in Chinese", async () => {
    const en = await setUp("en");
    writeMind(en.client, [
      paragraph(
        text("Settlement totaled 24.0 mm"),
        footnote(
          text("Field readings were verified with a calibrated digital dial gauge"),
          citation(en.prospect, { kind: "page", from: 270, to: 270 }),
          text("."),
        ),
        text("."),
      ),
    ]);
    await en.client.settled();
    const enOut = await exportAll(en.core, en.mind.id, en.printed);
    const enExpected =
      "Field readings were verified with a calibrated digital dial gauge (prospect, p. 270).";
    expect(enOut.docxNotes).toContain(enExpected);
    expect(enOut.pdfNotes).toContain(enExpected);
    expect(enOut.html).toContain(enExpected);

    const zh = await setUp("zh-CN");
    await zh.core.setMindCitationStyle(zh.mind.id, "numbered");
    writeMind(zh.client, [
      paragraph(
        text("沉降合计 24.0 毫米"),
        footnote(
          text("现场读数经数显千分表核实"),
          citation(zh.qian, { kind: "page", from: 5, to: 5 }),
          text("。"),
        ),
        text("。"),
      ),
    ]);
    await zh.client.settled();
    const zhOut = await exportAll(zh.core, zh.mind.id, zh.printed);
    const zhExpected = "现场读数经数显千分表核实（qian，第 5 页）。";
    expect(zhOut.docxNotes).toContain(zhExpected);
    expect(zhOut.pdfNotes).toContain(zhExpected);
    expect(zhOut.html).toContain(zhExpected);
  });

  test("Numbered (list): uses [1] with body-text spacing inside a footnote", async () => {
    const { core, mind, client, prospect, printed } = await setUp("en");
    writeMind(client, [
      paragraph(
        text("Settlement totaled 24.0 mm"),
        footnote(
          text("Field readings were verified with a dial gauge"),
          citation(prospect, { kind: "page", from: 270, to: 270 }),
          text("."),
        ),
        text("."),
      ),
    ]);
    await client.settled();
    const out = await exportAll(core, mind.id, printed, { citationPlace: "list" });
    const expected = "Field readings were verified with a dial gauge [1].";
    expect(out.docxNotes).toContain(expected);
    expect(out.pdfNotes).toContain(expected);
    // HTML always renders footnote citations inline in parentheses.
    expect(out.html).toContain(
      "Field readings were verified with a dial gauge (prospect, p. 270).",
    );
  });

  test("APA (author-date) uses the same parenthetical citation inside a footnote as in body text", async () => {
    const { core, mind, client, prospect, printed } = await setUp("en");
    await core.setMindCitationStyle(mind.id, "apa");
    writeMind(client, [
      paragraph(
        text("Settlement totaled 24.0 mm"),
        footnote(
          text("Field readings were verified with a dial gauge"),
          citation(prospect, { kind: "page", from: 270, to: 270 }),
          text("."),
        ),
        text("."),
      ),
    ]);
    await client.settled();
    const out = await exportAll(core, mind.id, printed);
    const expected =
      "Field readings were verified with a dial gauge (Kahneman & Tversky, 1979, p. 270).";
    expect(out.docxNotes).toContain(expected);
    expect(out.pdfNotes).toContain(expected);
    expect(out.html).toContain(expected);
  });

  test("IEEE (numeric) and GB/T 7714 numeric match body-text markers inside a footnote", async () => {
    const ieee = await setUp("en");
    await ieee.core.setMindCitationStyle(ieee.mind.id, "ieee");
    writeMind(ieee.client, [
      paragraph(
        text("Settlement totaled 24.0 mm"),
        footnote(
          text("Field readings were verified with a dial gauge"),
          citation(ieee.prospect, { kind: "page", from: 270, to: 270 }),
          text("."),
        ),
        text("."),
      ),
    ]);
    await ieee.client.settled();
    const ieeeOut = await exportAll(ieee.core, ieee.mind.id, ieee.printed);
    expect(ieeeOut.docxNotes[0]).toBe(
      "Field readings were verified with a dial gauge [1, p. 270].",
    );
    expect(ieeeOut.pdfNotes[0]).toBe("Field readings were verified with a dial gauge [1, p. 270].");
    expect(ieeeOut.html).toContain("Field readings were verified with a dial gauge [1, p. 270].");

    const gbt = await setUp("zh-CN");
    await gbt.core.setMindCitationStyle(gbt.mind.id, "gb-t-7714-2015-numeric");
    writeMind(gbt.client, [
      paragraph(
        text("沉降合计 24.0 毫米"),
        footnote(
          text("现场读数经数显千分表核实"),
          citation(gbt.qian, { kind: "page", from: 5, to: 5 }),
          text("。"),
        ),
        text("。"),
      ),
    ]);
    await gbt.client.settled();
    const gbtOut = await exportAll(gbt.core, gbt.mind.id, gbt.printed);
    expect(gbtOut.docxNotes[0]).toMatch(/^现场读数经数显千分表核实\[1\]/);
    expect(gbtOut.pdfNotesHtml[0]).toContain("现场读数经数显千分表核实<sup>[1]5</sup>。");
    expect(gbtOut.html).toContain("现场读数经数显千分表核实<sup>[1]5</sup>。");
  });

  test("Chicago notes wraps the styled note citation in parentheses inside a footnote", async () => {
    const { core, mind, client, prospect, printed } = await setUp("en");
    await core.setMindCitationStyle(mind.id, "chicago-notes");
    writeMind(client, [
      paragraph(
        text("Settlement totaled 24.0 mm"),
        footnote(
          text("Field readings were verified with a dial gauge"),
          citation(prospect, { kind: "page", from: 270, to: 270 }),
          text("."),
        ),
        text("."),
      ),
    ]);
    await client.settled();
    const out = await exportAll(core, mind.id, printed);
    const pattern =
      /Field readings were verified with a dial gauge \(Daniel Kahneman and Amos Tversky, “Prospect Theory.*: 270\)\./;
    expect(out.docxNotes[0]).toMatch(pattern);
    expect(out.pdfNotes[0]).toMatch(pattern);
    expect(out.html).toMatch(pattern);
  });

  test("Word patch path: adding a Citation inside existing parentheses of an imported footnote never doubles them", async () => {
    const { core, prospect } = await setUp("en");
    const folder = await createTempDataFolder();
    const docxPath = join(folder, "Imported.docx");
    await writeFile(
      docxPath,
      wordFile({
        body: docxParagraph(
          `${docxRun("Settlement totaled 24.0 mm")}<w:r><w:footnoteReference w:id="1"/></w:r>${docxRun(".")}`,
        ),
        footnotes: `<w:footnote w:id="1">${docxParagraph(docxRun("See ()."))}</w:footnote>`,
      }),
    );
    const imported = await core.importWordFile({
      path: docxPath,
      origin: "own",
      addOriginal: false,
    });
    if (!imported.ok) throw new Error(`Word import failed: ${imported.refusal}`);
    const client = await connectToMind(core, imported.mind.id);
    // Wait for import to finish writing the footnote, then insert a Citation between "(" and ")".
    const blocks = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
    const waitStart = Date.now();
    while (blocks.length === 0 && Date.now() - waitStart < 10_000) {
      await new Promise((r) => setTimeout(r, 25));
    }
    editMind(client, (nodes) =>
      nodes.map((node) => ({
        ...node,
        content: node.content?.map((child) =>
          child.type === FOOTNOTE_NODE
            ? {
                ...child,
                content: [
                  text("See ("),
                  citation(prospect, { kind: "page", from: 270, to: 270 }),
                  text(")."),
                ],
              }
            : child,
        ),
      })),
    );
    await client.settled();

    const exported = unzip((await core.exportMind(imported.mind.id, { format: "docx" })).data);
    const notes = Object.values(footnotesOf(part(exported, "word/footnotes.xml")));
    expect(notes).toContain("See (prospect, p. 270).");
    expect(notes.join("\n")).not.toContain("((");
  });

  test("Chicago notes inside User parentheses drops the trailing period across Word, PDF, HTML, and Word patch (en & zh-CN), while a bare body Chicago note keeps its period", async () => {
    // English: body Chicago note (no parens -> keeps ".") + footnote with User parens ("See (" cite ")." -> no ".).").
    const en = await setUp("en");
    await en.core.setMindCitationStyle(en.mind.id, "chicago-notes");
    writeMind(en.client, [
      paragraph(
        text("Losses loom larger "),
        citation(en.prospect, { kind: "page", from: 265, to: 265 }),
        text(". Settlement totaled 24.0 mm"),
        footnote(
          text("See ("),
          citation(en.prospect, { kind: "page", from: 270, to: 270 }),
          text(")."),
        ),
        text("."),
      ),
    ]);
    await en.client.settled();
    const enOut = await exportAll(en.core, en.mind.id, en.printed);
    // Body Chicago note (no parens) keeps its trailing period.
    expect(enOut.docxNotes[0]).toMatch(/265\.$/);
    expect(enOut.pdfNotes[0]).toMatch(/265\.$/);
    // Footnote Citation inside User's own parens has no double period ")." / ".)".
    const enFootExpected =
      "See (Daniel Kahneman and Amos Tversky, “Prospect Theory: An Analysis of Decision under Risk,” Econometrica 47, no. 2 (1979): 270).";
    expect(enOut.docxNotes[1]).toBe(enFootExpected);
    expect(enOut.pdfNotes[1]).toBe(enFootExpected);
    expect(enOut.html.replace(/<[^>]+>/g, "")).toContain(enFootExpected);
    expect(enOut.docxNotes[1]).not.toContain(".).");

    // Chinese: body Chicago note (no parens -> keeps ".") + footnote with full-width User parens ("参见（" cite "）。").
    const zh = await setUp("zh-CN");
    await zh.core.setMindCitationStyle(zh.mind.id, "chicago-notes");
    writeMind(zh.client, [
      paragraph(
        text("系统是开放的"),
        citation(zh.qian, { kind: "page", from: 3, to: 3 }),
        text("。沉降合计 24.0 毫米"),
        footnote(text("参见（"), citation(zh.qian, { kind: "page", from: 5, to: 5 }), text("）。")),
        text("。"),
      ),
    ]);
    await zh.client.settled();
    const zhOut = await exportAll(zh.core, zh.mind.id, zh.printed);
    expect(zhOut.docxNotes[0]).toMatch(/3\.$/);
    expect(zhOut.docxNotes[1]).toMatch(/^参见（钱学森.*5）。$/);
    expect(zhOut.docxNotes[1]).not.toMatch(/[.。]）。$/);
    expect(zhOut.pdfNotes[1]).toMatch(/^参见（钱学森.*5）。$/);
    expect(zhOut.html).toMatch(/参见（钱学森.*5）。/);

    // Word patch path: imported Word footnote "See ()." with Chicago-notes Citation added inside parens.
    const folder = await createTempDataFolder();
    const docxPath = join(folder, "ChicagoImported.docx");
    await writeFile(
      docxPath,
      wordFile({
        body: docxParagraph(
          `${docxRun("Settlement totaled 24.0 mm")}<w:r><w:footnoteReference w:id="1"/></w:r>${docxRun(".")}`,
        ),
        footnotes: `<w:footnote w:id="1">${docxParagraph(docxRun("See ()."))}</w:footnote>`,
      }),
    );
    const imported = await en.core.importWordFile({
      path: docxPath,
      origin: "own",
      addOriginal: false,
    });
    if (!imported.ok) throw new Error(`Word import failed: ${imported.refusal}`);
    await en.core.setMindCitationStyle(imported.mind.id, "chicago-notes");
    const patchClient = await connectToMind(en.core, imported.mind.id);
    const patchBlocks = patchClient.doc.getXmlFragment(MIND_CONTENT_FIELD);
    const waitStart = Date.now();
    while (patchBlocks.length === 0 && Date.now() - waitStart < 10_000) {
      await new Promise((r) => setTimeout(r, 25));
    }
    editMind(patchClient, (nodes) =>
      nodes.map((node) => ({
        ...node,
        content: node.content?.map((child) =>
          child.type === FOOTNOTE_NODE
            ? {
                ...child,
                content: [
                  text("See ("),
                  citation(en.prospect, { kind: "page", from: 270, to: 270 }),
                  text(")."),
                ],
              }
            : child,
        ),
      })),
    );
    await patchClient.settled();
    const patched = unzip((await en.core.exportMind(imported.mind.id, { format: "docx" })).data);
    const patchedNotes = Object.values(footnotesOf(part(patched, "word/footnotes.xml")));
    expect(patchedNotes[0]).toMatch(
      /^See \(Daniel Kahneman and Amos Tversky, “Prospect Theory.*: 270\)\.$/,
    );
    expect(patchedNotes[0]).not.toContain(".).");
    expect(patchedNotes[0]).not.toContain("((");
  });
});

test("Word patch styles an edited imported note before a later body Citation", async () => {
  const { core, prospect } = await setUp("en");
  const folder = await createTempDataFolder();
  const path = join(folder, "Order.docx");
  await writeFile(
    path,
    wordFile({
      body:
        docxParagraph(`${docxRun("First")}<w:r><w:footnoteReference w:id="1"/></w:r>`) +
        docxParagraph(`${docxRun("Second")}<w:r><w:footnoteReference w:id="2"/></w:r>`) +
        docxParagraph(docxRun("Later.")),
      footnotes:
        `<w:footnote w:id="1">${docxParagraph(docxRun("Harbour Authority, Port safety report."))}</w:footnote>` +
        `<w:footnote w:id="2">${docxParagraph(docxRun("See ()."))}</w:footnote>`,
    }),
  );
  const imported = await core.importWordFile({ path, origin: "own", addOriginal: false });
  if (!imported.ok) throw new Error(`Word import failed: ${imported.refusal}`);
  await core.setMindCitationStyle(imported.mind.id, "oscola");
  const client = await connectToMind(core, imported.mind.id);
  const blocks = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
  await vi.waitFor(() => expect(blocks.length).toBeGreaterThan(2));
  const page = (from: number) => citation(prospect, { kind: "page", from, to: from });
  editMind(client, (nodes) =>
    nodes.map((node) => ({
      ...node,
      content: node.content
        ?.map((child) =>
          child.type === FOOTNOTE_NODE && child.content?.some((each) => each.text?.includes("See"))
            ? { ...child, content: [text("See ("), page(270), text(").")] }
            : child,
        )
        .concat(node.content?.some((child) => child.type === FOOTNOTE_NODE) ? [] : [page(271)]),
    })),
  );
  await client.settled();
  const notes = Object.values(
    footnotesOf(
      part(
        unzip((await core.exportMind(imported.mind.id, { format: "docx" })).data),
        "word/footnotes.xml",
      ),
    ),
  );
  expect(notes).toHaveLength(3);
  expect(notes[0]).toContain("Harbour Authority");
  expect(notes[1]).toContain("Kahneman");
  expect(notes[1]).not.toMatch(/\bibid\b/i);
  expect(notes[2]).toContain("Kahneman");
  expect(notes[2]).not.toMatch(/\bibid\b|\(n \d+\)/i);
});

test.each([
  ["en", "oscola", "heading"],
  ["en", "oscola", "table"],
  ["zh-CN", "china-national-standard-gb-t-7714-2015-note", "heading"],
  ["zh-CN", "china-national-standard-gb-t-7714-2015-note", "table"],
] as const)("Word patch orders two edited notes in a %s %s %s", async (language, style, place) => {
  const { core, prospect, qian } = await setUp(language);
  const source = language === "en" ? prospect : qian;
  const folder = await createTempDataFolder();
  const path = join(folder, "Imported.docx");
  const reference = (id: number) => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;
  const body =
    docxParagraph(`${docxRun("Opening")}${reference(1)}`) +
    (place === "heading"
      ? docxParagraph(
          `${docxRun("Before")}${reference(2)}${docxRun("Between")}${reference(3)}${docxRun("After")}`,
          { style: "Heading1" },
        )
      : docxTable([
          [
            docxParagraph(
              `${docxRun("Before")}${reference(2)}${docxRun("Between")}${reference(3)}${docxRun("After")}`,
            ),
          ],
        ])) +
    docxParagraph(docxRun("Later"));
  await writeFile(
    path,
    wordFile({
      body,
      footnotes: [
        `<w:footnote w:id="1">${docxParagraph(docxRun("Harbour Authority"))}</w:footnote>`,
        `<w:footnote w:id="2">${docxParagraph(docxRun("See first."))}</w:footnote>`,
        `<w:footnote w:id="3">${docxParagraph(docxRun("See second."))}</w:footnote>`,
      ].join(""),
    }),
  );
  const imported = await core.importWordFile({ path, origin: "own", addOriginal: false });
  if (!imported.ok) throw new Error(`Word import failed: ${imported.refusal}`);
  await core.setMindCitationStyle(imported.mind.id, style);
  const client = await connectToMind(core, imported.mind.id);
  const blocks = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
  await vi.waitFor(() => expect(blocks.length).toBeGreaterThan(2));
  const page = (from: number) => citation(source, { kind: "page", from, to: from });
  const rewrite = (node: JSONContent): JSONContent => {
    if (node.type === FOOTNOTE_NODE && node.content?.some((each) => each.text?.startsWith("See"))) {
      const first = node.content.some((each) => each.text?.includes("first"));
      return {
        ...node,
        content: [
          text(language === "en" ? (first ? "First (" : "Second (") : first ? "首注（" : "次注（"),
          page(first ? 5 : 6),
          text(language === "en" ? ")." : "）。"),
        ],
      };
    }
    if (!node.content) return node;
    const content = node.content.map(rewrite);
    return {
      ...node,
      content:
        node.type === "paragraph" && content.some((each) => each.text === "Later")
          ? [...content, page(7)]
          : content,
    };
  };
  editMind(client, (nodes) => nodes.map(rewrite));
  await client.settled();
  for (const trackChanges of [false, true]) {
    const bytes = (
      await core.exportMind(imported.mind.id, {
        format: "docx",
        trackChanges,
        cleanCopy: !trackChanges,
      })
    ).data;
    const notes = Object.values(footnotesOf(part(unzip(bytes), "word/footnotes.xml")));
    expect(notes[0]).toContain("Harbour Authority");
    expect(notes[1]).toContain(language === "en" ? "Kahneman" : "钱学森");
    expect(notes[1]).not.toMatch(/ibid|同上/i);
    expect(notes[2]).toContain(language === "en" ? "Second" : "次注");
  }
});

test("Word patch orders Citations before and after an edited note in one paragraph", async () => {
  const { core, prospect, qian } = await setUp("en");
  const folder = await createTempDataFolder();
  const path = join(folder, "Inline.docx");
  await writeFile(
    path,
    wordFile({
      body: docxParagraph(
        `${docxRun("Before")}<w:r><w:footnoteReference w:id="1"/></w:r>${docxRun("After")}`,
      ),
      footnotes: `<w:footnote w:id="1">${docxParagraph(docxRun("See ()."))}</w:footnote>`,
    }),
  );
  const imported = await core.importWordFile({ path, origin: "own", addOriginal: false });
  if (!imported.ok) throw new Error(`Word import failed: ${imported.refusal}`);
  await core.setMindCitationStyle(imported.mind.id, "oscola");
  const client = await connectToMind(core, imported.mind.id);
  await vi.waitFor(() =>
    expect(client.doc.getXmlFragment(MIND_CONTENT_FIELD).length).toBeGreaterThan(0),
  );
  const page = (from: number) => ({ kind: "page" as const, from, to: from });
  editMind(client, (nodes) =>
    nodes.map((node) => ({
      ...node,
      content: node.content?.flatMap((child) => {
        if (child.type === FOOTNOTE_NODE)
          return [{ ...child, content: [text("See ("), citation(qian, page(5)), text(").")] }];
        return child.text === "Before" || child.text === "After"
          ? [child, citation(prospect, page(child.text === "Before" ? 270 : 271))]
          : [child];
      }),
    })),
  );
  await client.settled();
  for (const trackChanges of [false, true]) {
    const notes = Object.values(
      footnotesOf(
        part(
          unzip(
            (
              await core.exportMind(imported.mind.id, {
                format: "docx",
                trackChanges,
                cleanCopy: !trackChanges,
              })
            ).data,
          ),
          "word/footnotes.xml",
        ),
      ),
    );
    expect(notes).toHaveLength(3);
    expect(notes[0]).toContain("钱学森");
    expect(notes[1]).toContain("Kahneman");
    expect(notes[2]).toContain("Kahneman");
    expect(notes[2]).not.toMatch(/ibid/i);
  }
});

test.each([
  ["en", "oscola", "footnote"],
  ["en", "bluebook-law-review", "footnote"],
  ["zh-CN", "china-national-standard-gb-t-7714-2015-note", "footnote"],
  ["en", "oscola", "endnote"],
  ["en", "oscola", "kept"],
  ["en", "oscola", "zotero"],
  ["en", "oscola", "endnote-field"],
  ["en", "oscola", "word-field"],
] as const)("kept Word %s %s %s interrupts citations", async (language, style, kind) => {
  const { core, prospect, qian } = await setUp(language);
  const source = language === "en" ? prospect : qian;
  const folder = await createTempDataFolder();
  const path = join(folder, "Kept.docx");
  await writeFile(
    path,
    wordFile({
      body:
        docxParagraph(docxRun("Before")) +
        docxParagraph(
          `${docxRun("Middle")}<w:r><w:${kind === "endnote" ? "endnote" : "footnote"}Reference w:id="1"/></w:r>`,
        ) +
        docxParagraph(docxRun("After")),
      ...(kind === "footnote"
        ? {
            footnotes: `<w:footnote w:id="1">${docxParagraph(docxRun("Harbour Authority."))}</w:footnote>`,
          }
        : kind === "endnote"
          ? {
              endnotes: `<w:endnote w:id="1">${docxParagraph(docxRun("Harbour Authority."))}</w:endnote>`,
            }
          : kind === "kept"
            ? {
                footnotes: `<w:footnote w:id="1">${docxTable([["Harbour Authority."]])}</w:footnote>`,
              }
            : {
                footnotes: `<w:footnote w:id="1">${docxParagraph(`<w:fldSimple w:instr="${kind === "zotero" ? "ADDIN ZOTERO_ITEM CSL_CITATION" : kind === "endnote-field" ? "ADDIN EN.CITE" : "CITATION Contract"}">${docxRun("Harbour Authority.")}</w:fldSimple>`)}</w:footnote>`,
              }),
    }),
  );
  const imported = await core.importWordFile({ path, origin: "own", addOriginal: false });
  if (!imported.ok) throw new Error(`Word import failed: ${imported.refusal}`);
  await core.setMindCitationStyle(imported.mind.id, style);
  const client = await connectToMind(core, imported.mind.id);
  await vi.waitFor(() =>
    expect(client.doc.getXmlFragment(MIND_CONTENT_FIELD).length).toBeGreaterThan(2),
  );
  editMind(client, (nodes) =>
    nodes.map((node) => ({
      ...node,
      content: node.content?.flatMap((child) =>
        child.text === "Before" || child.text === "After"
          ? [
              child,
              citation(source, {
                kind: "page",
                from: child.text === "Before" ? 5 : 6,
                to: child.text === "Before" ? 5 : 6,
              }),
            ]
          : [child],
      ),
    })),
  );
  await client.settled();
  for (const trackChanges of [false, true]) {
    const notes = Object.values(
      footnotesOf(
        part(
          unzip(
            (
              await core.exportMind(imported.mind.id, {
                format: "docx",
                trackChanges,
                cleanCopy: !trackChanges,
              })
            ).data,
          ),
          "word/footnotes.xml",
        ),
      ),
    );
    expect(notes).toHaveLength(kind === "endnote" ? 2 : 3);
    if (kind !== "endnote") expect(notes[0]).toContain("Harbour Authority");
    else
      expect(
        part(
          unzip(
            (
              await core.exportMind(imported.mind.id, {
                format: "docx",
                trackChanges,
                cleanCopy: !trackChanges,
              })
            ).data,
          ),
          "word/endnotes.xml",
        ),
      ).toContain("Harbour Authority");
    expect(notes.at(-1)).not.toMatch(/\bibid\b|同上|\bid\.|\(n\s+\d+\)|同注\s*\d+/i);
  }
});

test.each([
  ["en", "oscola"],
  ["en", "bluebook-law-review"],
  ["zh-CN", "china-national-standard-gb-t-7714-2015-note"],
] as const)(
  "ordinary note interrupts %s %s citations in Word PDF and HTML",
  async (language, style) => {
    const { core, mind, client, prospect, qian, printed } = await setUp(language);
    const source = language === "en" ? prospect : qian;
    await core.setMindCitationStyle(mind.id, style);
    writeMind(client, [
      paragraph(
        text("Before"),
        citation(source, { kind: "page", from: 5, to: 5 }),
        text(" Middle"),
        footnote(text("Harbour Authority.")),
        text(" After"),
        citation(source, { kind: "page", from: 6, to: 6 }),
      ),
    ]);
    await client.settled();
    const result = await exportAll(core, mind.id, printed);
    expect(result.docxNotes[1]).toContain("Harbour Authority");
    expect(result.docxNotes[2]).not.toMatch(/\bibid\b|同上|\bid\.|\(n\s+\d+\)|同注\s*\d+/i);
    expect(result.pdfNotes[2]).not.toMatch(/\bibid\b|同上|\bid\.|\(n\s+\d+\)|同注\s*\d+/i);
    expect(result.html).not.toMatch(/\bibid\b|同上|\bid\.|\(n\s+\d+\)|同注\s*\d+/i);
  },
);

test("a plain footnote makes later Citations name their sources in full", async () => {
  const { core, mind, client, prospect, qian } = await setUp("en");
  await core.setMindCitationStyle(mind.id, "oscola");
  const page = { kind: "page" as const, from: 5, to: 5 };
  writeMind(client, [
    paragraph(
      text("First"),
      footnote(text("Harbour Authority.")),
      text(" Then"),
      citation(prospect, page),
      text(" Next"),
      citation(qian, page),
      text(" Last"),
      citation(prospect, page),
    ),
  ]);
  await client.settled();
  const result = await exportAll(core, mind.id, []);
  expect(result.docxNotes).toHaveLength(3);
  expect(result.docxNotes[0]).toContain("Harbour Authority");
  expect(result.docxNotes[1]).toContain("Kahneman");
  expect(result.docxNotes.join("\n")).toContain("Kahneman");
  expect(result.docxNotes.join("\n")).not.toMatch(/\bibid\b|\(n \d+\)/i);
});

test("a footnote with a Citation and another source interrupts the next Citation", async () => {
  const { core, mind, client, prospect } = await setUp("en");
  await core.setMindCitationStyle(mind.id, "oscola");
  const page = { kind: "page" as const, from: 5, to: 5 };
  writeMind(client, [
    paragraph(
      text("First"),
      citation(prospect, page),
      text(" Second"),
      footnote(text("See "), citation(prospect, page), text(" and Harbour Authority.")),
      text(" Last"),
      citation(prospect, page),
    ),
  ]);
  await client.settled();
  const notes = Object.values(
    footnotesOf(
      part(unzip((await core.exportMind(mind.id, { format: "docx" })).data), "word/footnotes.xml"),
    ),
  );
  expect(notes).toHaveLength(2);
  expect(notes[1]).toContain("Harbour Authority");
  expect(notes.join("\n")).not.toMatch(/\bibid\b/i);
});

test("a repeated styled note cannot shift a later reference when a user note is present", async () => {
  const { core, mind, client, prospect, qian } = await setUp("en");
  await core.setMindCitationStyle(mind.id, "oscola-no-ibid");
  const page = (from: number) => ({ kind: "page" as const, from, to: from });
  writeMind(client, [
    paragraph(
      text("A"),
      footnote(text("Harbour Authority.")),
      citation(prospect, page(5)),
      text(" B"),
      citation(prospect, page(6)),
      text(" C"),
      citation(prospect, page(6)),
      text(" D"),
      citation(qian, page(5)),
      text(" E"),
      citation(prospect, page(7)),
      text(" F"),
      citation(qian, page(6)),
    ),
  ]);
  await client.settled();
  const notes = Object.values(
    footnotesOf(
      part(unzip((await core.exportMind(mind.id, { format: "docx" })).data), "word/footnotes.xml"),
    ),
  );
  expect(notes[0]).toContain("Harbour Authority");
  expect(notes.at(-1)).toContain("钱学森");
  expect(notes.at(-1)).not.toMatch(/\bibid\b|\(n \d+\)/i);
});

test("a kept note does not change the first GB/T note citation number", async () => {
  const { core, mind, client, qian } = await setUp("zh-CN");
  const second = await core.createMind({ title: "With note" });
  const other = await connectToMind(core, second.id);
  const style = "china-national-standard-gb-t-7714-2015-note";
  await core.setMindCitationStyle(mind.id, style);
  await core.setMindCitationStyle(second.id, style);
  const cited = citation(qian, { kind: "page", from: 5, to: 5 });
  writeMind(client, [paragraph(text("事实"), cited)]);
  writeMind(other, [paragraph(text("注"), footnote(text("自有注释")), text("事实"), cited)]);
  await client.settled();
  await other.settled();
  const notes = async (id: string) =>
    Object.values(
      footnotesOf(
        part(unzip((await core.exportMind(id, { format: "docx" })).data), "word/footnotes.xml"),
      ),
    );
  const without = await notes(mind.id);
  const withNote = await notes(second.id);
  expect(withNote[0]).toContain("自有注释");
  expect(withNote[1]).toBe(without[0]);
});

test("without a user footnote note styles keep ibid and their cross-reference", async () => {
  const { core, mind, client, prospect, qian } = await setUp("en");
  await core.setMindCitationStyle(mind.id, "oscola");
  const page = (from: number) => ({ kind: "page" as const, from, to: from });
  writeMind(client, [
    paragraph(
      text("A"),
      citation(prospect, page(5)),
      text(" B"),
      citation(prospect, page(6)),
      text(" C"),
      citation(qian, page(5)),
      text(" D"),
      citation(prospect, page(7)),
    ),
  ]);
  await client.settled();
  const notes = Object.values(
    footnotesOf(
      part(unzip((await core.exportMind(mind.id, { format: "docx" })).data), "word/footnotes.xml"),
    ),
  );
  expect(notes).toHaveLength(4);
  expect(notes[1]).toMatch(/ibid/i);
  expect(notes[3]).toMatch(/\(n 1\)/);
});

test.each(["ieee", "apa", "oscola", "china-national-standard-gb-t-7714-2015-note"] as const)(
  "a user footnote leaves %s bibliography and non-note citation text unchanged",
  async (style) => {
    const { core, mind, client, prospect, qian } = await setUp("en");
    const secondSource = await core.updateReference(qian.id, {
      ...KAHNEMAN,
      title: "Another prospect study",
    });
    const otherMind = await core.createMind({ title: "With note" });
    const other = await connectToMind(core, otherMind.id);
    await core.setMindCitationStyle(mind.id, style);
    await core.setMindCitationStyle(otherMind.id, style);
    const page = { kind: "page" as const, from: 5, to: 5 };
    const first = paragraph(
      text("Sources"),
      citation(prospect, page),
      text(" and"),
      citation(secondSource, page),
    );
    writeMind(client, [first]);
    writeMind(other, [first, paragraph(text("Remark"), footnote(text("Harbour Authority.")))]);
    await client.settled();
    await other.settled();
    const lines = async (id: string) =>
      paragraphsOf(
        part(unzip((await core.exportMind(id, { format: "docx" })).data), "word/document.xml"),
      ).map((p) => p.text);
    const without = await lines(mind.id);
    const withNote = await lines(otherMind.id);
    expect(withNote[0]).toBe(without[0]);
    if (style === "ieee") expect(without[0]).toMatch(/\[1/);
    if (style === "apa") expect(without[0]).toMatch(/1979[a-b]/);
    const bibliography = (items: string[]) => {
      const at = items.findIndex((line) => /^(References|Bibliography|参考文献)$/.test(line));
      expect(at).toBeGreaterThanOrEqual(0);
      return items.slice(at);
    };
    expect(bibliography(withNote)).toEqual(bibliography(without));
  },
);

test("a Word file with only restored Citation notes keeps ibid for new Citations", async () => {
  const { core, mind, client, prospect } = await setUp("en");
  await core.setMindCitationStyle(mind.id, "oscola");
  const page = (from: number) => ({ kind: "page" as const, from, to: from });
  writeMind(client, [paragraph(text("First"), citation(prospect, page(5)))]);
  await client.settled();
  const bytes = (await core.exportMind(mind.id, { format: "docx" })).data;
  const imported = await importWordBytes(core, await createTempDataFolder(), Buffer.from(bytes), {
    origin: "own",
  });
  await core.setMindCitationStyle(imported.mindId, "oscola");
  editMind(imported.client, (nodes) => [
    ...nodes,
    paragraph(text("Second"), citation(prospect, page(6))),
    paragraph(text("Third"), citation(prospect, page(7))),
  ]);
  await imported.client.settled();
  const notes = Object.values(
    footnotesOf(
      part(
        unzip((await core.exportMind(imported.mindId, { format: "docx" })).data),
        "word/footnotes.xml",
      ),
    ),
  );
  expect(notes.at(-1)).toMatch(/ibid/i);
});

test("an added user footnote expands earlier restored Word Citation notes", async () => {
  const { core, mind, client, prospect } = await setUp("en");
  await core.setMindCitationStyle(mind.id, "oscola");
  const page = (from: number) => ({ kind: "page" as const, from, to: from });
  const citeAt = (at: number) => ({
    ...citation(prospect, page(at)),
    attrs: { ...citation(prospect, page(at)).attrs, pageFrom: at, pageTo: at },
  });
  writeMind(client, [paragraph(text("First"), citeAt(5)), paragraph(text("Second"), citeAt(6))]);
  await client.settled();
  const bytes = (await core.exportMind(mind.id, { format: "docx" })).data;
  const original = Object.values(footnotesOf(part(unzip(bytes), "word/footnotes.xml")));
  expect(original[1]).toMatch(/ibid/i);
  const imported = await importWordBytes(core, await createTempDataFolder(), Buffer.from(bytes), {
    origin: "own",
  });
  await core.setMindCitationStyle(imported.mindId, "oscola");
  editMind(imported.client, (nodes) =>
    nodes.map((node, index) =>
      index === 0
        ? { ...node, content: [...(node.content ?? []), footnote(text("Harbour Authority."))] }
        : node,
    ),
  );
  await imported.client.settled();
  for (const trackChanges of [false, true]) {
    const files = unzip(
      (
        await core.exportMind(imported.mindId, {
          format: "docx",
          trackChanges,
          cleanCopy: !trackChanges,
        })
      ).data,
    );
    const notes = footnotesOf(part(files, "word/footnotes.xml"));
    const accepted = part(files, "word/document.xml").replace(
      /<w:del(?:\s[^>]*)?>[\s\S]*?<\/w:del>/g,
      "",
    );
    const visible = shownMarks(accepted).map((mark) => notes[String(mark.note)]);
    expect(visible).toHaveLength(3);
    expect(visible[0]).toContain("5.");
    expect(visible[1]).toContain("Harbour Authority");
    expect(visible[2]).toContain("6.");
    expect(visible.join("\n")).not.toMatch(/\bibid\b|\(n \d+\)/i);
    if (!trackChanges) expect(Object.values(notes).join("\n")).not.toMatch(/\bibid\b|\(n \d+\)/i);
  }
});

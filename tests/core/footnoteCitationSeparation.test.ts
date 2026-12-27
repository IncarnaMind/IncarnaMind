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
import { describe, expect, test } from "vitest";
import type { CitationLocation, Document, ReferencePatch } from "../../src/core";
import { FOOTNOTE_NODE, MIND_CONTENT_FIELD } from "../../src/core/api";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { footnotesOf, part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { editMind, writeMind } from "../helpers/minds";
import { paragraph as docxParagraph, run as docxRun, wordFile } from "../helpers/word";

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
      "See (Kahneman and Tversky, “Prospect Theory: An Analysis of Decision under Risk,” 270).";
    expect(enOut.docxNotes[1]).toBe(enFootExpected);
    expect(enOut.pdfNotes[1]).toBe(enFootExpected);
    expect(enOut.html).toContain(enFootExpected);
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

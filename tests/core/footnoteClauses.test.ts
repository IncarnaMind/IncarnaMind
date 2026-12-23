import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getSchema, type JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { inspectPackage } from "../../eval/word/corpus";
import type { CitationLocation, CitedSelection, CitedWork, Document } from "../../src/core/api";
import { parseXml } from "../../src/core/documents/formats/xml";
import { exportLabels } from "../../src/core/exports/labels";
import { renderMarkdown } from "../../src/core/exports/markdown";
import { renderPrintHtml } from "../../src/core/exports/printHtml";
import { repairOrphanedNoteRefs } from "../../src/core/exports/wordPatch/noteRefs";
import { type Block, type Inline, NO_MARKS } from "../../src/core/mindText";
import { clusterCitations } from "../../src/renderer/src/editor/citationClusters";
import { numberFootnotes } from "../../src/renderer/src/editor/citationNumbers";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { styledNotesMap } from "../../src/renderer/src/editor/styledNoteReuse";
import { citationReference, citationSource, citedLocation } from "../../src/shared/citations";
import { translate } from "../../src/shared/i18n";
import { englishLocation, formatLocation, type Translate } from "../../src/shared/locations";
import { sourceParts, sourcesOf } from "../../src/shared/sources";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { answerEnded } from "../helpers/citations";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import {
  checkWellFormed,
  crossReferences,
  footnotesOf,
  part,
  shownMarks,
  unzip,
} from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { editMind, readMind, writeMind } from "../helpers/minds";
import { scriptedModel } from "../helpers/models";
import { clause, numberedWord } from "../helpers/numberedWord";
import { buildPdf } from "../helpers/pdf";
import { fakePrinter } from "../helpers/printer";
import { transcribingCore } from "../helpers/transcription";
import { fromAnotherComputer, importWordBytes } from "../helpers/wordMinds";
import { buildZip } from "../helpers/zip";

const tEn: Translate = (key, params) => translate("en", key, params);
const tZh: Translate = (key, params) => translate("zh-CN", key, params);

const text = (value: string): JSONContent => ({ type: "text", text: value });
const words = (value: string): Inline => ({ kind: "text", text: value, marks: NO_MARKS });
const paragraph = (...content: Inline[]): Block => ({ kind: "paragraph", content });

const CONTRACT = "软件开发服务合同";
const CONTRACT_FILE = resolve(
  __dirname,
  `../../resources/examples/contracts/zh-CN/${CONTRACT}.docx`,
);
const CLAUSE_1 = "为甲方开发一套门店订货小程序";
const CLAUSE_2 = "本合同自签订之日起生效";
const CLAUSE_6 = "双方对在合作中知悉的对方的商业秘密和客户数据负有保密义务";

async function contractFile(): Promise<string> {
  const folder = await createTempDataFolder();
  return writeSourceFile(folder, `${CONTRACT}.docx`, readFileSync(CONTRACT_FILE));
}

const citationNode = (document: Document, cited: CitedSelection): JSONContent => ({
  type: "citation",
  attrs: {
    passageId: cited.passageId,
    documentId: document.id,
    documentName: document.name,
    contentHash: cited.contentHash,
    pageFrom: cited.pageFrom,
    pageTo: cited.pageTo,
    location: cited.location,
    quote: cited.quote,
    check: cited.check,
    checkReason: cited.checkReason,
  },
});

const numbersIn = (markdown: string) =>
  [...markdown.matchAll(/\[\^(\d+)\](?!:)/g)].map((match) => Number(match[1]));

describe("how a Citation names its section (#1381)", () => {
  test("a heading that names itself takes no §, and any other keeps it", () => {
    const at = (heading: string): CitationLocation => ({ kind: "section", heading });
    expect(formatLocation(at("第四条 保密"), tZh)).toBe("第四条 保密");
    expect(formatLocation(at("附注七"), tZh)).toBe("附注七");
    expect(formatLocation(at("Section 12"), tEn)).toBe("Section 12");
    expect(formatLocation(at("Article 5"), tEn)).toBe("Article 5");
    expect(formatLocation(at("Notes on method"), tEn)).toBe("§ Notes on method");
    expect(formatLocation(at("4. Confidentiality"), tEn)).toBe("§ 4. Confidentiality");
  });

  test("a section with the Document's own name isn't said twice", () => {
    const same = {
      documentId: "d1",
      documentName: "Mutual NDA.docx",
      location: { kind: "section" as const, heading: "Mutual NDA" },
      check: "found" as const,
    };
    expect(citationSource(same, tEn, "en")).toEqual({
      name: "Mutual NDA.docx",
      where: null,
      text: "Mutual NDA.docx",
    });
    expect(citedLocation(same, tEn, null, true)).toBeNull();
    expect(citationReference(same)).toBe("[Mutual NDA.docx]");
    expect(sourceParts(same, { language: "en", documents: null })).toEqual({
      name: "Mutual NDA.docx",
      location: null,
    });
    const withParagraph = {
      ...same,
      location: { ...same.location, paragraphs: { from: 2, to: 2 } },
    };
    expect(citedLocation(withParagraph, tEn, null, true)).toBe("¶\u00a02");
  });

  test("a citation style leaves out a section that repeats the name, and a page is as it was", async () => {
    const core = startCore(await createTempDataFolder(), { now: manualClock().now });
    const [nda] = (await addAndProcess(core, [
      await writeSourceFile(await createTempDataFolder(), "Mutual NDA.txt", "Clause text."),
    ])) as [Document];
    const cite = async (location: CitationLocation) => {
      const written = await core.formatCitations({
        style: "chicago-notes",
        language: "en",
        clusters: [{ works: [{ documentId: nda.id, documentName: nda.name, location }] }],
      });
      return written.clusters[0]?.runs.map((run) => run.text).join("") ?? "";
    };
    expect(await cite({ kind: "section", heading: "Mutual NDA" })).not.toContain("§");
    expect(await cite({ kind: "section", heading: "Term" })).toContain("§ Term");
    expect(await cite({ kind: "page", from: 3, to: 3 })).toMatch(/, 3\.$/);
  });
});

describe("one footnote for each clause of a Word contract (#1381)", () => {
  test("the Note, Word, PDF, Markdown and a copy number the same clauses alike", async () => {
    const { printed, printer } = fakePrinter();
    const core = startCore(await createTempDataFolder(), { now: manualClock().now, printer });
    await core.updateSettings({ user: { language: "zh-CN" } });
    const [contract] = (await addAndProcess(core, [await contractFile()])) as [Document];
    const cite = (quote: string, unit: number) =>
      core.citeSelection({ documentId: contract.id, parts: [{ text: quote, unit }] });
    const title = await cite("委托方（甲方）：松溪生鲜连锁有限公司", 1);
    const first = await cite(CLAUSE_1, 2);
    const second = await cite(CLAUSE_2, 3);
    const sixth = await cite(CLAUSE_6, 7);

    const mind = await core.createMind({ title: "合同要点" });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      [title, first, second, first, sixth].map((cited, index) => ({
        type: "paragraph",
        content: [text(`第 ${index + 1} 句`), citationNode(contract, cited), text("。")],
      })),
    );
    await client.settled();

    const rows = [
      CONTRACT,
      `${CONTRACT}，第一条 开发内容`,
      `${CONTRACT}，第二条 合同期限与交付时间`,
      `${CONTRACT}，第六条 保密`,
    ];
    const live = await core.listDocuments();
    const screen = numberFootnotes(readMind(client), "numbered", { documents: live }).citations;
    expect(screen.map((each) => each.number)).toEqual([1, 2, 3, 2, 4]);
    expect(
      screen
        .filter((each) => each.footnote)
        .map((each) => citationSource(each.attributes, tZh, "zh-CN", live).text),
    ).toEqual(rows);
    const copied = sourcesOf(
      screen.map((each) => each.attributes),
      { language: "zh-CN", documents: live },
    );
    expect(copied[0]?.locations).toEqual([
      "第一条 开发内容",
      "第二条 合同期限与交付时间",
      "第六条 保密",
    ]);

    const docx = await core.exportMind(mind.id, { format: "docx" });
    expect(docx.footnotes).toBe(4);
    const files = unzip(docx.data);
    expect(Object.values(footnotesOf(part(files, "word/footnotes.xml")))).toEqual(rows);
    expect(shownMarks(part(files, "word/document.xml")).map((each) => each.shows)).toEqual([
      1, 2, 3, 2, 4,
    ]);

    const pdf = await core.exportMind(mind.id, { format: "pdf" });
    expect(pdf.footnotes).toBe(4);
    expect(printed[0]?.notes).toEqual(rows);

    const markdown = await core.exportMind(mind.id, { format: "markdown" });
    expect(markdown.footnotes).toBe(4);
    const written = new TextDecoder().decode(markdown.data);
    expect(numbersIn(written)).toEqual([1, 2, 3, 2, 4]);
    for (const [index, row] of rows.entries()) expect(written).toContain(`[^${index + 1}]: ${row}`);
  });

  test.each([
    {
      name: "Mutual NDA",
      language: "en" as const,
      body: [
        clause("Confidentiality", 1, 0, "Heading1"),
        clause("The receiving party shall keep all disclosed materials confidential.", 1, 1),
        clause("Term", 1, 0, "Heading1"),
        clause("This agreement remains in effect for three years.", 1, 1),
        clause("Governing law", 1, 0, "Heading1"),
        clause("The law of England and Wales applies.", 1, 1),
      ],
      quotes: ["all disclosed materials", "in effect for three years", "The law of England"],
      rows: ["§ 1. Confidentiality", "§ 2. Term", "§ 3. Governing law"].map(
        (at) => `Mutual NDA, ${at}`,
      ),
    },
    {
      name: "保密协议",
      language: "zh-CN" as const,
      body: [
        clause("保密义务", 2, 0, "Heading1"),
        clause("接收方应当对全部资料严格保密。", 2, 1),
        clause("协议期限", 2, 0, "Heading1"),
        clause("本协议自签订之日起三年内有效。", 2, 1),
        clause("争议解决", 2, 0, "Heading1"),
        clause("因本协议引起的争议由甲方所在地法院管辖。", 2, 1),
      ],
      quotes: ["对全部资料严格保密", "三年内有效", "甲方所在地法院管辖"],
      rows: ["第一条 保密义务", "第二条 协议期限", "第三条 争议解决"].map(
        (at) => `保密协议，${at}`,
      ),
    },
  ])(
    "$name, whose clauses Word numbers itself: three clauses, three footnotes by number and name",
    async ({ name, language, body, quotes, rows }) => {
      const core = startCore(await createTempDataFolder(), { now: manualClock().now });
      await core.updateSettings({ user: { language } });
      const [nda] = (await addAndProcess(core, [
        await writeSourceFile(await createTempDataFolder(), `${name}.docx`, numberedWord(body)),
      ])) as [Document];
      const cited = await Promise.all(
        quotes.map((quote) =>
          core.citeSelection({ documentId: nda.id, parts: [{ text: quote, unit: null }] }),
        ),
      );
      const mind = await core.createMind({ title: "NDA" });
      const client = await connectToMind(core, mind.id);
      writeMind(
        client,
        cited.map((each) => ({
          type: "paragraph",
          content: [text("Point"), citationNode(nda, each), text(".")],
        })),
      );
      await client.settled();
      const docx = unzip((await core.exportMind(mind.id, { format: "docx" })).data);
      expect(Object.values(footnotesOf(part(docx, "word/footnotes.xml")))).toEqual(rows);
    },
  );

  test("a PDF is cited by its page alone, so two clauses of one page share a footnote", async () => {
    const { printed, printer } = fakePrinter();
    const core = startCore(await createTempDataFolder(), { now: manualClock().now, printer });
    const duty = "The receiving party shall keep all disclosed materials strictly confidential.";
    const term = "This agreement remains in effect for three years from the effective date.";
    const file = buildPdf([
      { lines: ["MUTUAL NDA", "1. Confidentiality.", duty, "2. Term.", term] },
    ]);
    const [nda] = (await addAndProcess(core, [
      await writeSourceFile(await createTempDataFolder(), "Mutual NDA.pdf", Buffer.from(file)),
    ])) as [Document];
    const cited = await Promise.all(
      [duty, term].map((quote) =>
        core.citeSelection({ documentId: nda.id, parts: [{ text: quote, unit: 1 }] }),
      ),
    );
    expect(cited.map((each) => each.location)).toEqual([
      { kind: "page", from: 1, to: 1 },
      { kind: "page", from: 1, to: 1 },
    ]);
    const mind = await core.createMind({ title: "NDA" });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      cited.map((each) => ({
        type: "paragraph",
        content: [text("Point"), citationNode(nda, each), text(".")],
      })),
    );
    await client.settled();
    const docx = unzip((await core.exportMind(mind.id, { format: "docx" })).data);
    expect(Object.values(footnotesOf(part(docx, "word/footnotes.xml")))).toEqual([
      "Mutual NDA, p. 1",
    ]);
    await core.exportMind(mind.id, { format: "pdf" });
    expect(printed[0]?.notes).toEqual(["Mutual NDA, p. 1"]);
  });
});

describe("footnote numbers in Markdown, the PDF and the Note (#1381)", () => {
  const work = (
    id: string,
    location: CitationLocation | null = { kind: "page", from: 1, to: 1 },
  ): CitedWork => ({
    documentId: id,
    documentName: id,
    contentHash: `hash-${id}`,
    location,
  });
  const cited = (id: string, source: string, location?: CitationLocation): Inline => ({
    kind: "citation",
    footnote: { source, unverified: false },
    work: work(id, location ?? { kind: "page", from: 1, to: 1 }),
  });
  const styled = (textValue: string, of: string): Inline => ({
    kind: "cite",
    runs: [{ text: textValue }],
    note: true,
    unverified: false,
    of,
  });

  test("Markdown writes one footnote for each source and place, and one mark for a repeat beside it", () => {
    const scope = () => cited("A", "Contract, § Scope", { kind: "section", heading: "Scope" });
    const term = () => cited("A", "Contract, § Term", { kind: "section", heading: "Term" });
    const markdown = renderMarkdown(
      "Memo",
      [
        paragraph(words("First"), scope(), scope()),
        paragraph(words("Again"), scope()),
        paragraph(words("Second"), term()),
      ],
      exportLabels("en"),
    );
    expect(markdown.footnotes).toBe(2);
    expect(numbersIn(markdown.text)).toEqual([1, 1, 2]);
    expect(markdown.text).toContain("[^1]: Contract, § Scope");
    expect(markdown.text).toContain("[^2]: Contract, § Term");
    expect(markdown.text).not.toContain("[^3]:");
  });

  test("a Citation in a table of a waiting change has a footnote of its own in Markdown", () => {
    const table = (waiting: boolean): Block =>
      ({
        kind: "table",
        rows: [[{ content: [paragraph(words("Fee"), cited("A", "Contract, p. 1"))] }]],
        ...(waiting ? { inserted: { author: "Kim", at: null } } : {}),
      }) as Block;
    const text = (waiting: boolean) =>
      renderMarkdown(
        "",
        [paragraph(words("First"), cited("A", "Contract, p. 1")), table(waiting)],
        exportLabels("en"),
      ).text;
    expect(numbersIn(text(false))).toEqual([1, 1]);
    expect(numbersIn(text(true))).toEqual([1, 2]);
  });

  test("the line that says who checked a style's note is text in Markdown, whatever the name", () => {
    const note: Inline = {
      ...(styled("Smith, Contract, p. 1.", "a") as Extract<Inline, { kind: "cite" }>),
      checked: ["Checked by [Kim](https://example.com) *K* <b>, 3 Nov 2026", "1. Kim"],
    };
    const markdown = renderMarkdown("", [paragraph(words("One"), note)], exportLabels("en"));
    expect(markdown.text).toContain(
      "[^1]: Smith, Contract, p. 1.\n    Checked by \\[Kim\\](https://example.com) \\*K\\* \\<b>, 3 Nov 2026\n    1\\. Kim",
    );
  });

  test("verbatim note-style repeats share one number across Markdown, PDF, and Note while Bluebook Id. and Chicago short notes keep their own", () => {
    const blocks: Block[] = [
      paragraph(
        styled("Smith, Contract, § 4, p. 1.", "a"),
        words(" "),
        styled("Id.", "a"),
        words(" "),
        styled("Smith, Contract, 1.", "a"),
        words(" "),
        styled("Smith, Contract, § 4, p. 1.", "a"),
        words(" "),
        styled("Jones, Memo, p. 2.", "b"),
        words(" "),
        styled("Jones, Memo, p. 2.", "b"),
      ),
    ];
    // Markdown
    const md = renderMarkdown("", blocks, exportLabels("en"));
    expect(md.footnotes).toBe(4);
    expect([...md.text.matchAll(/\[\^(\d+)\](?!:)/g)].map((m) => Number(m[1]))).toEqual([
      1, 2, 3, 1, 4, 4,
    ]);
    // PDF
    const pdf = renderPrintHtml(blocks, exportLabels("en"));
    expect(pdf.footnotes).toBe(4);
    expect(
      [...pdf.body.matchAll(/<sup class="note-ref" data-note="(\d+)"/g)].map((m) => Number(m[1])),
    ).toEqual([1, 2, 3, 1, 4, 4]);

    // Note editor numbering with formatted note-style texts
    const schema = getSchema(noteExtensions());
    const citeNode = (docId: string, page: number) => ({
      type: "citation",
      attrs: {
        documentId: docId,
        documentName: docId,
        contentHash: `h-${docId}`,
        pageFrom: page,
        pageTo: page,
        check: "found",
      },
    });
    const editorDoc = schema.nodeFromJSON({
      type: "doc",
      content: [
        { type: "paragraph", attrs: { id: "p1" }, content: [text("One"), citeNode("a", 1)] },
        { type: "paragraph", attrs: { id: "p2" }, content: [text("Two"), citeNode("a", 1)] },
        { type: "paragraph", attrs: { id: "p3" }, content: [text("Three"), citeNode("a", 1)] },
        { type: "paragraph", attrs: { id: "p4" }, content: [text("Four"), citeNode("b", 2)] },
        { type: "paragraph", attrs: { id: "p5" }, content: [text("Five"), citeNode("b", 2)] },
      ],
    });
    const clusters = clusterCitations(editorDoc);
    const sigs = clusters.map((c) => c.signature);
    const formatted = {
      style: "chicago-notes" as const,
      form: "note" as const,
      clusters: [
        { runs: [{ text: "Smith, Contract, § 4, p. 1." }] },
        { runs: [{ text: "Id." }] },
        { runs: [{ text: "Smith, Contract, § 4, p. 1." }] },
        { runs: [{ text: "Jones, Memo, p. 2." }] },
        { runs: [{ text: "Jones, Memo, p. 2." }] },
      ],
      bibliography: [],
      hangingIndent: false,
    };
    const styledMap = styledNotesMap(clusters, formatted, sigs, { documents: null });
    const numbered = numberFootnotes(editorDoc, "note", { documents: null }, styledMap);
    expect(numbered.citations.map((c) => c.number)).toEqual([1, 2, 1, 3, 3]);
    expect(numbered.citations.map((c) => c.footnote)).toEqual([true, true, false, true, false]);
  });
});

/** The Word file of a Note whose lines each cite one page of one Document. */
async function linesCiting(pages: readonly number[]) {
  const core = startCore(await createTempDataFolder(), { now: manualClock().now });
  const sources = await createTempDataFolder();
  const [resume] = (await addAndProcess(core, [
    await writeSourceFile(sources, "Resume.txt", "Eight years of product work."),
  ])) as [Document];
  const mind = await core.createMind({ title: "Summary" });
  const client = await connectToMind(core, mind.id);
  writeMind(
    client,
    pages.map((page, index) => ({
      type: "paragraph",
      content: [
        text(`Line ${index + 1}`),
        {
          type: "citation",
          attrs: {
            passageId: `p-${index}`,
            documentId: resume.id,
            documentName: resume.name,
            contentHash: resume.contentHash,
            pageFrom: page,
            pageTo: page,
            quote: "Eight years of product work.",
            check: "found",
            checkReason: null,
          },
        },
      ],
    })),
  );
  await client.settled();
  const files = unzip((await core.exportMind(mind.id, { format: "docx" })).data);
  return { core, sources, files };
}

describe("a repeated footnote in Word (#1381)", () => {
  test("deleting the first citing sentence in fresh export and in Word round-trip leaves every NOTEREF pointing at a live bookmark", async () => {
    const core = startCore(await createTempDataFolder(), { now: manualClock().now });
    const sources = await createTempDataFolder();
    const [resume] = (await addAndProcess(core, [
      await writeSourceFile(sources, "黄珊简历.txt", "黄珊，产品经理。"),
    ])) as [Document];

    const pages = [1, 1, 2, 1, 1, 2, 1, 1, 2, 1];
    const mind = await core.createMind({ title: "候选人摘要" });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      pages.map((page, index) => ({
        type: "paragraph",
        content: [
          text(`第 ${index + 1} 句`),
          {
            type: "citation",
            attrs: {
              passageId: `p-${index}`,
              documentId: resume.id,
              documentName: resume.name,
              contentHash: resume.contentHash,
              pageFrom: page,
              pageTo: page,
              quote: "黄珊，产品经理。",
              check: "found",
              checkReason: null,
            },
          },
          text("。"),
        ],
      })),
    );
    await client.settled();

    // 1. Initial 7x p.1 + 3x p.2 export: 2 footnotes, 8 NOTEREFs, 0 package problems.
    const initial = await core.exportMind(mind.id, { format: "docx" });
    expect(initial.footnotes).toBe(2);
    expect((await inspectPackage(initial.data)).problems).toEqual([]);
    const initFiles = unzip(initial.data);
    for (const [name, content] of initFiles) {
      if (name.endsWith(".xml") || name.endsWith(".rels"))
        checkWellFormed(content.toString("utf8"));
    }
    expect(crossReferences(part(initFiles, "word/document.xml")).referenced).toHaveLength(8);

    // 2. Import that .docx into IncarnaMind, delete the first citing sentence, and re-export via wordPatch.
    const own = Buffer.from(initial.data);
    for (const [name, bytes] of [
      ["本机.docx", own],
      ["另一台电脑.docx", fromAnotherComputer(own)],
    ] as const) {
      const { mindId, client: wordClient } = await importWordBytes(core, sources, bytes, {
        name,
        origin: "own",
      });
      editMind(wordClient, (blocks) => blocks.slice(1));
      await wordClient.settled();

      const patched = await core.exportMind(mindId, { format: "docx" });
      expect((await inspectPackage(patched.data)).problems).toEqual([]);
      const patchedFiles = unzip(patched.data);
      for (const [name, content] of patchedFiles) {
        if (name.endsWith(".xml") || name.endsWith(".rels"))
          checkWellFormed(content.toString("utf8"));
      }
      const patchedDoc = part(patchedFiles, "word/document.xml");
      const patchedNotes = footnotesOf(part(patchedFiles, "word/footnotes.xml"));
      expect(Object.keys(patchedNotes)).toHaveLength(2);
      const refs = crossReferences(patchedDoc);
      expect(refs.marks).toHaveLength(2);
      expect(refs.referenced).toHaveLength(7);
      expect(shownMarks(patchedDoc).map((each) => each.shows)).toEqual([1, 2, 1, 1, 2, 1, 1, 2, 1]);
    }

    // 3. Delete the first citing sentence in the original Note and fresh-export: also 0 dangling NOTEREFs.
    editMind(client, (blocks) => blocks.slice(1));
    await client.settled();
    const afterDelete = await core.exportMind(mind.id, { format: "docx" });
    expect(afterDelete.footnotes).toBe(2);
    expect((await inspectPackage(afterDelete.data)).problems).toEqual([]);
  });

  test("repairOrphanedNoteRefs keeps w:fldLock NOTEREF displays unchanged while updating unlocked NOTEREFs", () => {
    const bookmark = (id: number, name: string, noteId: string) =>
      `<w:bookmarkStart w:id="${id}" w:name="${name}"/><w:r><w:footnoteReference w:id="${noteId}"/></w:r><w:bookmarkEnd w:id="${id}"/>`;
    const noteRefField = (name: string, shown: string, locked: boolean) =>
      `<w:r><w:fldChar w:fldCharType="begin"${locked ? ' w:fldLock="true"' : ""}/></w:r>` +
      `<w:r><w:instrText xml:space="preserve"> NOTEREF ${name} \\h </w:instrText></w:r>` +
      `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
      `<w:r><w:t>${shown}</w:t></w:r>` +
      `<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

    const baseXml =
      `<w:body>` +
      `<w:p>${bookmark(1, "_Ref1", "1")}</w:p>` +
      `<w:p>${bookmark(2, "_Ref2", "2")}</w:p>` +
      `<w:p>${noteRefField("_Ref1", "1", false)}</w:p>` +
      `<w:p>${noteRefField("_Ref1", "1", false)}</w:p>` +
      `<w:p>${noteRefField("_Ref1", "1", true)}</w:p>` +
      `</w:body>`;
    // Delete the first paragraph holding _Ref1's bookmark; _Ref2 becomes #1 and promoted _Ref1 becomes #2.
    const nextXml =
      `<w:body>` +
      `<w:p>${bookmark(2, "_Ref2", "2")}</w:p>` +
      `<w:p>${noteRefField("_Ref1", "1", false)}</w:p>` +
      `<w:p>${noteRefField("_Ref1", "1", false)}</w:p>` +
      `<w:p>${noteRefField("_Ref1", "1", true)}</w:p>` +
      `</w:body>`;

    let nextId = 10;
    const repaired = repairOrphanedNoteRefs(
      { text: baseXml, root: parseXml(baseXml) },
      nextXml,
      () => nextId++,
      { bodiesOpen: true, renumbers: true },
    );
    expect(repaired.keptFootnotes.has("1")).toBe(true);
    // Unlocked NOTEREF updated from "1" to "2"; locked NOTEREF kept its saved display "1".
    const fields = [
      ...repaired.text.matchAll(
        /<w:fldChar w:fldCharType="begin"([^>]*)\/>[\s\S]*?<w:t>([^<]*)<\/w:t>/g,
      ),
    ];
    expect(fields).toHaveLength(2);
    expect(fields[0]?.[1]).toBe("");
    expect(fields[0]?.[2]).toBe("2");
    expect(fields[1]?.[1]).toContain('w:fldLock="true"');
    expect(fields[1]?.[2]).toBe("1");
  });

  test("a file that numbers its footnotes its own way keeps the numbers its cross-references show", async () => {
    const { core, sources, files } = await linesCiting([1, 2, 1, 1, 2]);
    const settings = "word/settings.xml";
    const document = "word/document.xml";
    /** The numbers shown once the first line, which holds footnote 1's own mark, is deleted. */
    const shownAfterDeleting = async (
      from: (bytes: Buffer) => Buffer,
      name: string,
      changed: string,
      before: RegExp,
      xml: string,
    ) => {
      const bytes = buildZip(
        [...files].map(([entry, data]) => ({
          name: entry,
          data: entry === changed ? data.toString("utf8").replace(before, `${xml}$&`) : data,
        })),
      );
      const { mindId, client: word } = await importWordBytes(core, sources, from(bytes), {
        name: `${name}.docx`,
        origin: "own",
      });
      editMind(word, (blocks) => blocks.slice(1));
      await word.settled();
      const patched = await core.exportMind(mindId, { format: "docx" });
      expect((await inspectPackage(patched.data)).problems).toEqual([]);
      const xmlNow = part(unzip(patched.data), document);
      expect(crossReferences(xmlNow).marks).toHaveLength(2);
      return crossReferences(xmlNow).results.map((each) => each.shows);
    };
    const inSettings = (own: string) =>
      [settings, /<w:footnote w:id="-1"\/>/, own] as [string, RegExp, string];
    const inSection = (own: string) =>
      [document, /<w:pgSz\b/, `<w:footnotePr>${own}</w:footnotePr>`] as [string, RegExp, string];

    for (const from of [(own: Buffer) => own, fromAnotherComputer]) {
      expect(
        await shownAfterDeleting(from, "Plain", ...inSettings('<w:numStart w:val="1"/>')),
      ).toEqual([2, 1]);
    }
    const asInTheFile = [1, 2];
    for (const [name, where] of [
      ["Starts at 5", inSettings('<w:numStart w:val="5"/>')],
      ["Restarts each page", inSettings('<w:numRestart w:val="eachPage"/>')],
      ["Section in roman", inSection('<w:numFmt w:val="lowerRoman"/>')],
      ["Section restarts", inSection('<w:numRestart w:val="eachSect"/>')],
    ] as const) {
      expect([name, await shownAfterDeleting(fromAnotherComputer, name, ...where)]).toEqual([
        name,
        asInTheFile,
      ]);
    }
  });

  test("a cross-reference that becomes the footnote's mark leaves what stands around it, and a locked one is left alone", async () => {
    const { core, sources, files } = await linesCiting([1, 1, 1]);
    const document = "word/document.xml";
    const begin = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>';
    const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
    const locked = '<w:r><w:fldChar w:fldCharType="begin" w:fldLock="1"/></w:r>';
    const written = async (
      name: string,
      file: (xml: string) => string,
      edit: (blocks: JSONContent[]) => JSONContent[],
    ) => {
      const bytes = buildZip(
        [...files].map(([entry, data]) => ({
          name: entry,
          data: entry === document ? file(data.toString("utf8")) : data,
        })),
      );
      const { mindId, client } = await importWordBytes(core, sources, fromAnotherComputer(bytes), {
        name: `${name}.docx`,
        origin: "own",
      });
      editMind(client, edit);
      await client.settled();
      const patched = await core.exportMind(mindId, { format: "docx" });
      const now = unzip(patched.data);
      const xml = part(now, document);
      checkWellFormed(xml);
      return {
        problems: (await inspectPackage(patched.data)).problems,
        paragraphs: xml.match(/<w:p>.*?<\/w:p>/gs) ?? [],
        notes: Object.keys(footnotesOf(part(now, "word/footnotes.xml"))).length,
        ...crossReferences(xml),
      };
    };
    const firstLine = (blocks: JSONContent[]) => blocks.slice(1);

    const around = await written(
      "Words around",
      (xml) =>
        xml
          .replace(
            begin,
            '<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve"> as held </w:t><w:fldChar w:fldCharType="begin"/></w:r>',
          )
          .replace(
            end,
            '<w:r><w:rPr><w:b/></w:rPr><w:fldChar w:fldCharType="end"/><w:t xml:space="preserve"> before the court</w:t></w:r>',
          ),
      firstLine,
    );
    expect(around.problems).toEqual([]);
    expect(around.marks).toHaveLength(1);
    expect(around.referenced).toEqual([around.bookmarks[0]?.name]);
    expect(around.paragraphs[0]).toMatch(
      /Line 2<\/w:t><\/w:r><w:bookmarkStart [^>]*><w:r><w:rPr><w:i\/><\/w:rPr><w:t xml:space="preserve"> as held <\/w:t><\/w:r><w:bookmarkStart [^>]*><w:r>.*<w:footnoteReference [^>]*><\/w:r><w:bookmarkEnd [^>]*><w:r><w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve"> before the court<\/w:t><\/w:r><w:bookmarkEnd [^>]*><\/w:p>$/,
    );

    const markOnly = await written(
      "Mark only",
      (xml) => xml,
      ([line, ...rest]) => [
        { ...line, content: line?.content?.filter((each) => each.type !== "footnote") },
        ...rest,
      ],
    );
    expect(markOnly.problems).toEqual([]);
    expect(markOnly.paragraphs[0]).not.toContain('w:name="_Ref');
    expect(markOnly.paragraphs[1]).toContain("w:footnoteReference");
    expect(markOnly.marks).toHaveLength(1);
    expect(markOnly.notes).toBe(1);
    expect(markOnly.referenced).toEqual([markOnly.bookmarks[0]?.name]);

    const firstLocked = await written(
      "First locked",
      (xml) => xml.replace(begin, locked),
      firstLine,
    );
    expect(firstLocked.problems).toEqual([]);
    expect(firstLocked.paragraphs[0]).toContain(locked);
    expect(firstLocked.paragraphs[1]).toContain("w:footnoteReference");
    expect(firstLocked.referenced).toEqual([firstLocked.bookmarks[0]?.name]);

    const allLocked = await written(
      "All locked",
      (xml) => xml.replaceAll(begin, locked),
      firstLine,
    );
    expect(allLocked.marks).toEqual([]);
    expect(allLocked.notes).toBe(0);
    expect(allLocked.referenced).toHaveLength(2);

    const simple = await written(
      "Simple field",
      (xml) =>
        xml.replace(
          /<w:r><w:fldChar w:fldCharType="begin"\/><\/w:r><w:r><w:instrText[^>]*>([^<]*)<\/w:instrText><\/w:r><w:r><w:fldChar w:fldCharType="separate"\/><\/w:r>(<w:r>.*?<\/w:r>)<w:r><w:fldChar w:fldCharType="end"\/><\/w:r>/,
          '<w:fldSimple w:instr="$1">$2</w:fldSimple>',
        ),
      firstLine,
    );
    expect(simple.problems).toEqual([]);
    expect(simple.paragraphs[0]).not.toContain("w:fldSimple");
    expect(simple.marks).toHaveLength(1);
    expect(simple.referenced).toEqual([simple.bookmarks[0]?.name]);
  });
});

describe("what an AI reads is as it was (#1381)", () => {
  test("a connected AI's search, cite and read_mind keep § before a clause's heading", async () => {
    expect(englishLocation({ kind: "section", heading: "Section 12" })).toBe("§ Section 12");
    const { core } = await startAgentsCore(scriptedModel(() => ({ text: "" })));
    try {
      const folder = await core.createLibraryGroup({ name: "Deals", description: "" });
      const [contract] = (await addAndProcess(core, [await contractFile()])) as [Document];
      await core.assignDocumentGroup(contract.id, folder.id);
      await core.setAgentsEnabled(true);
      const connected = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(connected.launch);
      const call = async <T>(name: string, args: Record<string, unknown>) =>
        (await agent.callTool({ name, arguments: args })).structuredContent as T;
      try {
        const { passages } = await call<{
          passages: { passageId: string; location: string | null; text: string }[];
        }>("search", { query: CLAUSE_1, folderIds: [folder.id] });
        const passage = passages.find((each) => each.text.includes(CLAUSE_1));
        expect(passage?.location).toBe("§ 第一条 开发内容");
        const { citations } = await call<{
          citations: { cite: string; location: string | null }[];
        }>("cite", { citations: [{ passageId: passage?.passageId, quote: CLAUSE_1 }] });
        expect(citations[0]?.location).toBe("§ 第一条 开发内容");
        const { mindId } = await call<{ mindId: string }>("create_mind", {
          title: "Deal memo",
          markdown: `Scope ${citations[0]?.cite}.`,
          folderId: folder.id,
        });
        const { markdown } = await call<{ markdown: string }>("read_mind", { mindId });
        expect(markdown).toContain(`${CONTRACT}, § 第一条 开发内容`);
      } finally {
        await agent.close();
      }
    } finally {
      core.close();
    }
  });

  test("a highlight reaches the in-app AI with § before its clause's heading", async () => {
    const read: string[] = [];
    const model = scriptedModel((call) => {
      const searched = call.results.find((result) => result.tool === "search_documents");
      if (!searched) {
        return { calls: [{ tool: "search_documents", input: { query: "ordering app" } }] };
      }
      read.push(searched.text);
      return { text: "An ordering app." };
    });
    const { core } = await transcribingCore(await createTempDataFolder(), { model });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const [contract] = (await addAndProcess(core, [await contractFile()])) as [Document];
      await core.createAnnotation({
        documentId: contract.id,
        parts: [{ text: CLAUSE_1, unit: 2 }],
        note: "ordering app",
        colour: "yellow",
      });
      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id });
      const asked = await core.askMeetingQuestion({
        meetingId: meeting.id,
        text: "Which ordering app?",
      });
      expect(asked.asked).toBe(true);
      if (asked.asked) await answerEnded(core, asked.answerId);
      expect(read.join("\n")).toContain(`${CONTRACT}, § 第一条 开发内容:`);
    } finally {
      core.close();
    }
  });
});

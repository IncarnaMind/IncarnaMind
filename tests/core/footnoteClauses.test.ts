import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getSchema, type JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { inspectPackage } from "../../eval/word/corpus";
import { DATABASE_FILE } from "../../src/core";
import type { CitationLocation, CitedWork, Document } from "../../src/core/api";
import { exportLabels } from "../../src/core/exports/labels";
import { renderMarkdown } from "../../src/core/exports/markdown";
import { renderPrintHtml } from "../../src/core/exports/printHtml";
import { numberCitations } from "../../src/core/exports/sourcePack";
import { repairOrphanedNoteRefs } from "../../src/core/exports/wordPatch/noteRefs";
import { type Block, type Footnote, type Inline, NO_MARKS } from "../../src/core/mindText";
import { openDatabase } from "../../src/core/storage";
import { clusterCitations } from "../../src/renderer/src/editor/citationClusters";
import { numberFootnotes } from "../../src/renderer/src/editor/citationNumbers";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { styledNotesMap } from "../../src/renderer/src/editor/styledNoteReuse";
import { overlapsCitation } from "../../src/shared/citationOverlap";
import {
  citationReference,
  citationSource,
  citedLocation,
  quoteStanding,
  whereQuoteStands,
} from "../../src/shared/citations";
import { translate } from "../../src/shared/i18n";
import {
  englishLocation,
  englishPrintedLocation,
  formatLocation,
  locationOf,
  parseLocation,
  parseRequestedLocation,
  quoteInUnits,
  sameStoredPageLocation,
  type Translate,
} from "../../src/shared/locations";
import { findPdfSection, indexPdfSections, pdfSectionAt } from "../../src/shared/pdfSections";
import { withPageChecked } from "../../src/shared/scanConfirmed";
import { sourceParts, sourcesOf } from "../../src/shared/sources";
import type { UnitText } from "../../src/shared/units";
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
import { buildPdf } from "../helpers/pdf";
import { fakePrinter } from "../helpers/printer";
import { transcribingCore } from "../helpers/transcription";

const tEn: Translate = (key, params) => translate("en", key, params);
const tZh: Translate = (key, params) => translate("zh-CN", key, params);

const text = (value: string): JSONContent => ({ type: "text", text: value });
const words = (value: string): Inline => ({ kind: "text", text: value, marks: NO_MARKS });
const paragraph = (...content: Inline[]): Block => ({ kind: "paragraph", content });

describe("PDF clause and section formatting and deduplication (#1381)", () => {
  test("formats bare clauses with §, omits § on self-naming numbers, truncates >60-char titles, and stays backward-compatible", () => {
    const bare: CitationLocation = { kind: "page", from: 1, to: 1, section: "4. Confidentiality" };
    expect(formatLocation(bare, tEn)).toBe("§ 4. Confidentiality, p. 1");
    expect(formatLocation(bare, tZh)).toBe("§ 4. Confidentiality，第 1 页");
    expect(englishPrintedLocation(bare)).toBe("§ 4. Confidentiality, p. 1");
    expect(englishLocation(bare)).toBe("p. 1");

    expect(formatLocation({ kind: "page", from: 88, to: 88, section: "Note 12" }, tEn)).toBe(
      "Note 12, p. 88",
    );
    expect(formatLocation({ kind: "page", from: 3, to: 3, section: "Article 5" }, tEn)).toBe(
      "Article 5, p. 3",
    );
    expect(formatLocation({ kind: "page", from: 1, to: 1, section: "第四条 保密" }, tZh)).toBe(
      "第四条 保密，第 1 页",
    );
    expect(formatLocation({ kind: "page", from: 2, to: 2, section: "第三章 第二节" }, tZh)).toBe(
      "第三章 第二节，第 2 页",
    );
    expect(formatLocation({ kind: "page", from: 5, to: 5, section: "附注七" }, tZh)).toBe(
      "附注七，第 5 页",
    );
    expect(formatLocation({ kind: "page", from: 5, to: 5, section: "七、关联交易" }, tZh)).toBe(
      "§ 七、关联交易，第 5 页",
    );
    // No title: number only.
    expect(formatLocation({ kind: "page", from: 2, to: 2, section: "4.2" }, tEn)).toBe(
      "§ 4.2, p. 2",
    );

    // Titles over 60 characters are cut at a word boundary with "…".
    const longTitle =
      "Obligations Regarding Confidential Proprietary Technical Information And Trade Secrets";
    const pages: UnitText[] = [
      {
        page: 1,
        kind: "page",
        text: `1. Scope.\nFirst clause body.\n2. ${longTitle}.\nSecond clause body sentence.`,
      },
    ];
    const page0 = pages[0];
    const section = page0
      ? findPdfSection(pages, 1, page0.text.indexOf("Second clause body"))
      : null;
    expect(section).not.toBeNull();
    const titlePart = (section ?? "").replace(/^2\.\s*/, "");
    expect(titlePart.length).toBeLessThanOrEqual(61);
    expect(titlePart.endsWith("…")).toBe(true);
    expect(titlePart).not.toContain("Secret…");

    // Round-trip through parseLocation and parseRequestedLocation.
    expect(parseLocation(JSON.stringify(bare))).toEqual(bare);
    expect(parseLocation({ kind: "page", from: 1, to: 1 })).toEqual({
      kind: "page",
      from: 1,
      to: 1,
    });
    expect(parseRequestedLocation("§ 4. Confidentiality, p. 1")).toEqual({
      kind: "page",
      from: 1,
      to: 1,
    });
    expect(parseRequestedLocation("第四条 保密，第 3 页")).toEqual({
      kind: "page",
      from: 3,
      to: 3,
    });
  });

  test("never prints 'Name, § Name' on any surface (section, page, or Word heading)", () => {
    const sameSection = {
      documentId: "d1",
      documentName: "Mutual NDA",
      location: { kind: "section" as const, heading: "Mutual NDA" },
      check: "found" as const,
    };
    expect(citationSource(sameSection, tEn, "en")).toEqual({
      name: "Mutual NDA",
      where: null,
      text: "Mutual NDA",
    });
    expect(citedLocation(sameSection, tEn, null, true)).toBeNull();
    expect(citationReference(sameSection)).toBe("[Mutual NDA]");
    expect(sourceParts(sameSection, { language: "en", documents: null })).toEqual({
      name: "Mutual NDA",
      location: null,
    });

    const samePageSection = {
      documentId: "d1",
      documentName: "Mutual NDA.pdf",
      location: { kind: "page" as const, from: 1, to: 1, section: "Mutual NDA" },
      check: "found" as const,
    };
    expect(citationSource(samePageSection, tEn, "en").text).toBe("Mutual NDA.pdf, p. 1");
    expect(citedLocation(samePageSection, tEn, null, true)).toBe("p. 1");
    expect(citationReference(samePageSection)).toBe("[Mutual NDA.pdf, p. 1]");

    const withParagraph = {
      documentId: "d1",
      documentName: "Mutual NDA",
      location: {
        kind: "section" as const,
        heading: "Mutual NDA",
        paragraphs: { from: 2, to: 2 },
      },
      check: "found" as const,
    };
    expect(citedLocation(withParagraph, tEn, null, true)).toBe("¶\u00a02");
  });
});

describe("three clauses on one PDF page separate everywhere (#1381)", () => {
  test("Note, Citation card, Word, PDF, Markdown, Copy with Citations, Source Pack and connected AI all show three footnotes", async () => {
    const { printed, printer } = fakePrinter();
    const core = startCore(await createTempDataFolder(), { now: manualClock().now, printer });
    const sources = await createTempDataFolder();
    const pdfBytes = buildPdf([
      {
        lines: [
          "MUTUAL NON-DISCLOSURE AGREEMENT",
          "1. Definitions. Confidential Information means all non-public business records disclosed hereunder.",
          "2. Confidentiality. The receiving party shall keep all disclosed materials strictly confidential.",
          "3. Term. This agreement remains in effect for three years from the effective date.",
        ],
      },
    ]);
    const pdfPath = await writeSourceFile(sources, "Mutual NDA.pdf", Buffer.from(pdfBytes));
    const [nda] = (await addAndProcess(core, [pdfPath])) as [Document];

    const q1 =
      "Confidential Information means all non-public business records disclosed hereunder.";
    const q2 = "The receiving party shall keep all disclosed materials strictly confidential.";
    const q3 = "This agreement remains in effect for three years from the effective date.";

    const c1 = await core.citeSelection({
      documentId: nda.id,
      parts: [{ text: q1, unit: 1 }],
    });
    const c2 = await core.citeSelection({
      documentId: nda.id,
      parts: [{ text: q2, unit: 1 }],
    });
    const c3 = await core.citeSelection({
      documentId: nda.id,
      parts: [{ text: q3, unit: 1 }],
    });

    expect(c1.location).toEqual({ kind: "page", from: 1, to: 1, section: "1. Definitions" });
    expect(c2.location).toEqual({ kind: "page", from: 1, to: 1, section: "2. Confidentiality" });
    expect(c3.location).toEqual({ kind: "page", from: 1, to: 1, section: "3. Term" });
    expect(c2.location ? englishPrintedLocation(c2.location) : null).toBe(
      "§ 2. Confidentiality, p. 1",
    );
    expect(c2.location ? englishLocation(c2.location) : null).toBe("p. 1");

    const mind = await core.createMind({ title: "NDA Summary" });
    const client = await connectToMind(core, mind.id);
    const makeCite = (c: typeof c1): JSONContent => ({
      type: "citation",
      attrs: {
        passageId: c.passageId,
        documentId: nda.id,
        documentName: nda.name,
        contentHash: c.contentHash,
        pageFrom: c.pageFrom,
        pageTo: c.pageTo,
        location: c.location,
        quote: c.quote,
        check: c.check,
        checkReason: c.checkReason,
      },
    });
    writeMind(client, [
      { type: "paragraph", content: [text("Scope "), makeCite(c1), text(".")] },
      { type: "paragraph", content: [text("Duty "), makeCite(c2), text(".")] },
      { type: "paragraph", content: [text("Length "), makeCite(c3), text(".")] },
    ]);
    await client.settled();

    const live = await core.listDocuments();
    const doc = readMind(client);
    const screen = numberFootnotes(doc, "numbered", { documents: live }).citations;
    expect(screen.map((each) => each.number)).toEqual([1, 2, 3]);
    expect(screen.map((each) => citationSource(each.attributes, tEn, "en", live).text)).toEqual([
      "Mutual NDA, § 1. Definitions, p. 1",
      "Mutual NDA, § 2. Confidentiality, p. 1",
      "Mutual NDA, § 3. Term, p. 1",
    ]);

    // Copy with Citations / sourcesOf
    const copied = sourcesOf(
      screen.map((each) => each.attributes),
      { language: "en", documents: live },
    );
    expect(copied[0]?.locations).toEqual([
      "§ 1. Definitions, p. 1",
      "§ 2. Confidentiality, p. 1",
      "§ 3. Term, p. 1",
    ]);

    // Word export
    const docx = await core.exportMind(mind.id, { format: "docx" });
    expect(docx.footnotes).toBe(3);
    const files = unzip(docx.data);
    expect(footnotesOf(part(files, "word/footnotes.xml"))).toEqual({
      "1": "Mutual NDA, § 1. Definitions, p. 1",
      "2": "Mutual NDA, § 2. Confidentiality, p. 1",
      "3": "Mutual NDA, § 3. Term, p. 1",
    });

    // PDF export
    const pdf = await core.exportMind(mind.id, { format: "pdf" });
    expect(pdf.footnotes).toBe(3);
    expect(printed[0]?.notes).toEqual([
      "Mutual NDA, § 1. Definitions, p. 1",
      "Mutual NDA, § 2. Confidentiality, p. 1",
      "Mutual NDA, § 3. Term, p. 1",
    ]);

    // Markdown export
    const md = await core.exportMind(mind.id, { format: "markdown" });
    expect(md.footnotes).toBe(3);
    const mdText = new TextDecoder().decode(md.data);
    expect(mdText).toContain("[^1]: Mutual NDA, § 1. Definitions, p. 1");
    expect(mdText).toContain("[^2]: Mutual NDA, § 2. Confidentiality, p. 1");
    expect(mdText).toContain("[^3]: Mutual NDA, § 3. Term, p. 1");

    // Source Pack numbering separates all three clauses too.
    const packBlocks: Block[] = screen.map((each, i) =>
      paragraph(words(`Clause ${i + 1}`), {
        kind: "citation",
        footnote: {
          source: citationSource(each.attributes, tEn, "en", live).text,
          unverified: false,
        },
        work: {
          documentId: nda.id,
          documentName: nda.name,
          contentHash: nda.contentHash,
          location: each.attributes.location ?? null,
        },
      }),
    );
    const attrsByFootnote = new Map<Footnote, Partial<(typeof screen)[number]["attributes"]>>(
      packBlocks.map((b, i) => [
        (
          (b as Extract<Block, { kind: "paragraph" }>).content[1] as Extract<
            Inline,
            { kind: "citation" }
          >
        ).footnote,
        screen[i]?.attributes ?? {},
      ]),
    );
    expect(numberCitations(packBlocks, "numbered", attrsByFootnote).map((c) => c.number)).toEqual([
      1, 2, 3,
    ]);
  });
});

describe("Chinese contracts and reports (real .docx and helper PDFs, #1381)", () => {
  test("real Chinese .docx contracts suppress 'Name, § Name' and omit § on 第X条 headings", async () => {
    const core = startCore(await createTempDataFolder(), { now: manualClock().now });
    const sources = await createTempDataFolder();
    const realDocx = resolve(
      __dirname,
      "../../resources/examples/contracts/zh-CN/软件开发服务合同.docx",
    );
    const copied = await writeSourceFile(sources, "软件开发服务合同.docx", readFileSync(realDocx));
    const [contract] = (await addAndProcess(core, [copied])) as [Document];

    const cTitle = await core.citeSelection({
      documentId: contract.id,
      parts: [{ text: "委托方（甲方）：松溪生鲜连锁有限公司", unit: 1 }],
    });
    const cClause1 = await core.citeSelection({
      documentId: contract.id,
      parts: [{ text: "为甲方开发一套门店订货小程序", unit: 2 }],
    });
    expect(cTitle.check).toBe("found");
    expect(cClause1.check).toBe("found");

    const live = await core.listDocuments();
    // Unit 1's heading equals the Document's name -> never prints "软件开发服务合同，§ 软件开发服务合同".
    expect(
      citationSource(
        {
          documentId: contract.id,
          documentName: contract.name,
          location: cTitle.location,
          check: "found",
        },
        tZh,
        "zh-CN",
        live,
      ).text,
    ).toBe("软件开发服务合同");
    // Unit 2's heading is "第一条 开发内容" -> self-naming, no "§ ".
    expect(
      citationSource(
        {
          documentId: contract.id,
          documentName: contract.name,
          location: cClause1.location,
          check: "found",
        },
        tZh,
        "zh-CN",
        live,
      ).text,
    ).toBe("软件开发服务合同，第一条 开发内容");
  });

  test("Chinese contract PDF (第X条, 第三章 第二节) and report PDF (附注, 一、（一）) resolve exact clauses", async () => {
    const core = startCore(await createTempDataFolder(), { now: manualClock().now });
    const sources = await createTempDataFolder();

    const contractPdf = buildPdf([
      {
        chineseLines: [
          "技术合作协议",
          "第一章 总则",
          "第一条 合作目标",
          "双方同意就人工智能数据平台开展长期合作。",
          "第二条 合作期限",
          "本协议有效期为三年，自签署之日起计算。",
        ],
      },
      {
        chineseLines: [
          "第三章 权利与义务",
          "第一节 交付标准",
          "乙方应按约定时间节点提交完整技术文档。",
          "第二节 保密义务",
          "任何一方未经书面同意不得向第三方披露保密信息。",
          "第三条 违约责任",
          "一方违约给对方造成损失的，应当承担赔偿责任。",
          "第四条 争议解决",
          "因本协议引起的争议，双方应先友好协商解决。",
        ],
      },
    ]);
    const reportPdf = buildPdf([
      {
        chineseLines: [
          "2025年度财务报告",
          "一、经营概况",
          "（一）主营业务收入",
          "本年度主营业务收入较上年同期增长百分之十五。",
          "（二）毛利率变化",
          "核心产品毛利率保持在百分之四十以上。",
          "二、财务数据摘要",
          "公司整体现金流充裕，资产负债率保持稳健。",
        ],
      },
      {
        chineseLines: [
          "附注六 货币资金",
          "期末货币资金余额主要包括银行存款及现金。",
          "附注七 应收账款",
          "应收账款账龄在一年以内的占比超过九成。",
        ],
      },
    ]);

    const [zhContract, zhReport] = (await addAndProcess(core, [
      await writeSourceFile(sources, "技术合作协议.pdf", Buffer.from(contractPdf)),
      await writeSourceFile(sources, "2025年度财务报告.pdf", Buffer.from(reportPdf)),
    ])) as [Document, Document];

    const cSec = await core.citeSelection({
      documentId: zhContract.id,
      parts: [{ text: "任何一方未经书面同意不得向第三方披露保密信息", unit: 2 }],
    });
    const cArt4 = await core.citeSelection({
      documentId: zhContract.id,
      parts: [{ text: "因本协议引起的争议", unit: 2 }],
    });
    expect(cSec.location ? formatLocation(cSec.location, tZh) : null).toBe(
      "第三章 第二节 保密义务，第 2 页",
    );
    expect(cArt4.location ? formatLocation(cArt4.location, tZh) : null).toBe(
      "第四条 争议解决，第 2 页",
    );

    const rSub = await core.citeSelection({
      documentId: zhReport.id,
      parts: [{ text: "本年度主营业务收入较上年同期增长百分之十五", unit: 1 }],
    });
    const rNote = await core.citeSelection({
      documentId: zhReport.id,
      parts: [{ text: "应收账款账龄在一年以内的占比超过九成", unit: 2 }],
    });
    expect(rSub.location ? formatLocation(rSub.location, tZh) : null).toBe(
      "§ 一、（一）主营业务收入，第 1 页",
    );
    expect(rNote.location ? formatLocation(rNote.location, tZh) : null).toBe(
      "附注七 应收账款，第 2 页",
    );
  });
});

describe("PDF edge cases: two columns, scanned OCR, schedules restarting numbering, and noise (#1381)", () => {
  test("two-column PDF, scanned OCR pages, and schedules restarting numbering detect exact clauses with 0 false positives", async () => {
    const twoColPdf = buildPdf([
      {
        placed: [
          { text: "1. Introduction", x: 50, y: 740, size: 12 },
          { text: "Left column body sentence explaining the scope.", x: 50, y: 720, size: 10 },
          { text: "2. Methodology", x: 320, y: 740, size: 12 },
          { text: "Right column body sentence describing experiments.", x: 320, y: 720, size: 10 },
        ],
      },
    ]);
    const core = startCore(await createTempDataFolder(), { now: manualClock().now });
    const sources = await createTempDataFolder();
    const [doc] = (await addAndProcess(core, [
      await writeSourceFile(sources, "TwoCol.pdf", Buffer.from(twoColPdf)),
    ])) as [Document];
    const left = await core.citeSelection({
      documentId: doc.id,
      parts: [{ text: "Left column body sentence explaining the scope.", unit: 1 }],
    });
    const right = await core.citeSelection({
      documentId: doc.id,
      parts: [{ text: "Right column body sentence describing experiments.", unit: 1 }],
    });
    expect(left.location).toEqual({ kind: "page", from: 1, to: 1, section: "1. Introduction" });
    expect(right.location).toEqual({ kind: "page", from: 1, to: 1, section: "2. Methodology" });

    // Schedules restarting numbering + noisy lines (running headers, dates, addresses, TOC, tables).
    const syntheticPages: UnitText[] = [
      {
        page: 1,
        kind: "page",
        text: "Contents\n1. Scope 2\n2. Fees 2\nSchedule 1 3",
      },
      {
        page: 2,
        kind: "page",
        text: [
          "MASTER SERVICES AGREEMENT 2",
          "1.1. Scope of Services. Supplier shall deliver the platform.",
          "2591 Dallas Parkway, Suite 100",
          "1.2. Fees and Payment. Invoices are payable within 30 days.",
          "90 days after notice.",
        ].join("\n"),
      },
      {
        page: 3,
        kind: "page",
        text: [
          "MASTER SERVICES AGREEMENT 3",
          "Schedule 1: Service Levels",
          "1.1. Uptime Target. Availability shall be at least 99.9%.",
          "1.2. Credits. Service credits apply to monthly fees.",
        ].join("\n"),
      },
      {
        page: 4,
        kind: "page",
        text: [
          "MASTER SERVICES AGREEMENT 4",
          "Schedule 2: Data Processing",
          "Note 1.1 Assumption 42 44",
          "Processor handles personal data strictly on documented instructions.",
        ].join("\n"),
        label: {
          tables: [
            {
              headings: ["Note", "Type", "2021", "2022"],
              rows: [["Note 1.1", "Assumption", "42", "44"]],
            },
          ],
        },
      },
    ];
    const idx = indexPdfSections(syntheticPages);
    const p2 = syntheticPages.slice(1, 2);
    const p3 = syntheticPages.slice(2, 3);
    const p4 = syntheticPages.slice(3, 4);
    const locScope = locationOf(
      p2,
      quoteInUnits(p2, "Supplier shall deliver the platform."),
      null,
      idx,
    );
    const locFees = locationOf(
      p2,
      quoteInUnits(p2, "Invoices are payable within 30 days."),
      null,
      idx,
    );
    const locUptime = locationOf(
      p3,
      quoteInUnits(p3, "Availability shall be at least 99.9%."),
      null,
      idx,
    );
    const locDpa = locationOf(
      p4,
      quoteInUnits(p4, "Processor handles personal data strictly"),
      null,
      idx,
    );
    expect(locScope).toEqual({ kind: "page", from: 2, to: 2, section: "1.1. Scope of Services" });
    expect(locFees).toEqual({ kind: "page", from: 2, to: 2, section: "1.2. Fees and Payment" });
    expect(locUptime).toEqual({ kind: "page", from: 3, to: 3, section: "1.1. Uptime Target" });
    expect(locDpa).toEqual({
      kind: "page",
      from: 4,
      to: 4,
      section: "Schedule 2: Data Processing",
    });
  });
});

describe("Markdown, PDF, Note and CSL citation styles share FootnoteNumbering (#1381)", () => {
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

  test("Markdown export numbers 1, 1, 2 with FootnoteNumbering, collapses adjacent repeats, and reports exact footnote count", () => {
    const blocks: Block[] = [
      paragraph(
        words("First"),
        cited("A", "Contract, § 1. Scope, p. 1"),
        cited("A", "Contract, § 1. Scope, p. 1"),
      ),
      paragraph(words("Again"), cited("A", "Contract, § 1. Scope, p. 1")),
      paragraph(
        words("Second"),
        cited("A", "Contract, § 2. Term, p. 1", {
          kind: "page",
          from: 1,
          to: 1,
          section: "2. Term",
        }),
      ),
    ];
    const md = renderMarkdown("Memo", blocks, exportLabels("en"));
    expect(md.footnotes).toBe(2);
    expect([...md.text.matchAll(/\[\^(\d+)\](?!:)/g)].map((m) => Number(m[1]))).toEqual([1, 1, 2]);
    expect(md.text).toContain("[^1]: Contract, § 1. Scope, p. 1");
    expect(md.text).toContain("[^2]: Contract, § 2. Term, p. 1");
    expect(md.text).not.toContain("[^3]:");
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

  test("CSL styles put section before page where allowed, keep page alone for raised numeric, and strip 'Name, § Name'", async () => {
    const core = startCore(await createTempDataFolder(), { now: manualClock().now });
    const sources = await createTempDataFolder();
    const [nda] = (await addAndProcess(core, [
      await writeSourceFile(sources, "Mutual NDA.txt", "Confidentiality clause text."),
    ])) as [Document];
    const locWithClause: CitationLocation = {
      kind: "page",
      from: 1,
      to: 1,
      section: "4. Confidentiality",
    };
    const locSameName: CitationLocation = {
      kind: "section",
      heading: "Mutual NDA",
    };

    const chicago = await core.formatCitations({
      style: "chicago-notes",
      language: "en",
      clusters: [
        { works: [{ documentId: nda.id, documentName: nda.name, location: locWithClause }] },
        { works: [{ documentId: nda.id, documentName: nda.name, location: locSameName }] },
      ],
    });
    const firstChicago = chicago.clusters[0]?.runs.map((r) => r.text).join("") ?? "";
    const secondChicago = chicago.clusters[1]?.runs.map((r) => r.text).join("") ?? "";
    expect(firstChicago).toContain("§ 4. Confidentiality, p. 1");
    expect(secondChicago).not.toContain("§ Mutual NDA");

    const apa = await core.formatCitations({
      style: "apa",
      language: "en",
      clusters: [
        { works: [{ documentId: nda.id, documentName: nda.name, location: locWithClause }] },
      ],
    });
    expect(apa.clusters[0]?.runs.map((r) => r.text).join("")).toContain(
      "§ 4. Confidentiality, p. 1",
    );

    // GB/T 7714 numeric puts a raised page number after [1]: keeps page alone, no long section text.
    const gbt = await core.formatCitations({
      style: "gb-t-7714-2015-numeric",
      language: "zh-CN",
      clusters: [
        { works: [{ documentId: nda.id, documentName: nda.name, location: locWithClause }] },
      ],
    });
    const gbtText = gbt.clusters[0]?.runs.map((r) => r.text).join("") ?? "";
    expect(gbtText).not.toContain("Confidentiality");
    expect(gbtText).toContain("1");
  });
});

describe("Word 7x p.1 + 3x p.2 reuse and deletion leaves no orphaned NOTEREF (#1381)", () => {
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
    const importedPath = await writeSourceFile(
      sources,
      "候选人摘要.docx",
      Buffer.from(initial.data),
    );
    const imported = await core.importWordFile({ path: importedPath, origin: "own" });
    expect(imported.ok).toBe(true);
    if (!imported.ok) throw new Error(`Word import failed: ${imported.refusal}`);
    const wordClient = await connectToMind(core, imported.mind.id);
    editMind(wordClient, (blocks) => blocks.slice(1));
    await wordClient.settled();

    const patched = await core.exportMind(imported.mind.id, { format: "docx" });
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

    // 3. Delete the first citing sentence in the original Note and fresh-export: also 0 dangling NOTEREFs.
    editMind(client, (blocks) => blocks.slice(1));
    await client.settled();
    const afterDelete = await core.exportMind(mind.id, { format: "docx" });
    expect(afterDelete.footnotes).toBe(2);
    expect((await inspectPackage(afterDelete.data)).problems).toEqual([]);
  });

  test("guards against huge ordinals, corroborates multi-level headings, resets on lone schedules, and keeps Section 1..4 page tops", () => {
    const pageUnit = (page: number, content: string): UnitText => ({
      page,
      kind: "page",
      text: content,
    });
    // Huge unsafe ordinal must not hang or loop in corroborateCandidates.
    const hugeUnits = [
      pageUnit(1, "Section 9007199254740992 Scope\nBody under an extreme ordinal."),
      pageUnit(2, "Section 9007199254740993 Term\nBody under another extreme ordinal."),
    ];
    const hugeIdx = indexPdfSections(hugeUnits);
    expect(hugeIdx.entries).toEqual([]);

    // Multi-level parent corroboration: 1. -> 1.1 -> 1.1.1 with 2. corroborating root.
    const nestedText = [
      "1. Scope",
      "General scope prose.",
      "1.1 Duties",
      "Duty details.",
      "1.1.1 Payment",
      "Payment is due within thirty days.",
      "2. Term",
      "Term lasts two years.",
    ].join("\n");
    const nestedUnits = [pageUnit(1, nestedText)];
    const nestedIdx = indexPdfSections(nestedUnits);
    const payPos = nestedText.indexOf("Payment is due");
    expect(pdfSectionAt(nestedIdx, 1, payPos)).toBe("1.1.1 Payment");

    // Lone uncorroborated explicit boundary ("Schedule A") resets prior clause instead of bleeding "2. Fees".
    const schedUnits = [
      pageUnit(1, "1. Scope\nScope body.\n2. Fees\nFees body."),
      pageUnit(2, "Schedule A: Services\nService item alpha in the schedule."),
    ];
    const schedIdx = indexPdfSections(schedUnits);
    const schedPos = schedUnits[1]?.text.indexOf("Service item alpha") ?? 0;
    expect(pdfSectionAt(schedIdx, 2, schedPos)).toBeNull();

    // Four pages starting with "Section 1".."Section 4" must not be collapsed into a running header.
    const topSectionUnits = [
      pageUnit(1, "Section 1\nScope\nFirst section body sentence."),
      pageUnit(2, "Section 2\nFees\nSecond section body sentence."),
      pageUnit(3, "Section 3\nConfidentiality\nThird section body sentence."),
      pageUnit(4, "Section 4\nTerm\nFourth section body sentence."),
    ];
    const topIdx = indexPdfSections(topSectionUnits);
    expect(pdfSectionAt(topIdx, 3, topSectionUnits[2]?.text.indexOf("Third section") ?? 0)).toBe(
      "Section 3 Confidentiality",
    );
  });

  test("an older Note, highlight and checked claim stored without section never read moved, never duplicate, and write nothing new on open", async () => {
    const dir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const clock = manualClock();
    let core = startCore(dir, { now: clock.now });
    try {
      const q =
        "Recipient shall hold all Confidential Information in strict confidence for five years.";
      const pdfBytes = buildPdf([
        {
          lines: [
            "1. Definitions",
            "Affiliate means any entity controlling or controlled by a party.",
            "2. Confidentiality",
            q,
            "3. Term",
            "This agreement remains in force for three years from the effective date.",
          ],
        },
      ]);
      const pdfPath = await writeSourceFile(sources, "NDA.pdf", Buffer.from(pdfBytes));
      const [nda] = await addAndProcess(core, [pdfPath]);
      if (!nda) throw new Error("Expected NDA Document");
      const fresh = await core.citeSelection({
        documentId: nda.id,
        parts: [{ text: q, unit: 1 }],
      });
      expect(fresh.location).toEqual({
        kind: "page",
        from: 1,
        to: 1,
        section: "2. Confidentiality",
      });

      // 1. Older Note: Citation and claimCheck mark stored WITHOUT `section`.
      const oldLocation: CitationLocation = { kind: "page", from: 1, to: 1 };
      const oldCiteAttrs = {
        passageId: fresh.passageId,
        documentId: nda.id,
        documentName: nda.name,
        contentHash: fresh.contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: oldLocation,
        quote: fresh.quote,
        check: "found" as const,
        checkReason: null,
      };
      const mind = await core.createMind({ title: "Older Note" });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Confidentiality runs for five years.",
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    state: "supported",
                    reason: null,
                    says: "NDA states five years.",
                    evidence: oldCiteAttrs,
                  },
                },
              ],
            },
            { type: "citation", attrs: oldCiteAttrs },
          ],
        },
      ]);
      await client.settled();
      const beforeOpen = readMind(client);
      await core.closeMind(mind.id);

      // Reopen the Note and re-check the Citation: must NOT read "moved" and must write nothing new into the Note.
      const reopened = await connectToMind(core, mind.id);
      await reopened.settled();
      expect(readMind(reopened)).toEqual(beforeOpen);

      const rechecked = await core.recheckCitation({
        documentId: nda.id,
        contentHash: fresh.contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: oldLocation,
        quote: fresh.quote,
        mindId: mind.id,
      });
      expect("check" in rechecked ? rechecked.check : null).toBe("found");
      if ("check" in rechecked) {
        expect(rechecked.location).toEqual({
          kind: "page",
          from: 1,
          to: 1,
          section: "2. Confidentiality",
        });
        expect(quoteStanding(oldCiteAttrs, rechecked)).toBe("found");
        expect(whereQuoteStands(oldCiteAttrs, rechecked)).toEqual({
          standing: "found",
          location: null,
        });
      }

      // Overlap and scan confirmation treat old (no section) and new (with section) as the same place.
      expect(overlapsCitation(oldCiteAttrs, { ...fresh, documentId: nda.id })).toBe(true);
      const scanChecked = withPageChecked(
        {
          id: "check-1",
          request: "req-1",
          action: "check-against-documents",
          state: "not-checked",
          reason: "unsure-word",
          detail: null,
          providerId: null,
          modelId: null,
          text: "Confidentiality runs for five years.",
          evidence: { ...oldCiteAttrs, check: "cant-check", checkReason: "unsure-word" },
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: null, widened: false },
          versions: [],
          excluded: [],
          checkedAt: clock.now().toISOString(),
        },
        {
          ...oldCiteAttrs,
          location: fresh.location,
          check: "cant-check",
          checkReason: "unsure-word",
        },
      );
      expect(scanChecked.evidence?.pageChecked).toBe(true);

      // 2. Older highlight stored without `section`: strip `section` from stored DB row, reopen,
      // and verify it stays a single highlight with unchanged updated_at and no duplicate.
      const created = await core.createAnnotation({
        documentId: nda.id,
        parts: [{ text: q, unit: 1 }],
        note: "Key term",
        colour: "yellow",
      });
      expect(created.location).toEqual({
        kind: "page",
        from: 1,
        to: 1,
        section: "2. Confidentiality",
      });
      core.close();

      const db = openDatabase(join(dir, DATABASE_FILE));
      try {
        db.run("UPDATE document_annotations SET location = ? WHERE id = ?", [
          JSON.stringify(oldLocation),
          created.id,
        ]);
      } finally {
        db.close();
      }

      core = startCore(dir, { now: clock.now });
      const listed = await core.listAnnotations(nda.id);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.id).toBe(created.id);
      expect(listed[0]?.updatedAt).toBe(created.updatedAt);
      expect(listed[0]?.location).toEqual(oldLocation);
    } finally {
      core.close();
    }
  });
});

describe("PDF heading precision guards and AI-input invariance (#1381)", () => {
  const pageUnit = (page: number, content: string): UnitText => ({
    page,
    kind: "page",
    text: content,
  });

  test("refuses syllabus items, figure lists, mid-page running CHAPTER headers, wrapped cross-references, inline clause lists, and untitled schedules; folds Kangxi radicals", () => {
    // 1. Supreme Court syllabus ("Held: 1. ... 2. ...") never bleeds into the opinion.
    const syllabusPages = [
      pageUnit(
        1,
        [
          "1 (Slip Opinion) OCTOBER TERM, 2022",
          "Syllabus",
          "Held:",
          "1. At least Missouri has standing to challenge the Secretary's program.",
          "2. The HEROES Act allows the Secretary to waive or modify provisions, not rewrite them.",
        ].join("\n"),
      ),
      pageUnit(
        2,
        [
          "Opinion of the Court",
          "The Higher Education Act of 1965 established federal student loans.",
        ].join("\n"),
      ),
    ];
    const sylIdx = indexPdfSections(syllabusPages);
    expect(pdfSectionAt(sylIdx, 1, syllabusPages[0]?.text.indexOf("HEROES Act") ?? 0)).toBeNull();
    expect(
      pdfSectionAt(sylIdx, 2, syllabusPages[1]?.text.indexOf("Higher Education") ?? 0),
    ).toBeNull();

    // 2. Risk-matrix figure list + mid-page running CHAPTER headers.
    const riskPages = [
      pageUnit(1, "Chapter 1\nIntroduction\nOverview prose of the register."),
      pageUnit(
        2,
        "CHAPTER 2\nThe 2023 register is based directly on the government's internal assessment.",
      ),
      pageUnit(
        3,
        [
          "CHAPTER 2 RISK ASSESSMENT",
          "1. International terrorist attack",
          "2. Northern Ireland related terrorism",
          "3. Incident of a vessel",
          "blocking a major port",
          "4. Radiation exposure from transported,",
          "stolen or lost goods",
        ].join("\n"),
      ),
      pageUnit(4, "CHAPTER 2 RISK ASSESSMENT\nChronic risks are distinct from acute risks."),
      pageUnit(5, "CHAPTER 2 RISK ASSESSMENT\nClimate change adaptation is a priority."),
      pageUnit(6, "Individuals and communities\nChapter 3"),
      pageUnit(
        7,
        [
          "First column prose about flooding.",
          "CHAPTER 3 INDIVIDUALS AND COMMUNITIES",
          "Second column prose about preparedness.",
        ].join("\n"),
      ),
      pageUnit(8, "CHAPTER 3 INDIVIDUALS AND COMMUNITIES\nVolunteering helps recovery."),
      pageUnit(9, "CHAPTER 3 INDIVIDUALS AND COMMUNITIES\nMental health support matters."),
      pageUnit(10, "CHAPTER 3 INDIVIDUALS AND COMMUNITIES\nCommunity resilience builds capacity."),
    ];
    const riskIdx = indexPdfSections(riskPages);
    expect(pdfSectionAt(riskIdx, 4, riskPages[3]?.text.indexOf("Chronic risks") ?? 0)).toBe(
      "CHAPTER 2",
    );
    expect(pdfSectionAt(riskIdx, 7, riskPages[6]?.text.indexOf("Second column") ?? 0)).toBe(
      "Chapter 3",
    );

    // 3. Kangxi radicals (U+2F00–U+2FDF) in Chinese report headings fold via NFKC.
    const kangxiPages = [
      pageUnit(
        1,
        [
          "⼀、2024年⼯作回顾",
          "去年经济运行总体平稳。",
          "⼆、2025年经济社会发展总体要求",
          "今年发展主要预期目标是增长百分之五左右。",
          "三、2025年政府⼯作任务",
          "（⼀）⼤⼒提振消费。实施提振消费专项行动。",
          "（⼆）发展新质⽣产⼒。加快建设现代化产业体系。",
          "（⼋）推进新型城镇化和区域协调发展。坚持以人为本提高城镇化质量。",
          "（⼗）加⼤保障和改善民⽣⼒度。完善社会保障和服务政策。",
        ].join("\n"),
      ),
    ];
    const kangxiIdx = indexPdfSections(kangxiPages);
    expect(pdfSectionAt(kangxiIdx, 1, kangxiPages[0]?.text.indexOf("坚持以人为本") ?? 0)).toBe(
      "三、（八）推进新型城镇化和区域协调发展",
    );
    expect(pdfSectionAt(kangxiIdx, 1, kangxiPages[0]?.text.indexOf("完善社会保障") ?? 0)).toBe(
      "三、（十）加大保障和改善民生力度",
    );

    // 4. Wrapped cross-reference ("…except as provided in Section\n4.2 (Exceptions), which governs…").
    const wrapText = [
      "4.1 General Rule. All confidential data shall remain protected except as provided in Section",
      "4.2 (Exceptions), which governs disclosures required by law.",
      "4.2 Remedies. Injunctive relief is available for any breach.",
      "4.3 Survival. Confidentiality duties survive termination.",
    ].join("\n");
    const wrapIdx = indexPdfSections([pageUnit(1, wrapText)]);
    expect(pdfSectionAt(wrapIdx, 1, wrapText.indexOf("disclosures required by law"))).toBe(
      "4.1 General Rule",
    );

    // 5. Numbered list inside a clause ("2.1 Scope. … the following:\n1. …;\n2. …;\n3. …;").
    const listText = [
      "2.1 Scope. The supplier shall perform the following:",
      "1. Deliver all hardware components on schedule;",
      "2. Provide installation manuals in English;",
      "3. Maintain warranty records for five years;",
      "All notices under this clause must be delivered in writing.",
      "2.2 Fees. Invoices are payable within thirty days.",
    ].join("\n");
    const listIdx = indexPdfSections([pageUnit(1, listText)]);
    expect(pdfSectionAt(listIdx, 1, listText.indexOf("All notices under this clause"))).toBe(
      "2.1 Scope",
    );

    // 6. Schedule numbering from 1 again with untitled items never becomes "2.".
    const schedPages = [
      pageUnit(1, "1. Scope\nMain scope prose.\n2. Pricing\nMain pricing prose."),
      pageUnit(
        2,
        [
          "Schedule A: Delivery Terms",
          "1. The supplier shall ship all units by air freight on Monday mornings.",
          "2. The buyer shall inspect and confirm receipt within forty-eight hours.",
        ].join("\n"),
      ),
      pageUnit(3, "Schedule B: Support Terms\nSupport operates during business hours."),
    ];
    const schedIdx = indexPdfSections(schedPages);
    expect(pdfSectionAt(schedIdx, 2, schedPages[1]?.text.indexOf("confirm receipt") ?? 0)).toBe(
      "Schedule A: Delivery Terms",
    );
  });

  test("sameStoredPageLocation matches same-version page gaining section and rejects different version or page", () => {
    const stored = JSON.stringify({ kind: "page", from: 1, to: 1 });
    const withSection: CitationLocation = {
      kind: "page",
      from: 1,
      to: 1,
      section: "2. Confidentiality",
    };
    const otherPage: CitationLocation = {
      kind: "page",
      from: 2,
      to: 2,
      section: "2. Confidentiality",
    };
    expect(sameStoredPageLocation(stored, withSection, true)).toBe(true);
    expect(sameStoredPageLocation(stored, withSection, false)).toBe(false);
    expect(sameStoredPageLocation(stored, otherPage, true)).toBe(false);
    expect(sameStoredPageLocation(JSON.stringify(withSection), withSection, false)).toBe(true);
    expect(sameStoredPageLocation(null, withSection, true)).toBe(false);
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
    const repaired = repairOrphanedNoteRefs(baseXml, nextXml, () => nextId++);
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

  test("englishLocation, connected AI tools (callFormat), and highlightText stay identical to main", async () => {
    expect(englishLocation({ kind: "section", heading: "Section 12" })).toBe("§ Section 12");
    expect(englishLocation({ kind: "page", from: 1, to: 1, section: "2. Confidentiality" })).toBe(
      "p. 1",
    );

    const searchOutputs: string[] = [];
    const model = scriptedModel((call) => {
      const searched = call.results.find((result) => result.tool === "search_documents");
      if (!searched) {
        return {
          calls: [{ tool: "search_documents", input: { query: "Five-year duty" } }],
        };
      }
      searchOutputs.push(searched.text);
      return { text: "Confidentiality lasts five years." };
    });
    const { core } = await startAgentsCore(model);
    try {
      const sources = await createTempDataFolder();
      const q =
        "Recipient shall hold all Confidential Information in strict confidence for five years.";
      const pdfBytes = buildPdf([
        {
          lines: [
            "1. Definitions",
            "Affiliate means any entity controlled by a party.",
            "2. Confidentiality",
            q,
            "3. Term",
            "This agreement remains in effect for three years.",
          ],
        },
      ]);
      const folder = await core.createLibraryGroup({ name: "Deals", description: "" });
      const pdfPath = await writeSourceFile(sources, "Mutual NDA.pdf", Buffer.from(pdfBytes));
      const [nda] = (await addAndProcess(core, [pdfPath])) as [Document];
      await core.assignDocumentGroup(nda.id, folder.id);

      // 1. Connected AI's search, cite and read_mind omit PDF `section` (callFormat withoutPageSection).
      await core.setAgentsEnabled(true);
      const connected = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(connected.launch);
      try {
        const searched = (
          await agent.callTool({
            name: "search",
            arguments: { query: "Confidential Information", folderIds: [folder.id] },
          })
        ).structuredContent as {
          passages: { passageId: string; location: string | null }[];
        };
        const passageId = searched.passages[0]?.passageId ?? "";
        expect(passageId).not.toBe("");
        expect(searched.passages[0]?.location).toBe("p. 1");

        const cited = (
          await agent.callTool({
            name: "cite",
            arguments: { citations: [{ passageId, quote: q }] },
          })
        ).structuredContent as { citations: { cite: string; location: string | null }[] };
        expect(cited.citations[0]?.location).toBe("p. 1");

        const created = (
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Deal memo",
              markdown: `Duty ${cited.citations[0]?.cite}.`,
              folderId: folder.id,
            },
          })
        ).structuredContent as { mindId: string };
        const read = (
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: created.mindId },
          })
        ).structuredContent as { markdown: string };
        expect(read.markdown).toContain("Mutual NDA, p. 1");
        expect(read.markdown).not.toContain("Confidentiality");
      } finally {
        await agent.close();
      }
    } finally {
      core.close();
    }

    // 2. highlightText sent to the in-app AI omits PDF `section` (setupAnswers.ts).
    const { core: callCore } = await transcribingCore(await createTempDataFolder(), { model });
    try {
      await callCore.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const sources = await createTempDataFolder();
      const q =
        "Recipient shall hold all Confidential Information in strict confidence for five years.";
      const pdfBytes = buildPdf([
        {
          lines: [
            "1. Definitions",
            "Affiliate means any entity controlled by a party.",
            "2. Confidentiality",
            q,
            "3. Term",
            "This agreement remains in effect for three years.",
          ],
        },
      ]);
      const pdfPath = await writeSourceFile(sources, "Mutual NDA.pdf", Buffer.from(pdfBytes));
      const [nda] = (await addAndProcess(callCore, [pdfPath])) as [Document];
      const hl = await callCore.createAnnotation({
        documentId: nda.id,
        parts: [{ text: q, unit: 1 }],
        note: "Five-year duty",
        colour: "yellow",
      });
      expect(hl.location).toEqual({
        kind: "page",
        from: 1,
        to: 1,
        section: "2. Confidentiality",
      });
      const meeting = await callCore.createMeeting();
      await callCore.startMeeting({ meetingId: meeting.id });
      const asked = await callCore.askMeetingQuestion({
        meetingId: meeting.id,
        text: "What is the five-year duty?",
      });
      expect(asked.asked).toBe(true);
      if (asked.asked) await answerEnded(callCore, asked.answerId);
      const sent = searchOutputs.join("\n");
      expect(sent).toContain("Mutual NDA, p. 1:");
      expect(sent).not.toContain("§ 2. Confidentiality");
    } finally {
      callCore.close();
    }
  });
});

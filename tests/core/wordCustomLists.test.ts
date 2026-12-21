/**
 * Word list labels no built-in scheme writes (#1037): "1、", "（1）", "(a)", "第一条",
 * "1.1", "第一条（二）", split lists under a parent counter, and legal numbering.
 * Verified across editor markers, mindText, print/HTML export, AI context, sentence checks,
 * namedNote rewrites, byte-equal unchanged export, and round-trip .docx export.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import {
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_SETTINGS_FIELD,
} from "../../src/core";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { elementMarkdown } from "../../src/core/answers/contextText";
import { exportLabels } from "../../src/core/exports/labels";
import { renderPrintHtml } from "../../src/core/exports/printHtml";
import { readBlocks } from "../../src/core/mindText";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { drawnMarkers } from "../../src/renderer/src/editor/numbering";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { editMind, readMind, writeMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";
import { paragraph, run, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

interface LevelSpec {
  ilvl: number;
  format: string;
  text: string;
  start?: number;
  legal?: boolean;
}

function numberingXml(
  defs: readonly { id: number; multiLevelType?: string; levels: readonly LevelSpec[] }[],
): string {
  const abstracts = defs
    .map(
      ({ id, multiLevelType, levels }) =>
        `<w:abstractNum w:abstractNumId="${id}">${multiLevelType ? `<w:multiLevelType w:val="${multiLevelType}"/>` : ""}${levels
          .map(
            (lvl) =>
              `<w:lvl w:ilvl="${lvl.ilvl}"><w:start w:val="${lvl.start ?? 1}"/><w:numFmt w:val="${lvl.format}"/>${lvl.legal ? "<w:isLgl/>" : ""}<w:lvlText w:val="${lvl.text}"/><w:lvlJc w:val="left"/></w:lvl>`,
          )
          .join("")}</w:abstractNum>`,
    )
    .join("");
  const nums = defs
    .map(({ id }) => `<w:num w:numId="${id + 1}"><w:abstractNumId w:val="${id}"/></w:num>`)
    .join("");
  return `${abstracts}${nums}`;
}

const listPara = (numId: number, ilvl: number, text: string) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>${run(text)}</w:p>`;

describe("Word custom list labels (#1037)", () => {
  // protects=Word lists with "1、", "（1）", "(a)", "第一条", "1.1", "第一条（二）", split-list parent counters, and legal numbering show exact labels in the editor, print/HTML, and AI context, and export byte-equal when unchanged; fails_when=any label falls back to "1." or loses its parent counter.
  test("imports and draws custom EN and ZH Word list labels, including multi-level and split lists", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const num = numberingXml([
      { id: 0, levels: [{ ilvl: 0, format: "decimal", text: "%1、" }] },
      { id: 1, levels: [{ ilvl: 0, format: "decimal", text: "（%1）" }] },
      { id: 2, levels: [{ ilvl: 0, format: "lowerLetter", text: "(%1)" }] },
      {
        id: 3,
        levels: [
          { ilvl: 0, format: "chineseCountingThousand", text: "第%1条" },
          { ilvl: 1, format: "chineseCountingThousand", text: "第%1条（%2）" },
        ],
      },
      {
        id: 4,
        levels: [
          { ilvl: 0, format: "decimal", text: "%1" },
          { ilvl: 1, format: "decimal", text: "%1.%2" },
        ],
      },
      {
        id: 5,
        levels: [
          { ilvl: 0, format: "upperRoman", text: "Article %1" },
          { ilvl: 1, format: "decimal", text: "%1.%2", legal: true },
        ],
      },
    ]);

    const body = [
      listPara(1, 0, "项目一"),
      listPara(1, 0, "项目二"),
      paragraph("过渡段落。"),
      listPara(2, 0, "括号第一项"),
      listPara(2, 0, "括号第二项"),
      paragraph("Between lists."),
      listPara(3, 0, "Alpha clause"),
      listPara(3, 0, "Beta clause"),
      paragraph("合同正文："),
      listPara(4, 0, "总则"),
      listPara(4, 1, "适用范围"),
      listPara(4, 1, "解释规则"),
      listPara(4, 0, "价款与支付"),
      paragraph("本条说明。"),
      listPara(4, 1, "首期付款"),
      paragraph("Outline without trailing dot:"),
      listPara(5, 0, "Definitions"),
      listPara(5, 1, "Affiliate"),
      listPara(5, 1, "Control"),
      paragraph("Legal numbering:"),
      listPara(6, 0, "Scope"),
      listPara(6, 0, "Fees"),
      listPara(6, 1, "Invoice due"),
    ].join("");

    const bytes = wordFile({ body, numbering: num });
    const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
      name: "合同条款.docx",
      origin: "own",
    });

    const expected = [
      "1、",
      "2、",
      "（1）",
      "（2）",
      "(a)",
      "(b)",
      "第一条",
      "第一条（一）",
      "第一条（二）",
      "第二条",
      "第二条（一）",
      "1",
      "1.1",
      "1.2",
      "Article I",
      "Article II",
      "2.1",
    ];

    expect(drawnMarkers(readMind(client)).map((each) => each.marker)).toEqual(expected);

    const blocks = readBlocks(client.blocks, {
      includeQuestions: false,
      trimBeforeCitation: false,
      footnote: () => ({ source: "", unverified: false }),
    });
    const blockMarkers: string[] = [];
    const walk = (list: typeof blocks) => {
      for (const b of list) {
        if (b.kind === "list") {
          for (const [at, item] of b.items.entries()) {
            const m = b.numbering?.markers[at];
            if (m) blockMarkers.push(m);
            walk(item);
          }
        }
      }
    };
    walk(blocks);
    expect(blockMarkers).toEqual(expected);

    const html = renderPrintHtml(blocks, exportLabels("en")).body;
    for (const marker of [
      "1、",
      "（1）",
      "(a)",
      "第一条",
      "第一条（二）",
      "第二条（一）",
      "1.1",
      "Article II",
      "2.1",
    ]) {
      expect(html).toContain(`data-marker="${marker}"`);
    }

    const contextMd = client.blocks
      .toArray()
      .flatMap((each) => (each instanceof Y.XmlElement ? [elementMarkdown(each)] : []))
      .filter(Boolean)
      .join("\n\n");
    expect(contextMd).toContain("1、 项目一");
    expect(contextMd).toContain("（1） 括号第一项");
    expect(contextMd).toContain("(a) Alpha clause");
    expect(contextMd).toContain("第一条 总则");
    expect(contextMd).toContain("第一条（二） 解释规则");
    expect(contextMd).toContain("第二条（一） 首期付款");
    expect(contextMd).toContain("1.1 Affiliate");
    expect(contextMd).toContain("2.1 Invoice due");

    // Unchanged Word file exports every part byte-equal.
    const unchanged = await core.exportMind(mindId, { format: "docx" });
    expect(unzip(unchanged.data)).toEqual(unzip(bytes));
  });

  // protects=exporting an edited Word Note or a new/duplicated .docx writes custom Word numbering definitions back so re-importing preserves every label; fails_when=export drops custom levels and reverts to "1." on re-import.
  test("exports custom list labels back to .docx (both patched edit and fresh renderDocx) and round-trips", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const num = numberingXml([
      {
        id: 0,
        levels: [
          { ilvl: 0, format: "chineseCountingThousand", text: "第%1条" },
          { ilvl: 1, format: "chineseCountingThousand", text: "第%1条（%2）" },
        ],
      },
      {
        id: 1,
        levels: [
          { ilvl: 0, format: "decimal", text: "%1、" },
          { ilvl: 1, format: "decimal", text: "%1.%2" },
        ],
      },
    ]);
    const bytes = wordFile({
      body: [
        listPara(1, 0, "总则"),
        listPara(1, 1, "适用范围"),
        listPara(1, 1, "合同生效"),
        paragraph("明细："),
        listPara(2, 0, "服务费"),
        listPara(2, 1, "首付款"),
      ].join(""),
      numbering: num,
    });

    const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
      name: "服务协议.docx",
      origin: "own",
    });
    // Edit one item and add a new item inside the first custom list.
    editMind(client, (blocks) => {
      const next = structuredClone(blocks);
      const firstList = next.find((b) => b.type === "orderedList");
      firstList?.content?.push({
        type: "listItem",
        content: [{ type: "paragraph", content: [{ type: "text", text: "保密义务" }] }],
      });
      return next;
    });
    await client.settled();

    const patched = await core.exportMind(mindId, { format: "docx" });
    const reimported = await importWordBytes(core, dataDir, Buffer.from(patched.data), {
      name: "服务协议-导出.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(reimported.client)).map((each) => each.marker)).toEqual([
      "第一条",
      "第一条（一）",
      "第一条（二）",
      "第二条",
      "1、",
      "1.1",
    ]);

    // Also test fresh renderDocx (non-Word Note carrying customNumbering blocks copied over).
    const fresh = await core.createMind({ title: "Fresh copy" });
    const freshClient = await connectToMind(core, fresh.id);
    writeMind(freshClient, readMind(client).toJSON().content ?? []);
    await freshClient.settled();
    const freshExport = await core.exportMind(fresh.id, { format: "docx" });
    const freshZip = unzip(freshExport.data);
    const freshNumbering = part(freshZip, "word/numbering.xml");
    expect(freshNumbering).toContain('w:lvlText w:val="第%1条"');
    expect(freshNumbering).toContain('w:lvlText w:val="第%1条（%2）"');
    expect(freshNumbering).toContain('w:lvlText w:val="%1、"');
    expect(freshNumbering).toContain('w:lvlText w:val="%1.%2"');
    const freshReimported = await importWordBytes(core, dataDir, Buffer.from(freshExport.data), {
      name: "fresh-roundtrip.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(freshReimported.client)).map((each) => each.marker)).toEqual([
      "第一条",
      "第一条（一）",
      "第一条（二）",
      "第二条",
      "1、",
      "1.1",
    ]);
  });

  // protects=checks and the AI's namedNote see only the item's sentence (never merging the custom label into the checked sentence or dropping the label after a rewrite); fails_when=a list label appears inside the checked sentence text or disappears after proposeNamed rewrites the item.
  test("checks and AI namedNote keep custom list labels separate from sentences and preserve them on rewrite", async () => {
    const SENTENCE_ZH = "甲方应在收到发票后三十日内支付全部服务费。";
    const SENTENCE_EN = "The Buyer shall pay each invoice within 30 days of receipt.";
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const model = checkingModel({
      [SENTENCE_ZH]: { verdict: "supported", quote: SENTENCE_ZH },
      [SENTENCE_EN]: { verdict: "supported", quote: SENTENCE_EN },
    });
    const core = startCore(dataDir, { createChatModel: scriptedModels(model).createChatModel });
    onTestFinished(() => core.close());
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    await addAndProcess(core, [
      await writeSourceFile(sources, "Evidence.md", `${SENTENCE_ZH}\n\n${SENTENCE_EN}\n`),
    ]);

    const num = numberingXml([
      { id: 0, levels: [{ ilvl: 0, format: "chineseCountingThousand", text: "第%1条" }] },
      { id: 1, levels: [{ ilvl: 0, format: "decimal", text: "%1、" }] },
    ]);
    const bytes = wordFile({
      body: [
        listPara(1, 0, SENTENCE_ZH),
        paragraph("English clause:"),
        listPara(2, 0, SENTENCE_EN),
      ].join(""),
      numbering: num,
    });
    const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
      name: "条款核查.docx",
      origin: "own",
    });

    const checkResult = await core.checkMind({
      requestId: "custom-list-check",
      mindId,
      mode: "all",
    });
    expect(checkResult).toMatchObject({ kind: "checked" });
    await client.settled();

    const spans = claimSpans(readMind(client), null);
    const sentences = spans.map((s) => s.sentence.text.trim());
    expect(sentences).toContain(SENTENCE_ZH);
    expect(sentences).toContain(SENTENCE_EN);
    expect(sentences.some((s) => s.includes("第一条") || s.includes("1、"))).toBe(false);

    // AI namedNote reads numbered list items with the canonical "1. " block marker (never baking
    // "第一条" into the paragraph text), and rewriting keeps the list's customNumbering intact.
    const named = namedNote(client.blocks, {
      citation: () => null,
      waiting: "[waiting]",
      busy: "[busy]",
    });
    const zhPara = named.paragraphs.find((p) => p.text.includes("三十日"));
    if (!zhPara) throw new Error("Chinese clause paragraph not found.");
    expect(zhPara.text).toBe(`1. ${SENTENCE_ZH}`);
    expect(zhPara.text).not.toContain("第一条");

    const proposed = proposeNamed(
      client.blocks,
      named,
      [
        {
          kind: "rewrite",
          at: Number(zhPara.name.slice(1)) - 1,
          text: "1. 甲方应在收到发票后十五日内支付全部服务费。",
        },
      ],
      {
        request: "req-1",
        made: {
          source: "outside-agent",
          agent: "test",
          pairingId: "pair-1",
          createdAt: "2026-12-21T00:00:00Z",
          requested: "edit",
        },
        cited: () => null,
        notFound: "not found",
        newId: () => crypto.randomUUID(),
        checkpoint: () => undefined,
      },
    );
    expect(proposed.waiting).toBe(1);
    await client.settled();

    expect(readMind(client).textContent).toContain("十五日内支付全部服务费");
    expect(readMind(client).textContent).not.toContain("第一条");
    expect(drawnMarkers(readMind(client)).map((each) => each.marker)).toEqual(["第一条", "1、"]);
    expect(client.doc.getMap(MIND_SETTINGS_FIELD).get(CONTENT_SCHEMA_VERSION_KEY)).toBe(
      CONTENT_SCHEMA_VERSION,
    );
  });

  // protects=w:isLgl is placed in ECMA-376 CT_Lvl order (after w:numFmt and before w:lvlText) so Word accepts exported legal lists ("Article I." / "1.1"); fails_when=w:isLgl appears after w:lvlText or is missing on export.
  test("exports w:isLgl right after w:numFmt and before w:lvlText for legal lists (#1037)", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const bytes = wordFile({
      body: [
        listPara(1, 0, "Scope of Work"),
        listPara(1, 1, "Initial Deliverables"),
        listPara(1, 1, "Change Requests"),
        listPara(1, 0, "Payment Terms"),
        listPara(1, 1, "Invoice Schedule"),
      ].join(""),
      numbering: numberingXml([
        {
          id: 0,
          levels: [
            { ilvl: 0, format: "upperRoman", text: "Article %1." },
            { ilvl: 1, format: "decimal", text: "%1.%2", legal: true },
          ],
        },
      ]),
    });

    const { client } = await importWordBytes(core, dataDir, bytes, {
      name: "legal-list.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(client)).map((each) => each.marker)).toEqual([
      "Article I.",
      "1.1",
      "1.2",
      "Article II.",
      "2.1",
    ]);

    const fresh = await core.createMind({ title: "Legal Export" });
    const freshClient = await connectToMind(core, fresh.id);
    writeMind(freshClient, readMind(client).toJSON().content ?? []);
    await freshClient.settled();

    const exported = await core.exportMind(fresh.id, { format: "docx" });
    const numXml = part(unzip(exported.data), "word/numbering.xml");
    const lvl1 =
      [...numXml.matchAll(/<w:lvl w:ilvl="1">[\s\S]*?<\/w:lvl>/g)]
        .map((match) => match[0])
        .find((each) => each.includes('w:val="%1.%2"')) ?? "";
    expect(lvl1).toContain('<w:numFmt w:val="decimal"/><w:isLgl/><w:lvlText w:val="%1.%2"/>');
    expect(lvl1.indexOf("<w:numFmt")).toBeLessThan(lvl1.indexOf("<w:isLgl/>"));
    expect(lvl1.indexOf("<w:isLgl/>")).toBeLessThan(lvl1.indexOf("<w:lvlText"));

    const roundTrip = await importWordBytes(core, dataDir, Buffer.from(exported.data), {
      name: "legal-roundtrip.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(roundTrip.client)).map((each) => each.marker)).toEqual([
      "Article I.",
      "1.1",
      "1.2",
      "Article II.",
      "2.1",
    ]);
  });

  // protects=sub-items nested under a single-level Word list ("%1、") draw the default scheme's "a.", "b." (and "i.") on screen, in AI context, in the patched export (with full w:lvl inside w:lvlOverride, leaving the file's w:abstractNum untouched), and in a fresh export; fails_when=sub-items repeat "1、" or lose their labels on export.
  test("sub-items under a single-level Word list draw default scheme labels everywhere and export valid lvlOverride (#1037)", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const origAbstract =
      '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/>' +
      '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1、"/><w:lvlJc w:val="left"/></w:lvl>' +
      "</w:abstractNum>";
    const bytes = wordFile({
      body: [listPara(1, 0, "甲"), listPara(1, 0, "乙")].join(""),
      numbering: `${origAbstract}<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`,
    });

    const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
      name: "single-level.docx",
      origin: "own",
    });

    // Nest two sub-items under "甲" (and a third level under the first sub-item to verify "i.").
    editMind(client, (blocks) => {
      const next = structuredClone(blocks);
      const list = next.find((b) => b.type === "orderedList");
      const firstItem = list?.content?.[0];
      firstItem?.content?.push({
        type: "orderedList",
        content: [
          {
            type: "listItem",
            content: [{ type: "paragraph", content: [{ type: "text", text: "子项一" }] }],
          },
          {
            type: "listItem",
            content: [{ type: "paragraph", content: [{ type: "text", text: "子项二" }] }],
          },
        ],
      });
      return next;
    });
    await client.settled();

    const expected = ["1、", "a.", "b.", "2、"];
    // 1. On screen
    expect(drawnMarkers(readMind(client)).map((each) => each.marker)).toEqual(expected);

    // 2. In the AI's copy
    const md = client.blocks
      .toArray()
      .flatMap((each) => (each instanceof Y.XmlElement ? [elementMarkdown(each)] : []))
      .filter(Boolean)
      .join("\n\n");
    expect(md).toContain("1、 甲");
    expect(md).toContain("a. 子项一");
    expect(md).toContain("b. 子项二");
    expect(md).toContain("2、 乙");

    // 3. In the patched export read back (leaving the file's w:abstractNum untouched)
    const patched = await core.exportMind(mindId, { format: "docx" });
    const patchedNum = part(unzip(patched.data), "word/numbering.xml");
    expect(patchedNum).toContain(origAbstract);
    expect(patchedNum).toMatch(
      /<w:lvlOverride w:ilvl="1"><w:startOverride w:val="1"\/><w:lvl w:ilvl="1">[\s\S]*?<w:numFmt w:val="lowerLetter"\/><w:lvlText w:val="%2\."\/[\s\S]*?<\/w:lvl><\/w:lvlOverride>/,
    );
    const patchedBack = await importWordBytes(core, dataDir, Buffer.from(patched.data), {
      name: "single-level-patched.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(patchedBack.client)).map((each) => each.marker)).toEqual(expected);

    // 4. In a fresh export read back
    const fresh = await core.createMind({ title: "Single level fresh" });
    const freshClient = await connectToMind(core, fresh.id);
    writeMind(freshClient, readMind(client).toJSON().content ?? []);
    await freshClient.settled();
    const freshExport = await core.exportMind(fresh.id, { format: "docx" });
    const freshBack = await importWordBytes(core, dataDir, Buffer.from(freshExport.data), {
      name: "single-level-fresh.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(freshBack.client)).map((each) => each.marker)).toEqual(expected);

    // Also test indenting existing imported items under "甲" (imported items moved to an undefined level).
    const bytesFour = wordFile({
      body: [
        listPara(1, 0, "甲"),
        listPara(1, 0, "子项一"),
        listPara(1, 0, "子项二"),
        listPara(1, 0, "乙"),
      ].join(""),
      numbering: `${origAbstract}<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`,
    });
    const indented = await importWordBytes(core, dataDir, bytesFour, {
      name: "single-level-indented.docx",
      origin: "own",
    });
    editMind(indented.client, (blocks) => {
      const next = structuredClone(blocks);
      const list = next.find((b) => b.type === "orderedList");
      const [first, second, third, fourth] = list?.content ?? [];
      if (list && first && second && third && fourth) {
        first.content?.push({ type: "orderedList", content: [second, third] });
        list.content = [first, fourth];
      }
      return next;
    });
    await indented.client.settled();
    const indentedExport = await core.exportMind(indented.mindId, { format: "docx" });
    const indentedNum = part(unzip(indentedExport.data), "word/numbering.xml");
    expect(indentedNum).toContain(origAbstract);
    expect(indentedNum).toContain(
      '<w:lvlOverride w:ilvl="1"><w:startOverride w:val="1"/><w:lvl w:ilvl="1">',
    );
    const indentedBack = await importWordBytes(core, dataDir, Buffer.from(indentedExport.data), {
      name: "single-level-indented-back.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(indentedBack.client)).map((each) => each.marker)).toEqual(
      expected,
    );
  });

  // protects=choosing a numbering style on an imported list (custom -> default/outline, outline -> clauses) writes the chosen style to the exported .docx; undoing restores byte-equality, and an older import with neither numbering nor customNumbering stays byte-equal (#1037); fails_when=the export keeps the file's original numbering or rewrites an older import.
  test("picking a numbering style on an imported list exports in that style, undoing and older imports stay byte-equal (#1037)", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const customBytes = wordFile({
      body: [listPara(1, 0, "总则"), listPara(1, 1, "适用范围"), listPara(1, 0, "附则")].join(""),
      numbering: numberingXml([
        {
          id: 0,
          levels: [
            { ilvl: 0, format: "chineseCountingThousand", text: "第%1条" },
            { ilvl: 1, format: "chineseCountingThousand", text: "第%1条（%2）" },
          ],
        },
      ]),
    });

    // 1. Picked "default" on a custom list -> exports as "1.", "a.", "2."
    const customDefault = await importWordBytes(core, dataDir, customBytes, {
      name: "custom-to-default.docx",
      origin: "own",
    });
    editMind(customDefault.client, (blocks) => {
      const next = structuredClone(blocks);
      const list = next.find((b) => b.type === "orderedList");
      if (list) list.attrs = { ...list.attrs, numbering: "default", customNumbering: null };
      return next;
    });
    await customDefault.client.settled();
    const defaultExport = await core.exportMind(customDefault.mindId, { format: "docx" });
    const defaultBack = await importWordBytes(core, dataDir, Buffer.from(defaultExport.data), {
      name: "custom-to-default-back.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(defaultBack.client)).map((each) => each.marker)).toEqual([
      "1.",
      "a.",
      "2.",
    ]);

    // 2. Picked "outline" on a custom list -> exports as "1.", "1.1.", "2."
    const customOutline = await importWordBytes(core, dataDir, customBytes, {
      name: "custom-to-outline.docx",
      origin: "own",
    });
    const originalBlocks = readMind(customOutline.client).toJSON().content ?? [];
    editMind(customOutline.client, (blocks) => {
      const next = structuredClone(blocks);
      const list = next.find((b) => b.type === "orderedList");
      if (list) list.attrs = { ...list.attrs, numbering: "outline", customNumbering: null };
      return next;
    });
    await customOutline.client.settled();
    const outlineExport = await core.exportMind(customOutline.mindId, { format: "docx" });
    const outlineBack = await importWordBytes(core, dataDir, Buffer.from(outlineExport.data), {
      name: "custom-to-outline-back.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(outlineBack.client)).map((each) => each.marker)).toEqual([
      "1.",
      "1.1.",
      "2.",
    ]);

    // 3. Picked then undone -> byte-equal again
    editMind(customOutline.client, () => structuredClone(originalBlocks));
    await customOutline.client.settled();
    const undoneExport = await core.exportMind(customOutline.mindId, { format: "docx" });
    expect(unzip(undoneExport.data)).toEqual(unzip(customBytes));

    // 4. Older import (neither numbering nor customNumbering) -> byte-equal
    const olderImport = await importWordBytes(core, dataDir, customBytes, {
      name: "custom-older.docx",
      origin: "own",
    });
    editMind(olderImport.client, (blocks) => {
      const next = structuredClone(blocks);
      const list = next.find((b) => b.type === "orderedList");
      if (list?.attrs) {
        delete list.attrs.numbering;
        delete list.attrs.customNumbering;
      }
      return next;
    });
    await olderImport.client.settled();
    const olderExport = await core.exportMind(olderImport.mindId, { format: "docx" });
    expect(unzip(olderExport.data)).toEqual(unzip(customBytes));

    // 5. Picked "clauses" on an imported "outline" list -> exports as "(a)", "(i)", "(b)"
    const outlineBytes = wordFile({
      body: [listPara(1, 0, "Scope"), listPara(1, 1, "Detail"), listPara(1, 0, "Fees")].join(""),
      numbering: numberingXml([
        {
          id: 0,
          levels: [
            { ilvl: 0, format: "decimal", text: "%1." },
            { ilvl: 1, format: "decimal", text: "%1.%2." },
          ],
        },
      ]),
    });
    const outlineToClauses = await importWordBytes(core, dataDir, outlineBytes, {
      name: "outline-to-clauses.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(outlineToClauses.client)).map((each) => each.marker)).toEqual([
      "1.",
      "1.1.",
      "2.",
    ]);
    editMind(outlineToClauses.client, (blocks) => {
      const next = structuredClone(blocks);
      const list = next.find((b) => b.type === "orderedList");
      if (list) list.attrs = { ...list.attrs, numbering: "clauses", customNumbering: null };
      return next;
    });
    await outlineToClauses.client.settled();
    const clausesExport = await core.exportMind(outlineToClauses.mindId, { format: "docx" });
    const clausesBack = await importWordBytes(core, dataDir, Buffer.from(clausesExport.data), {
      name: "outline-to-clauses-back.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(clausesBack.client)).map((each) => each.marker)).toEqual([
      "(a)",
      "(i)",
      "(b)",
    ]);
  });

  // protects=the three sample exported .docx files (EN, ZH, and legal list) remain valid, open cleanly in Word, and round-trip with every label and bookmark intact (#1037); fails_when=any fixture loses its custom list labels, w:isLgl order, or nested TOC bookmarks.
  test("exported EN, ZH and legal sample .docx fixtures carry custom list labels and nested TOC bookmarks", async () => {
    const fixturesDir = join(process.cwd(), "tests/fixtures/word-look");
    const enPath = join(fixturesDir, "custom-lists-en-exported.docx");
    const zhPath = join(fixturesDir, "custom-lists-zh-exported.docx");
    const legalPath = join(fixturesDir, "custom-lists-legal-exported.docx");
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    if (process.env.WRITE_WORD_SAMPLES === "1") {
      await mkdir(fixturesDir, { recursive: true });
      const enNum = numberingXml([
        {
          id: 0,
          levels: [
            { ilvl: 0, format: "decimal", text: "%1" },
            { ilvl: 1, format: "decimal", text: "%1.%2" },
          ],
        },
        { id: 1, levels: [{ ilvl: 0, format: "lowerLetter", text: "(%1)" }] },
      ]);
      const enTable =
        '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>' +
        `<w:tr><w:tc>${paragraph("Schedule A — Fee Cap", { style: "Heading2" })}${paragraph("Fees are capped at GBP 120,000 per year.")}</w:tc></w:tr></w:tbl>`;
      const en = await importWordBytes(
        core,
        dataDir,
        wordFile({
          body: [
            paragraph("Master Services Agreement", { style: "Heading1" }),
            listPara(1, 0, "Definitions"),
            listPara(1, 1, "Affiliate means any entity controlling a party."),
            listPara(1, 1, "Deliverable means any report supplied under a statement of work."),
            paragraph("Conditions:"),
            listPara(2, 0, "Invoices are due within 30 days of receipt."),
            listPara(2, 0, "Disputed amounts must be notified in writing."),
            enTable,
            paragraph("Term and Termination", { style: "Heading1" }),
            paragraph("Either party may terminate on 60 days written notice."),
          ].join(""),
          numbering: enNum,
        }),
        { name: "Master Services Agreement.docx", origin: "own" },
      );
      editMind(en.client, (blocks) => [
        { type: "tableOfContents" },
        ...(blocks.slice(0, -2) as JSONContent[]),
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "heading",
                  attrs: { level: 2 },
                  content: [{ type: "text", text: "Service Credits" }],
                },
              ],
            },
          ],
        },
        ...(blocks.slice(-2) as JSONContent[]),
      ]);
      await en.client.settled();
      await writeFile(enPath, (await core.exportMind(en.mindId, { format: "docx" })).data);

      const zhNum = numberingXml([
        {
          id: 0,
          levels: [
            { ilvl: 0, format: "chineseCountingThousand", text: "第%1条" },
            { ilvl: 1, format: "chineseCountingThousand", text: "（%2）" },
          ],
        },
        {
          id: 1,
          levels: [
            { ilvl: 0, format: "chineseCountingThousand", text: "第%1条" },
            { ilvl: 1, format: "chineseCountingThousand", text: "第%1条（%2）" },
          ],
        },
        { id: 2, levels: [{ ilvl: 0, format: "decimal", text: "%1、" }] },
      ]);
      const zhTable =
        '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>' +
        `<w:tr><w:tc>${paragraph("附表一 付款节点", { style: "Heading2" })}${paragraph("首期款于合同签署后十个工作日内支付。")}</w:tc></w:tr></w:tbl>`;
      const zh = await importWordBytes(
        core,
        dataDir,
        wordFile({
          body: [
            paragraph("技术服务合作协议", { style: "Heading1" }),
            listPara(1, 0, "服务范围与交付标准"),
            listPara(1, 1, "乙方应按季度提交系统巡检报告及优化建议。"),
            listPara(1, 1, "所有交付成果须经甲方书面确认后生效。"),
            listPara(1, 0, "费用与结算方式"),
            listPara(1, 1, "年度服务费总额为人民币陆拾万元整（含税）。"),
            paragraph("补充细则："),
            listPara(2, 0, "保密与知识产权"),
            listPara(2, 1, "双方对履约期间知悉的商业秘密负有保密义务。"),
            listPara(2, 1, "保密期限自本协议终止之日起延续三年。"),
            paragraph("附件清单："),
            listPara(3, 0, "项目里程碑与验收标准表"),
            listPara(3, 0, "服务级别协议（SLA）"),
            zhTable,
            paragraph("争议解决", { style: "Heading1" }),
            paragraph("本协议适用中华人民共和国法律。"),
          ].join(""),
          numbering: zhNum,
        }),
        { name: "技术服务合作协议.docx", origin: "own" },
      );
      editMind(zh.client, (blocks) => [
        { type: "tableOfContents" },
        ...(blocks.slice(0, -2) as JSONContent[]),
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "heading",
                  attrs: { level: 2 },
                  content: [{ type: "text", text: "违约责任" }],
                },
              ],
            },
          ],
        },
        ...(blocks.slice(-2) as JSONContent[]),
      ]);
      await zh.client.settled();
      await writeFile(zhPath, (await core.exportMind(zh.mindId, { format: "docx" })).data);

      const legalNum = numberingXml([
        {
          id: 0,
          levels: [
            { ilvl: 0, format: "upperRoman", text: "Article %1." },
            { ilvl: 1, format: "decimal", text: "%1.%2", legal: true },
          ],
        },
      ]);
      const legal = await importWordBytes(
        core,
        dataDir,
        wordFile({
          body: [
            paragraph("Commercial Lease Agreement", { style: "Heading1" }),
            listPara(1, 0, "Premises and Term"),
            listPara(1, 1, "The Landlord demises the Premises for a term of five years."),
            listPara(1, 1, "Possession shall be delivered on the Commencement Date."),
            listPara(1, 0, "Rent and Deposit"),
            listPara(1, 1, "Base Rent is payable on the first day of each calendar month."),
          ].join(""),
          numbering: legalNum,
        }),
        { name: "Commercial Lease Agreement.docx", origin: "own" },
      );
      const legalFresh = await core.createMind({ title: "Commercial Lease Agreement" });
      const legalClient = await connectToMind(core, legalFresh.id);
      writeMind(legalClient, readMind(legal.client).toJSON().content ?? []);
      await legalClient.settled();
      await writeFile(legalPath, (await core.exportMind(legalFresh.id, { format: "docx" })).data);
    }

    const enBytes = await readFile(enPath);
    const enDoc = part(unzip(enBytes), "word/document.xml");
    expect(enDoc).toContain('TOC \\o "1-6" \\h \\z \\u');
    expect(enDoc).toContain("Schedule A — Fee Cap");
    expect(enDoc).toContain("Service Credits");
    const enImported = await importWordBytes(core, dataDir, enBytes, {
      name: "en-check.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(enImported.client)).map((each) => each.marker)).toEqual([
      "1",
      "1.1",
      "1.2",
      "(a)",
      "(b)",
    ]);

    const zhBytes = await readFile(zhPath);
    const zhDoc = part(unzip(zhBytes), "word/document.xml");
    expect(zhDoc).toContain('TOC \\o "1-6" \\h \\z \\u');
    expect(zhDoc).toContain("附表一 付款节点");
    expect(zhDoc).toContain("违约责任");
    const zhImported = await importWordBytes(core, dataDir, zhBytes, {
      name: "zh-check.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(zhImported.client)).map((each) => each.marker)).toEqual([
      "第一条",
      "（一）",
      "（二）",
      "第二条",
      "（一）",
      "第一条",
      "第一条（一）",
      "第一条（二）",
      "1、",
      "2、",
    ]);

    const legalBytes = await readFile(legalPath);
    const legalNum = part(unzip(legalBytes), "word/numbering.xml");
    const legalLvl1 =
      [...legalNum.matchAll(/<w:lvl w:ilvl="1">[\s\S]*?<\/w:lvl>/g)]
        .map((match) => match[0])
        .find((each) => each.includes('w:val="%1.%2"')) ?? "";
    expect(legalLvl1).toContain('<w:numFmt w:val="decimal"/><w:isLgl/><w:lvlText w:val="%1.%2"/>');
    const legalImported = await importWordBytes(core, dataDir, legalBytes, {
      name: "legal-check.docx",
      origin: "own",
    });
    expect(drawnMarkers(readMind(legalImported.client)).map((each) => each.marker)).toEqual([
      "Article I.",
      "1.1",
      "1.2",
      "Article II.",
      "2.1",
    ]);
  });
});

import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import { describe, expect, test } from "vitest";
import { MIND_COMMENTS_FIELD } from "../../src/core";
import { renderHtml } from "../../src/core/exports/html";
import { exportLabels } from "../../src/core/exports/labels";
import { run } from "../../src/core/exports/wordml";
import { INCARNAMIND, isEarlierCheckComment } from "../../src/shared/checkComments";
import { wordFileOf, wordImportProgressOf } from "../../src/shared/wordFiles";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { checkWellFormed } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";

describe("punctuation font handling in exports", () => {
  test("HTML export puts Latin serif/sans before CJK fonts and marks only Chinese punctuation", () => {
    const html = renderHtml(
      [
        {
          kind: "paragraph",
          content: [
            {
              kind: "text",
              text: "The author’s “quote” — 与“中文引文”……以及 don’t count it.",
              marks: {
                bold: false,
                italic: false,
                strike: false,
                underline: false,
                highlight: false,
                code: false,
                link: null,
              },
            },
          ],
        },
      ],
      exportLabels("en"),
      { language: "en", name: "Mixed", font: null, lineSpacing: null },
    );
    expect(html).toContain(
      'Georgia,"Liberation Serif","DejaVu Serif","Songti SC","Noto Serif CJK SC","Source Han Serif SC",SimSun',
    );
    expect(html).toContain(
      '"Microsoft YaHei","Noto Sans","Liberation Sans",system-ui,"Noto Sans CJK SC",sans-serif',
    );
    expect(html).toContain(
      'The author’s “quote” — 与<span class="cjk-punct" lang="zh-CN">“</span>中文引文<span class="cjk-punct" lang="zh-CN">”……</span>以及 don’t count it.',
    );
  });

  test("Word runs give Chinese punctuation eastAsia hint and keep English punctuation default", () => {
    expect(run("The author’s “quote” — wait… isn’t it ‘clear’?")).toBe(
      '<w:r><w:t xml:space="preserve">The author’s “quote” — wait… isn’t it ‘clear’?</w:t></w:r>',
    );
    const mixed = run("The author’s “quote” — 与“中文引文”……以及 don’t count it.");
    expect(mixed).toContain(
      '<w:r><w:rPr><w:rFonts w:hint="default"/></w:rPr><w:t xml:space="preserve">The author’s “quote” — 与</w:t></w:r>',
    );
    expect(mixed).toContain(
      '<w:r><w:rPr><w:rFonts w:hint="eastAsia"/></w:rPr><w:t xml:space="preserve">“</w:t></w:r>',
    );
    expect(mixed).toContain(
      '<w:r><w:rPr><w:rFonts w:hint="eastAsia"/></w:rPr><w:t xml:space="preserve">”……</w:t></w:r>',
    );
    expect(mixed).toContain(
      '<w:r><w:rPr><w:rFonts w:hint="default"/></w:rPr><w:t xml:space="preserve">以及 don’t count it.</w:t></w:r>',
    );
  });

  test("Word footnote and endnote check comments distinguish footnotes from endnotes and recognize earlier prefixes", () => {
    const enLabels = exportLabels("en");
    const zhLabels = exportLabels("zh-CN");
    const base = {
      id: "1",
      check: "own-workings" as const,
      inNote: "The survey ran for 6 weeks.",
    };
    expect(enLabels.failedSentence(base)).toBe(
      "In this footnote: “The survey ran for 6 weeks.”\nUnsupported: only the author’s own working file says this.",
    );
    expect(enLabels.failedSentence({ ...base, inEndnote: true })).toBe(
      "In this endnote: “The survey ran for 6 weeks.”\nUnsupported: only the author’s own working file says this.",
    );
    expect(zhLabels.failedSentence({ ...base, inNote: "调查历时6周。" })).toBe(
      "本条脚注：“调查历时6周。”\n无依据：只有作者自己的工作文件这样写。",
    );
    expect(zhLabels.failedSentence({ ...base, inNote: "调查历时6周。", inEndnote: true })).toBe(
      "本条尾注：“调查历时6周。”\n无依据：只有作者自己的工作文件这样写。",
    );

    for (const text of [
      "In this footnote: “The survey ran for 6 weeks.”\nNot found in the Documents checked.",
      "In this endnote: “The survey ran for 6 weeks.”\nNot found in the Documents checked.",
      "In this note: “The survey ran for 6 weeks.”\nNot found in the Documents checked.",
      "本条脚注：“调查历时6周。”\n未在核对的文档中找到。",
      "本条尾注：“调查历时6周。”\n未在核对的文档中找到。",
      "本条注释：“调查历时6周。”\n未在核对的文档中找到。",
    ]) {
      expect(
        isEarlierCheckComment({
          id: "c",
          author: INCARNAMIND,
          text,
          createdAt: "2026-10-01T00:00:00.000Z",
          resolvedAt: null,
          replies: [],
          word: { id: 1, paraId: null },
        }),
        text,
      ).toBe(true);
    }
  });

  test("mixed English/Chinese Word paragraph with a Citation, tracked change and comment inside the quotes exports valid XML and round-trips", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const sourceFile = await writeSourceFile(
      sources,
      "Brief.txt",
      "The author’s “quote” was confirmed alongside 中文引文.",
    );
    const core = startCore(dataDir);
    try {
      const [doc] = await addAndProcess(core, [sourceFile]);
      if (!doc) throw new Error("Source doc missing");
      const mind = await core.createMind({ title: "Mixed Word paragraph" });
      const client = await connectToMind(core, mind.id);
      const commentId = randomUUID();
      writeMind(client, [
        {
          type: "paragraph",
          attrs: { id: randomUUID() },
          content: [
            { type: "text", text: "The author’s “quote” — 与“" },
            {
              type: "text",
              text: "旧词",
              marks: [{ type: "proposalDelete", attrs: { id: "chg1", request: "req1" } }],
            },
            {
              type: "text",
              text: "中文",
              marks: [{ type: "proposalInsert", attrs: { id: "chg1", request: "req1" } }],
            },
            {
              type: "text",
              text: "引文",
              marks: [{ type: "comment", attrs: { id: commentId } }],
            },
            { type: "text", text: "”……以及 don’t count it." },
            {
              type: "citation",
              attrs: {
                passageId: "p1",
                documentId: doc.id,
                documentName: doc.name,
                contentHash: doc.contentHash,
                pageFrom: 1,
                pageTo: 1,
                location: null,
                quote: "The author’s “quote” was confirmed alongside 中文引文.",
                check: "found",
                checkReason: null,
              },
            },
          ],
        },
      ]);
      client.doc.getMap(MIND_COMMENTS_FIELD).set(commentId, {
        id: commentId,
        author: "Dana Kim",
        text: "Check “中文引文” wording.",
        createdAt: "2026-10-02T09:00:00.000Z",
        resolvedAt: null,
        replies: [],
      });
      await client.settled();

      const exported = await core.exportMind(mind.id, {
        format: "docx",
        includeMyComments: true,
      });
      const zip = await JSZip.loadAsync(exported.data);
      const docXml = (await zip.file("word/document.xml")?.async("string")) ?? "";
      const commentsXml = (await zip.file("word/comments.xml")?.async("string")) ?? "";
      const footnotesXml = (await zip.file("word/footnotes.xml")?.async("string")) ?? "";
      checkWellFormed(docXml);
      checkWellFormed(commentsXml);
      checkWellFormed(footnotesXml);

      expect(docXml).toContain(
        '<w:r><w:rPr><w:rFonts w:hint="default"/></w:rPr><w:t xml:space="preserve">The author’s “quote” — 与</w:t></w:r>',
      );
      expect(docXml).toContain(
        '<w:r><w:rPr><w:rFonts w:hint="eastAsia"/></w:rPr><w:t xml:space="preserve">“</w:t></w:r>',
      );
      // Even across a tracked change and comment, the closing quote and ellipsis stay eastAsia together.
      expect(docXml).toContain(
        '<w:r><w:rPr><w:rFonts w:hint="eastAsia"/></w:rPr><w:t xml:space="preserve">”……</w:t></w:r>',
      );
      expect(docXml).toContain(
        '<w:r><w:rPr><w:rFonts w:hint="default"/></w:rPr><w:t xml:space="preserve">以及 don’t count it.</w:t></w:r>',
      );
      expect(docXml).toContain("<w:del ");
      expect(docXml).toContain("<w:ins ");
      expect(docXml).toContain("<w:commentRangeStart ");
      expect(docXml).toContain("<w:commentRangeEnd ");
      expect(docXml).toContain("<w:footnoteReference ");
      expect(commentsXml).toContain("中文引文");
      expect(footnotesXml).toContain("Brief");

      // Re-import into IncarnaMind as a Word file and verify text, tracked change, comment and Citation survive.
      const outPath = join(sources, "Mixed.docx");
      await writeFile(outPath, exported.data);
      const imported = await core.importWordFile({ path: outPath, origin: "own" });
      if (!imported.ok) throw new Error(imported.refusal);
      const back = await connectToMind(core, imported.mind.id);
      await new Promise<void>((resolve) => {
        const done = () => {
          if (wordFileOf(back.doc) && wordImportProgressOf(back.doc) === null) {
            back.doc.off("update", done);
            resolve();
          }
        };
        back.doc.on("update", done);
        done();
      });
      const backJson = JSON.stringify(readMind(back).toJSON());
      expect(backJson).toContain("The author’s “quote” — 与“");
      expect(backJson).toContain("旧词");
      expect(backJson).toContain("中文");
      expect(backJson).toContain("引文");
      expect(backJson).toContain("”……以及 don’t count it.");
      expect(backJson).toContain('"type":"proposalDelete"');
      expect(backJson).toContain('"type":"proposalInsert"');
      expect(backJson).toContain('"type":"comment"');
      expect(backJson).toContain('"type":"citation"');
    } finally {
      core.close();
    }
  });
});

import { describe, expect, test } from "vitest";
import { renderHtml } from "../../src/core/exports/html";
import { exportLabels } from "../../src/core/exports/labels";
import { run } from "../../src/core/exports/wordml";
import { INCARNAMIND, isEarlierCheckComment } from "../../src/shared/checkComments";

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
    expect(html).toContain('"Microsoft YaHei",system-ui,"Noto Sans CJK SC",sans-serif');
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
});

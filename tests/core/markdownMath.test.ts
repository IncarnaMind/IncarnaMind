import { describe, expect, test } from "vitest";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import { inlineFormulaClose } from "../../src/core/proposals/inlineFormula";

/** A line a model may write that starts with an escaped bracket and never closes it. */
const UNCLOSED_EN = String.raw`\[note:1] is higher than the shelf below.`;
const UNCLOSED_ZH = String.raw`\[note:1] 比下面一层架子更高。`;
/** The same two lines as the paragraph shows them: the escape is a "[" like any other. */
const SHOWN_EN = "[note:1] is higher than the shelf below.";
const SHOWN_ZH = "[note:1] 比下面一层架子更高。";

/** An unclosed `\[` in one paragraph and a `\]` in a paragraph after it. */
const ACROSS_EN = String.raw`\[note:1] is higher.

Neap tides are lower.

more \] here.`;
const ACROSS_ZH = String.raw`\[note:1] 比下面一层架子更高。

潮汐更低。

后面还有 \] 这里。`;
const ACROSS_BLOCKS_EN = [
  { type: "paragraph", content: [{ type: "text", text: "[note:1] is higher." }] },
  { type: "paragraph", content: [{ type: "text", text: "Neap tides are lower." }] },
  { type: "paragraph", content: [{ type: "text", text: "more ] here." }] },
];
const ACROSS_BLOCKS_ZH = [
  { type: "paragraph", content: [{ type: "text", text: "[note:1] 比下面一层架子更高。" }] },
  { type: "paragraph", content: [{ type: "text", text: "潮汐更低。" }] },
  { type: "paragraph", content: [{ type: "text", text: "后面还有 ] 这里。" }] },
];

describe("display mathematics in Markdown", () => {
  test("a line that starts with \\[ and never closes it stays a paragraph, in English and Chinese", () => {
    expect(markdownToBlocks(UNCLOSED_EN)).toEqual([
      { type: "paragraph", content: [{ type: "text", text: SHOWN_EN }] },
    ]);
    expect(markdownToBlocks(UNCLOSED_ZH)).toEqual([
      { type: "paragraph", content: [{ type: "text", text: SHOWN_ZH }] },
    ]);
  });

  test("100,000 lines that each start with an unclosed \\[ finish, each its own paragraph, in English and Chinese", () => {
    for (const [line, shown] of [
      [(n: number) => `\\[note:${n}] is text.`, (n: number) => `[note:${n}] is text.`],
      [(n: number) => `\\[note:${n}] 是文字。`, (n: number) => `[note:${n}] 是文字。`],
    ] as const) {
      const text = Array.from({ length: 100_000 }, (_, n) => line(n)).join("\n");
      const blocks = markdownToBlocks(text);
      expect(blocks).toHaveLength(100_000);
      for (const n of [0, 50_000, 99_999])
        expect(blocks[n]).toEqual({
          type: "paragraph",
          content: [{ type: "text", text: shown(n) }],
        });
    }
  });

  test("a real formula still closes and formats, and the openers after it are text", () => {
    expect(markdownToBlocks("\\[ x^2 \\]\n\\[note:1] is higher.\n\\[note:2] is lower.")).toEqual([
      { type: "blockMath", attrs: { latex: "x^2" } },
      { type: "paragraph", content: [{ type: "text", text: "[note:1] is higher." }] },
      { type: "paragraph", content: [{ type: "text", text: "[note:2] is lower." }] },
    ]);
  });

  test("a real formula after an opener in a list still closes and formats", () => {
    expect(markdownToBlocks("- \\[note:1] is text.\n\\[ x^2 \\]")).toEqual([
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "[note:1] is text." }] },
            ],
          },
        ],
      },
      { type: "blockMath", attrs: { latex: "x^2" } },
    ]);
  });

  test("real display math is still a formula", () => {
    expect(markdownToBlocks(String.raw`\[ x^2 \]`)).toEqual([
      { type: "blockMath", attrs: { latex: "x^2" } },
    ]);
    expect(markdownToBlocks("$$\nx^2\n$$")).toEqual([
      { type: "blockMath", attrs: { latex: "x^2" } },
    ]);
  });

  test("a formula that closes on a line below is still a formula", () => {
    expect(markdownToBlocks("\\[\nx^2 + y^2\n\\]")).toEqual([
      { type: "blockMath", attrs: { latex: "x^2 + y^2" } },
    ]);
  });

  test("an unclosed $$ runs to the end as a formula, as before", () => {
    expect(markdownToBlocks("$$\nx^2")).toEqual([{ type: "blockMath", attrs: { latex: "x^2" } }]);
  });

  test("a \\] in a later paragraph does not close an earlier \\[, in English and Chinese", () => {
    expect(markdownToBlocks(ACROSS_EN)).toEqual(ACROSS_BLOCKS_EN);
    expect(markdownToBlocks(ACROSS_ZH)).toEqual(ACROSS_BLOCKS_ZH);
  });

  test("a real formula in a later paragraph still forms after an unclosed \\[", () => {
    for (const [opener, shown] of [
      [UNCLOSED_EN, SHOWN_EN],
      [UNCLOSED_ZH, SHOWN_ZH],
    ] as const) {
      expect(markdownToBlocks(`${opener}\n\n\\[ x^2 \\]`)).toEqual([
        { type: "paragraph", content: [{ type: "text", text: shown }] },
        { type: "blockMath", attrs: { latex: "x^2" } },
      ]);
    }
  });

  test("a $$ is text when its closer is in a later paragraph, in English and Chinese", () => {
    const started = [
      { type: "text", text: "$$" },
      { type: "hardBreak" },
      { type: "text", text: "x^2" },
    ];
    expect(markdownToBlocks("$$\nx^2\n\nmore $$ here")).toEqual([
      { type: "paragraph", content: started },
      { type: "paragraph", content: [{ type: "text", text: "more $$ here" }] },
    ]);
    expect(markdownToBlocks("$$\nx^2\n\n后面还有 $$ 这里")).toEqual([
      { type: "paragraph", content: started },
      { type: "paragraph", content: [{ type: "text", text: "后面还有 $$ 这里" }] },
    ]);
  });

  test("a $$ that is text leaves a real formula below it a formula", () => {
    expect(markdownToBlocks("$$\nx\n\\[ y \\]\n\nmore")).toEqual([
      {
        type: "paragraph",
        content: [{ type: "text", text: "$$" }, { type: "hardBreak" }, { type: "text", text: "x" }],
      },
      { type: "blockMath", attrs: { latex: "y" } },
      { type: "paragraph", content: [{ type: "text", text: "more" }] },
    ]);
  });

  test("a formula's body cannot hold a blank line: opener and closer stay text", () => {
    expect(markdownToBlocks("\\[\nx^2\n\n\\]")).toEqual([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "[" },
          { type: "hardBreak" },
          { type: "text", text: "x^2" },
        ],
      },
      { type: "paragraph", content: [{ type: "text", text: "]" }] },
    ]);
  });

  test("a multi-line $$ formula still closes and formats", () => {
    expect(markdownToBlocks("$$\nx^2\n+ y^2\n$$")).toEqual([
      { type: "blockMath", attrs: { latex: "x^2\n+ y^2" } },
    ]);
  });

  test("inline $...$ formula in a paragraph holding dollar amounts is still read as a formula", () => {
    const zh = markdownToBlocks("费用$48.2且公式$E = mc^2$。");
    expect(zh).toEqual([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "费用$48.2且公式" },
          { type: "inlineMath", attrs: { latex: "E = mc^2" } },
          { type: "text", text: "。" },
        ],
      },
    ]);
    const paren = markdownToBlocks("Cost $48.2 ($r = 0.115$).");
    expect(paren).toEqual([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Cost $48.2 (" },
          { type: "inlineMath", attrs: { latex: "r = 0.115" } },
          { type: "text", text: ")." },
        ],
      },
    ]);

    const en = "Revenue is $48.2 million and $E = mc^2$ holds.";
    const formulaStart = en.indexOf("$E") + 1;
    expect(inlineFormulaClose(en, en.indexOf("$48") + 1, new Set(), true)).toBe(-1);
    expect(inlineFormulaClose(en, formulaStart, new Set(), true)).toBe(en.lastIndexOf("$"));

    // Plain "$" text stays plain even with ownDollars=true
    for (const plain of [
      "It costs 5$/h and 10$/h in busy ports.",
      "I paid 5$, she paid 10$, ok",
      "Set $HOME/$USER first",
      "=SUM($A$1:$B$2) is slow",
      "花了5$和10$左右，很贵",
    ]) {
      for (let i = 0; i < plain.length; i++) {
        if (plain[i] === "$") {
          expect(inlineFormulaClose(plain, i + 1, new Set(), true), plain).toBe(-1);
        }
      }
    }
  });
});

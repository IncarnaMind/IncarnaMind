/**
 * Words an Answer puts in quotation marks are checked against the Units of
 * the Passage its Citations name (#483), and in a sheet against the title rows
 * above the header, which name the table a Citation's rows are in (#2358).
 * First how an Answer's Markdown is read: which spans count, and which
 * Citations are in their sentence; then, through the core with scripted
 * models, what a User sees.
 */

import { describe, expect, test } from "vitest";
import { quotedWordsIn, withoutQuotationMarks } from "../../src/core/answers/quotedWords";

describe("Reading the words an Answer puts in quotation marks", () => {
  test("a span of four words, with the Citations of its sentence", () => {
    expect(
      quotedWordsIn('The report says "training coverage reached 98%" [^1]. Other things [^2].'),
    ).toEqual([{ words: "training coverage reached 98%", markers: [1] }]);
  });

  test.each([
    ["curly", "The report says “training coverage reached 98%” [^1]."],
    ["single curly", "The report says ‘training coverage reached 98%’ [^1]."],
    ["corner", "报告称「training coverage reached 98%」[^1]。"],
    ["double corner", "报告称『training coverage reached 98%』[^1]。"],
    ["angle", "The report says «training coverage reached 98%» [^1]."],
  ])("in %s quotation marks", (_kind, text) => {
    expect(quotedWordsIn(text)).toEqual([{ words: "training coverage reached 98%", markers: [1] }]);
  });

  test("in Chinese, six characters or more count and fewer don't", () => {
    expect(quotedWordsIn("报告称“培训覆盖率达到98%”[^1]。")).toEqual([
      { words: "培训覆盖率达到98%", markers: [1] },
    ]);
    expect(quotedWordsIn("报告称“培训覆盖率”达到98%[^1]。")).toEqual([]);
    expect(quotedWordsIn("报告称“覆盖率”[^1]。")).toEqual([]);
    expect(quotedWordsIn("报告称“培训覆盖率已达”[^1]。")).toHaveLength(1);
  });

  test("a term or a name is not a quote", () => {
    expect(quotedWordsIn("The “Site Safety Report” covers “three sites” [^1].")).toEqual([]);
  });

  test("the marker may come before the closing punctuation, after it, or inside the quotation marks", () => {
    for (const text of [
      "It says “training coverage reached 98%”[^1].",
      "It says “training coverage reached 98%”. [^1] Next.",
      "It says “training coverage reached 98%[^1]”.",
    ]) {
      expect(quotedWordsIn(text)).toEqual([
        { words: "training coverage reached 98%", markers: [1] },
      ]);
    }
  });

  test("a comma or full stop inside the closing mark is typography, not the Document's words", () => {
    expect(quotedWordsIn("“Training coverage reached 98%,” it says [^1].")).toEqual([
      { words: "Training coverage reached 98%", markers: [1] },
    ]);
    expect(quotedWordsIn("报告称“培训覆盖率达到98%。”[^1]")).toEqual([
      { words: "培训覆盖率达到98%", markers: [1] },
    ]);
  });

  // protects=a quote that opens a sentence after emphasis or a bracketed Citation of the sentence before keeps no Citation of that sentence, as after a bare marker; fails_when=the emphasis or the bracket joins the sentences, so the quote is checked against a Citation that is not its own (#2504); no_claim=the shared splitter's other cuts
  test.each([
    ["emphasis", "The fee rose.**[^1]** “the fee covers a third of the cost” in 2026."],
    ["a bracketed Citation", "The fee rose. ([^1]) “the fee covers a third of the cost” in 2026."],
    ["a bare Citation", "The fee rose.[^1] “the fee covers a third of the cost” in 2026."],
  ])(
    "a quote that opens a sentence after %s has none of the sentence before's Citations",
    (_kind, text) => {
      expect(quotedWordsIn(text)).toEqual([]);
    },
  );

  test("after emphasis or a bracketed Citation, the quote keeps its own Citation", () => {
    expect(
      quotedWordsIn("The fee rose.**[^1]** “the fee covers a third of the cost” [^2]."),
    ).toEqual([{ words: "the fee covers a third of the cost", markers: [2] }]);
    expect(
      quotedWordsIn("The fee rose. ([^1]) “the fee covers a third of the cost” ([^2])."),
    ).toEqual([{ words: "the fee covers a third of the cost", markers: [2] }]);
  });

  test("in Chinese, a quote after a full-width bracketed Citation has none of the sentence before's", () => {
    expect(quotedWordsIn("费用上涨了。（[^1]）“费用占成本的三分之一”达到了新高。")).toEqual([]);
    expect(quotedWordsIn("费用上涨了。[^1]“费用占成本的三分之一”达到了新高。")).toEqual([]);
  });

  test("a sentence with no Citation is left alone", () => {
    expect(quotedWordsIn("It says “training coverage reached 98%”. Other things [^1].")).toEqual(
      [],
    );
  });

  test("a full stop inside the quotation marks does not end the sentence", () => {
    expect(
      quotedWordsIn("It says “Training was held. Coverage reached 98% of staff.” [^2]"),
    ).toEqual([{ words: "Training was held. Coverage reached 98% of staff", markers: [2] }]);
  });

  test("two quotes in one sentence, each with the sentence's Citations", () => {
    expect(
      quotedWordsIn(
        "It says “training coverage reached 98%” [^1] and “every site passed its audit” [^2].",
      ),
    ).toEqual([
      { words: "training coverage reached 98%", markers: [1, 2] },
      { words: "every site passed its audit", markers: [1, 2] },
    ]);
  });

  test("a quote may run across a line break, and an apostrophe is not a quotation mark", () => {
    expect(quotedWordsIn("It says “training coverage\nreached 98%” [^1].")).toEqual([
      { words: "training coverage reached 98%", markers: [1] },
    ]);
    expect(quotedWordsIn("The firm's board and the partners' vote were held [^1].")).toEqual([]);
  });

  test("none in code or a heading's Citation-less line; a table's cell is a sentence", () => {
    expect(
      quotedWordsIn(
        [
          "```",
          'say "training coverage reached 98%" [^1]',
          "```",
          "",
          "| Claim | Where |",
          "|:--|:--|",
          '| "training coverage reached 98%" [^1] | p. 3 |',
        ].join("\n"),
      ),
    ).toEqual([{ words: "training coverage reached 98%", markers: [1] }]);
  });

  test("a stray mark doesn't take in the sentences after it", () => {
    expect(quotedWordsIn('A 5" pipe is fine [^1]. Then "it ended here [^2].')).toEqual([]);
  });
});

describe("Taking quotation marks off words", () => {
  const taken = (markdown: string, ...words: string[]) =>
    withoutQuotationMarks(markdown, new Set(words));

  test("only the words given lose their marks, in a paragraph, a heading and a table's cell", () => {
    const markdown = [
      "## The report says “training coverage reached 98%” [^1]",
      "",
      "报告称“培训覆盖率达到98%”[^1]，并写道“every site passed its audit”[^2]。",
      "",
      "| Claim | Where |",
      "|:--|:--|",
      '| "training coverage reached 98%" [^1] | p. 3 |',
    ].join("\n");

    expect(taken(markdown, "培训覆盖率达到98%", "training coverage reached 98%")).toBe(
      [
        "## The report says training coverage reached 98% [^1]",
        "",
        "报告称培训覆盖率达到98%[^1]，并写道“every site passed its audit”[^2]。",
        "",
        "| Claim | Where |",
        "|:--|:--|",
        "| training coverage reached 98% [^1] | p. 3 |",
      ].join("\n"),
    );
  });

  test("a quote across a line break keeps its lines, and code is left alone", () => {
    const markdown = [
      "It says “training coverage",
      "reached 98%” [^1].",
      "",
      "```",
      'say "training coverage reached 98%" [^1]',
      "```",
    ].join("\n");

    expect(taken(markdown, "training coverage reached 98%")).toBe(
      [
        "It says training coverage",
        "reached 98% [^1].",
        "",
        "```",
        'say "training coverage reached 98%" [^1]',
        "```",
      ].join("\n"),
    );
  });

  test("with no words given, nothing changes", () => {
    const markdown = 'It says "training coverage reached 98%" [^1].';
    expect(taken(markdown)).toBe(markdown);
  });
});
























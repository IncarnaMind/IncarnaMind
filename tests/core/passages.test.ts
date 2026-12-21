import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { withoutOverlap } from "../../src/core/answers/documentText";
import {
  approximateTokens,
  buildPassages,
  PASSAGE_PARAMETERS,
  repeatedStart,
} from "../../src/core/documents/passages";
import { runJob } from "../../src/core/documents/processing";
import type { WindowedPassage } from "../../src/core/documents/search";
import { createSourceFolder } from "../helpers/documents";
import { xlsxOf } from "../helpers/office";

const sentences = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => `Sentence number ${from + index} fills the page.`);

/**
 * Lines as pdf.js gives them, each `characters` long with its line break and
 * labelled "Line N", so a Passage's lines can be read back.
 */
const lines = (count: number, characters = 40, from = 0) =>
  Array.from({ length: count }, (_, index) =>
    `Line ${from + index} `.padEnd(characters - 2, "x").concat("."),
  );

/** The numbers of the lines in a Passage, in order. */
const lineNumbers = (text: string) =>
  [...text.matchAll(/Line (\d+) /g)].map((match) => Number(match[1]));

/** The part of `previous` that `next` repeats: `next` starts inside `previous`. */
function overlapOf(previous: string, next: string): string {
  for (let start = 0; start < previous.length; start++) {
    const tail = previous.slice(start);
    if (next.startsWith(tail.trim())) return tail.trim();
  }
  return "";
}

describe("Passages", () => {
  test("approximate tokens: one per CJK character, one per four other characters, spaces included", () => {
    expect(approximateTokens("")).toBe(0);
    expect(approximateTokens("abcd")).toBe(1);
    expect(approximateTokens("ab  \n\t cd")).toBe(2.25);
    expect(approximateTokens("如 GPT-3 含")).toBe(3.75);
    expect(approximateTokens("注意力")).toBe(3);
  });

  test("a short text is one Passage", () => {
    expect(buildPassages([{ page: null, text: "  Hello, world.  " }])).toEqual([
      {
        position: 0,
        pageFrom: null,
        pageTo: null,
        windowFrom: 0,
        windowTo: 0,
        text: "Hello, world.",
      },
    ]);
  });

  test("no text gives no Passages", () => {
    expect(buildPassages([])).toEqual([]);
    expect(
      buildPassages([
        { page: 1, text: " \n " },
        { page: 2, text: "" },
      ]),
    ).toEqual([]);
  });

  // The retrieval prototype's boundaries (ADR-0009, #31): whole lines fill a
  // Passage up to 500 tokens, and the next one starts with the last lines of
  // it, at most 200 tokens of them. A different builder at the same sizes
  // lost two of the ten English evaluation questions.
  test("Passages are whole lines up to 500 tokens, each starting with at most 200 tokens of the one before", () => {
    // 200 lines of 10 tokens: 50 lines a Passage, starting every 30 lines.
    const passages = buildPassages([{ page: 1, text: lines(200).join("\n") }]);

    expect(passages.map((passage) => lineNumbers(passage.text))).toEqual(
      [0, 30, 60, 90, 120, 150].map((first) =>
        Array.from({ length: 50 }, (_, index) => first + index),
      ),
    );
    for (const passage of passages) {
      expect(approximateTokens(passage.text)).toBeLessThanOrEqual(PASSAGE_PARAMETERS.maxTokens);
    }
  });

  test("a Passage doesn't stop at a page break or a sentence end while lines still fit", () => {
    // Pages of 30 lines (300 tokens), every line ending a sentence.
    const pages = [0, 1, 2, 3].map((page) => ({
      page: page + 1,
      text: lines(30, 40, page * 30).join("\n"),
    }));
    const passages = buildPassages(pages);

    expect(lineNumbers(passages[0]?.text ?? "")).toEqual(
      Array.from({ length: 50 }, (_, index) => index),
    );
    expect(passages[0]).toMatchObject({ pageFrom: 1, pageTo: 2 });
    // Pages are joined by a blank line: the Citation check finds where a page starts by it.
    expect(passages[0]?.text).toContain(`\n\n${pages[1]?.text.split("\n")[0]}`);
    expect(passages[1]).toMatchObject({ pageFrom: 2, pageTo: 3 });
    expect(lineNumbers(passages[1]?.text ?? "")[0]).toBe(30);
  });

  test("a line counts whole tokens, as the prototype counted it", () => {
    // 41 characters with the line break: 10.25 tokens, counted as 11. So a
    // Passage holds 45 lines (495 tokens), not 48, and the next starts 18 lines back.
    const passages = buildPassages([{ page: null, text: lines(100, 41).join("\n") }]);

    expect(lineNumbers(passages[0]?.text ?? "")).toEqual(
      Array.from({ length: 45 }, (_, index) => index),
    );
    expect(lineNumbers(passages[1]?.text ?? "")[0]).toBe(27);
  });

  test("a line longer than a Passage is split into words, keeping the overlap", () => {
    // A TXT paragraph on a single line.
    const all = sentences(200);
    const passages = buildPassages([{ page: null, text: all.join(" ") }]);

    expect(passages.length).toBeGreaterThan(3);
    for (const passage of passages) {
      expect(approximateTokens(passage.text)).toBeLessThanOrEqual(PASSAGE_PARAMETERS.maxTokens);
    }
    for (let index = 1; index < passages.length; index++) {
      const overlap = overlapOf(passages[index - 1]?.text ?? "", passages[index]?.text ?? "");
      expect(approximateTokens(overlap)).toBeLessThanOrEqual(PASSAGE_PARAMETERS.overlapTokens);
      expect(approximateTokens(overlap)).toBeGreaterThanOrEqual(
        PASSAGE_PARAMETERS.overlapTokens / 2,
      );
    }
    // Nothing is lost.
    for (const sentence of all) {
      expect(passages.some((passage) => passage.text.includes(sentence))).toBe(true);
    }
  });

  test("each Passage records a sliding window of itself and the two before it", () => {
    const passages = buildPassages([{ page: null, text: lines(300).join("\n") }]);

    expect(passages.length).toBeGreaterThan(3);
    expect(passages.map(({ windowFrom, windowTo }) => [windowFrom, windowTo])).toEqual(
      passages.map((_, position) => [Math.max(0, position - 2), position]),
    );
  });

  test("Passages record the pages they cover, crossing page breaks and skipping empty pages", () => {
    const passages = buildPassages([
      { page: 1, text: sentences(20, 100).join("\n") },
      { page: 2, text: "   " },
      { page: 3, text: sentences(20, 200).join("\n") },
      { page: 4, text: sentences(20, 300).join("\n") },
    ]);

    // Sentences 100–119 are on page 1, 200–219 on page 3 and 300–319 on page 4.
    const pageOf = (sentence: string | undefined) =>
      [0, 1, 3, 4][Math.floor(Number(sentence) / 100)];
    expect(passages[0]?.pageFrom).toBe(1);
    expect(passages.at(-1)?.pageTo).toBe(4);
    for (const passage of passages) {
      const numbers = [...passage.text.matchAll(/Sentence number (\d+)/g)].map((match) => match[1]);
      expect(passage.pageFrom).toBe(pageOf(numbers[0]));
      expect(passage.pageTo).toBe(pageOf(numbers.at(-1)));
    }
    // One runs on from page 1 past the empty page 2.
    expect(passages[0]?.pageTo).toBeGreaterThanOrEqual(3);
  });

  test("Chinese text counts about one token per character", () => {
    const text = Array.from(
      { length: 60 },
      () => "注意力机制让模型能够关注输入中最重要的部分。",
    ).join("\n");
    const passages = buildPassages([{ page: null, text }]);

    expect(passages.length).toBeGreaterThan(2);
    for (const passage of passages) {
      expect(approximateTokens(passage.text)).toBeLessThanOrEqual(PASSAGE_PARAMETERS.maxTokens);
      // Only the full stops and line breaks count less than one.
      expect(Array.from(passage.text).length).toBeLessThan(PASSAGE_PARAMETERS.maxTokens * 1.1);
      expect(passage.text.endsWith("。")).toBe(true);
    }
  });

  // protects=a Document read Passage by Passage with what each repeats of the one before left out gives every word of its text once, whatever repeats inside it: a short overlap inside a line split into words, Passages the same as the one before, lines repeated hundreds of times, Chinese paragraphs split by character, a word cut into pieces (#3970); fails_when=the overlap is found by matching text alone, so a short tail inside a split line is given twice, or a repeat in the text is taken for the overlap and dropped
  test.each([
    [
      "a short overlap inside a line split into words",
      `${"filler ".repeat(285)}The gate closed.\n${"b".repeat(1980)}`,
    ],
    [
      "Passages the same as the one before",
      Array.from({ length: 40 }, () =>
        "The harbour office counted the sailings, and the duty manager noted each one. ".repeat(12),
      ).join("\n"),
    ],
    ["a short line repeated", Array.from({ length: 2_000 }, () => "abcd").join("\n")],
    [
      "dialogue repeated",
      Array.from({ length: 600 }, (_, at) =>
        at % 3 === 0 ? "Yes." : `"Ok." "No." (Fine.)"Go."`,
      ).join("\n"),
    ],
    [
      "Chinese paragraphs longer than a Passage",
      Array.from(
        { length: 6 },
        (_, at) => `第${at}段。${"注意力机制让模型能够关注输入中最重要的部分。".repeat(60)}`,
      ).join("\n"),
    ],
    ["a word cut into pieces", `Before. ${"x".repeat(5_000)} After.`],
    ["mixed lines", mixedText(7)],
    ["more mixed lines", mixedText(11)],
  ])("a read without the overlap gives every word once: %s", (_, text) => {
    const passages = buildPassages([{ page: null, text }]);
    expect(passages.length).toBeGreaterThan(1);
    const read = withoutOverlap(
      passages.map((passage) => windowed(passage.position, passage.text)),
    );
    expect(
      read
        .map((passage) => passage.text)
        .join("")
        .replace(/\s+/g, ""),
    ).toBe(text.replace(/\s+/g, ""));
  });

  test("a 'word' longer than a Passage is cut into pieces", () => {
    const blob = "x".repeat(5000);
    const passages = buildPassages([{ page: null, text: `Before. ${blob} After.` }]);

    expect(passages.length).toBeGreaterThan(3);
    for (const passage of passages) {
      expect(approximateTokens(passage.text)).toBeLessThanOrEqual(PASSAGE_PARAMETERS.maxTokens);
    }
    expect(passages.map((passage) => passage.text).join("")).toContain("After.");
  });

  // protects=Passages previously stored for a >500-token word with a lone low surrogate at a 500-unit cut read back without duplicating the overlap, and a lone high surrogate word also reads back once character for character; fails_when=pushWords stops stepping past an unpaired low surrogate so repeatedStart returns 0 on stored Passages built with 501-unit cuts.
  test("reads stored Passages with lone low or lone high surrogates at word cuts without repeating the overlap", () => {
    const loneLow = "ab\uDF0A".repeat(1_200);
    // Stored boundaries built by 501-unit cuts stepping past the lone low surrogate at offset 500.
    const storedLowRanges: readonly [number, number][] = [
      [0, 1503],
      [1002, 2505],
      [2004, 3600],
    ];
    const storedLow = storedLowRanges.map(([start, end], position) =>
      windowed(position, loneLow.slice(start, end)),
    );
    const [low0, low1, low2] = storedLow;
    if (!low0 || !low1 || !low2) throw new Error("Missing stored lone-low Passages.");
    expect(repeatedStart(low0.text, low1.text)).toBe(501);
    expect(repeatedStart(low1.text, low2.text)).toBe(501);
    expect(
      withoutOverlap(storedLow)
        .map((passage) => passage.text)
        .join(""),
    ).toBe(loneLow);

    const builtLow = buildPassages([{ page: null, text: loneLow }]);
    expect(builtLow.map((passage) => passage.text)).toEqual(storedLow.map((each) => each.text));

    // Also verify the 200k-character lone-low-surrogate word stores the same 199 Passages and matches sampled pairs.
    const bigLow = "ab\uDF0A".repeat(66_667);
    const builtBigLow = buildPassages([{ page: null, text: bigLow }]);
    expect(builtBigLow).toHaveLength(199);
    for (const index of [0, 50, 100, 197]) {
      const start = index * 1002;
      const nextStart = (index + 1) * 1002;
      const prev = bigLow.slice(start, Math.min(bigLow.length, start + 1503));
      const next = bigLow.slice(
        nextStart,
        index === 197 ? bigLow.length : Math.min(bigLow.length, nextStart + 1503),
      );
      expect(repeatedStart(prev, next)).toBe(501);
    }

    // Lone high surrogate: cuts stay at 500-unit boundaries and read back once character for character.
    const loneHigh = "ab\uD800".repeat(1_200);
    const storedHighRanges: readonly [number, number][] = [
      [0, 2000],
      [1500, 3500],
      [3000, 3600],
    ];
    const storedHigh = storedHighRanges.map(([start, end], position) =>
      windowed(position, loneHigh.slice(start, end)),
    );
    const [high0, high1, high2] = storedHigh;
    if (!high0 || !high1 || !high2) throw new Error("Missing stored lone-high Passages.");
    expect(repeatedStart(high0.text, high1.text)).toBe(500);
    expect(repeatedStart(high1.text, high2.text)).toBe(500);
    expect(
      withoutOverlap(storedHigh)
        .map((passage) => passage.text)
        .join(""),
    ).toBe(loneHigh);
    const builtHigh = buildPassages([{ page: null, text: loneHigh }]);
    expect(builtHigh.map((passage) => passage.text)).toEqual(storedHigh.map((each) => each.text));
  });
  test("reads stored Passages cut on main across a real surrogate pair without duplicating the overlap", () => {
    // Generated with main at merge base eb45dd1178d9eb74edf97d57a56c9c07b311fe59 on a line over
    // 500 tokens with >500-unit words of 😀, 👍🏽, "ab" and "c" where real pairs sat across main cuts.
    const storedPairs: readonly { expectedOverlap: number; prev: string; next: string }[] = [
      {
        expectedOverlap: 501,
        prev: "c👍🏽c😀c👍🏽😀cc👍🏽👍🏽👍🏽😀👍🏽😀👍🏽ab😀ab😀abcab😀👍🏽ab👍🏽👍🏽cab😀abababc👍🏽cc👍🏽👍🏽👍🏽👍🏽👍🏽👍🏽c😀👍🏽😀abc👍🏽👍🏽😀👍🏽abab👍🏽c👍🏽abcabcc👍🏽😀abcab👍🏽👍🏽👍🏽ab😀👍🏽😀ab😀😀c👍🏽ab😀😀c👍🏽abcabab😀👍🏽ab👍🏽😀abc👍🏽abcc👍🏽😀c👍🏽😀😀ab👍🏽cababcab👍🏽😀abcab👍🏽cab😀😀abab👍🏽ccab😀😀😀😀👍🏽😀c👍🏽😀👍🏽abc😀😀c👍🏽👍🏽cab😀👍🏽c😀😀👍🏽cababab😀😀c👍🏽👍🏽👍🏽ccab😀👍🏽ccc👍🏽👍🏽abc😀👍🏽ababcabcabcabc👍🏽😀cc👍🏽cc👍🏽😀👍🏽👍🏽😀ab😀👍🏽ccc👍🏽c😀😀cc👍🏽abc👍🏽👍🏽👍🏽c👍🏽c👍🏽ab😀👍🏽😀👍🏽cababcabababab👍🏽😀c😀👍🏽c👍🏽abccc👍🏽👍🏽👍🏽abccab😀😀😀cc👍🏽cab😀ab👍🏽👍🏽c😀👍🏽😀abc👍🏽c😀👍🏽c👍🏽👍🏽ab👍🏽cc😀👍🏽ab😀😀😀😀👍🏽👍🏽👍🏽ab👍🏽c😀ababab👍🏽👍🏽😀c😀👍🏽cab👍🏽👍🏽cc😀ab👍🏽👍🏽👍🏽😀ab👍🏽abc👍🏽😀c👍🏽😀😀abc😀ccc😀ab👍🏽👍🏽ab😀ab👍🏽abcabab😀👍🏽ccabab😀👍🏽ccab👍🏽c😀abccc👍🏽cabcabccc😀👍🏽ababcc👍🏽ccab😀👍🏽ab👍🏽😀😀😀👍🏽👍🏽ab😀👍🏽c😀👍🏽ccc😀ab👍🏽c😀👍🏽c😀ab😀c😀😀cabab👍🏽😀👍🏽cab😀cab👍🏽👍🏽cabab👍🏽👍🏽ababab😀😀👍🏽ab👍🏽😀👍🏽👍🏽👍🏽c😀😀c👍🏽ababababc👍🏽😀👍🏽😀😀😀abc👍🏽c😀😀c😀cc👍🏽👍🏽👍🏽👍🏽cabc👍🏽c👍🏽😀cc👍🏽😀😀😀👍🏽ccab👍🏽👍🏽abcababcabcc👍🏽abab👍🏽ccabc👍🏽👍🏽ccababababcab👍🏽ccccabab😀😀😀😀😀😀cab😀😀😀👍🏽abcc😀ababcab😀😀ab👍🏽👍🏽👍🏽cc👍🏽😀ab👍🏽👍🏽😀ab👍🏽c👍🏽c👍🏽cabcabcab😀abab👍🏽cababababab😀👍🏽cab😀ab😀ababab👍🏽c😀ababcc👍🏽cc👍🏽ccab👍🏽👍🏽ab👍🏽👍🏽ababcab👍🏽ababc👍🏽c👍🏽😀😀😀 😀c👍🏽😀😀abab👍🏽😀👍🏽c👍🏽😀😀cab😀😀abab😀c😀👍🏽ab👍🏽👍🏽cc😀👍🏽😀😀ab😀cccabc😀cababc😀abc😀ab😀👍🏽ab😀c😀ccab😀😀😀ab👍🏽👍🏽😀cab👍🏽ababcabc👍🏽abc😀👍🏽😀😀cabccab😀ab😀ab👍🏽c👍🏽c👍🏽abab👍🏽c😀👍🏽ababccab👍🏽😀👍🏽c😀👍🏽😀c😀👍🏽😀cc👍🏽😀😀cc👍🏽😀😀😀😀👍🏽abab👍🏽ab😀👍🏽😀😀c😀😀😀abc😀c👍🏽cc👍🏽👍🏽ab👍🏽👍🏽😀c👍🏽c👍🏽c👍🏽ab👍🏽😀👍🏽ab👍🏽cc😀😀c👍🏽😀ababcab👍🏽abab👍🏽abcab😀cab👍🏽ab😀👍🏽👍🏽cccccc😀😀😀😀👍🏽👍🏽😀c👍🏽😀cc👍🏽😀😀😀😀cccc😀😀👍🏽cab👍🏽😀c😀👍🏽abab👍🏽ab👍🏽ab😀😀😀abab👍🏽abcab👍🏽ccc😀😀c😀😀c👍🏽abc👍🏽😀abc👍🏽cab😀👍🏽ab😀👍🏽👍🏽👍🏽cc😀ccccabc👍🏽👍🏽c😀👍🏽ccababc😀😀👍🏽😀abc👍🏽😀cababcccabcabab👍🏽😀😀😀ab👍🏽😀😀😀😀👍🏽c👍🏽abcc👍🏽😀 😀abccab👍🏽cc😀😀👍🏽😀👍🏽😀ab😀c👍🏽👍🏽ab😀abcab👍🏽c👍🏽abcc😀😀👍🏽😀😀👍🏽😀😀cab😀ababcccab😀ab👍🏽abc👍🏽ab😀c😀👍🏽👍🏽ab👍🏽👍🏽cccc😀😀c😀abc😀👍🏽👍🏽c😀😀👍🏽ab👍🏽cabc😀👍🏽c👍🏽👍🏽👍🏽👍🏽cabab😀c😀👍🏽👍🏽abab👍🏽c😀c👍🏽👍🏽abab😀abc😀😀abcc😀abc👍🏽😀👍🏽abab👍🏽cc👍🏽😀👍🏽abc👍🏽ababab👍🏽c😀😀ccc😀c👍🏽👍🏽👍🏽👍🏽😀👍🏽ab👍🏽c👍🏽c👍🏽ab😀c😀cab😀abcabc👍🏽cc😀ab😀😀😀ab👍🏽abc👍🏽c😀abccab👍🏽ab👍🏽abc👍🏽👍🏽c👍🏽c😀cab👍🏽cabab👍🏽👍🏽😀abab😀abc😀abababcabcc👍🏽cc😀c😀",
        next: "😀abccab👍🏽cc😀😀👍🏽😀👍🏽😀ab😀c👍🏽👍🏽ab😀abcab👍🏽c👍🏽abcc😀😀👍🏽😀😀👍🏽😀😀cab😀ababcccab😀ab👍🏽abc👍🏽ab😀c😀👍🏽👍🏽ab👍🏽👍🏽cccc😀😀c😀abc😀👍🏽👍🏽c😀😀👍🏽ab👍🏽cabc😀👍🏽c👍🏽👍🏽👍🏽👍🏽cabab😀c😀👍🏽👍🏽abab👍🏽c😀c👍🏽👍🏽abab😀abc😀😀abcc😀abc👍🏽😀👍🏽abab👍🏽cc👍🏽😀👍🏽abc👍🏽ababab👍🏽c😀😀ccc😀c👍🏽👍🏽👍🏽👍🏽😀👍🏽ab👍🏽c👍🏽c👍🏽ab😀c😀cab😀abcabc👍🏽cc😀ab😀😀😀ab👍🏽abc👍🏽c😀abccab👍🏽ab👍🏽abc👍🏽👍🏽c👍🏽c😀cab👍🏽cabab👍🏽👍🏽😀abab😀abc😀abababcabcc👍🏽cc😀c😀👍🏽😀abc👍🏽ab😀c👍🏽😀😀abab😀c👍🏽😀👍🏽😀😀ababcc😀abcc😀cab👍🏽ab👍🏽c👍🏽cab😀😀cab😀abcab😀ab😀abc👍🏽😀😀abc👍🏽ccccc😀abababccc👍🏽😀👍🏽cc👍🏽ab👍🏽😀ababcc😀c😀😀ab👍🏽😀😀👍🏽😀abc😀abc😀👍🏽c👍🏽😀c👍🏽👍🏽😀ab👍🏽c😀ab😀👍🏽😀😀cabcabc👍🏽cab😀ab👍🏽😀👍🏽👍🏽👍🏽c😀ccc😀cab😀ababc😀👍🏽👍🏽😀👍🏽👍🏽👍🏽cab😀😀ab👍🏽👍🏽abcab👍🏽cc👍🏽👍🏽ccc👍🏽ccc👍🏽ab👍🏽cab👍🏽ab👍🏽😀👍🏽c👍🏽c😀😀ab😀👍🏽ababab😀cabcabc👍🏽ababab😀cccab 😀cccab👍🏽👍🏽👍🏽😀ab👍🏽😀👍🏽😀abab😀ccab😀😀abc👍🏽cabab😀cab👍🏽cabab😀👍🏽ab👍🏽c😀😀😀👍🏽😀ab👍🏽cababcab😀cc👍🏽cccab👍🏽ab😀cab😀ab👍🏽😀cab😀👍🏽c😀👍🏽😀👍🏽😀👍🏽👍🏽👍🏽ab😀😀ab👍🏽😀👍🏽ab👍🏽cc😀😀👍🏽abab😀👍🏽cababab👍🏽😀c👍🏽abcab👍🏽ab😀abab😀cc😀👍🏽😀ab👍🏽ab👍🏽cabcccab👍🏽👍🏽👍🏽😀👍🏽c👍🏽👍🏽c😀ccc👍🏽ab😀abab👍🏽ab😀cc👍🏽👍🏽cab👍🏽c😀ab👍🏽😀ab😀👍🏽😀ab👍🏽c😀👍🏽c😀👍🏽👍🏽ab👍🏽👍🏽cc😀👍🏽abcab👍🏽👍🏽abc👍🏽ccc😀👍🏽c👍🏽ccccabccabab👍🏽c👍🏽👍🏽😀ccab😀c👍🏽😀c👍🏽👍🏽ab😀👍🏽👍🏽ab👍🏽abc👍🏽👍🏽cab👍🏽😀c👍🏽😀👍🏽😀abc👍🏽c👍🏽👍🏽😀😀ab😀c👍🏽ab😀😀abc😀abccc😀cababab😀👍🏽👍🏽😀👍🏽😀😀cab😀cc😀👍🏽👍🏽👍🏽😀😀c😀cab😀😀👍🏽ab😀😀😀abc👍🏽😀abab👍🏽ababab👍🏽👍🏽ab😀👍🏽😀👍🏽👍🏽ab😀😀😀ab😀👍🏽c👍🏽ab😀👍🏽😀😀c👍🏽cc😀abc😀😀abc😀c😀😀👍🏽👍🏽abcc😀😀😀abab👍🏽ab😀cc👍🏽abcc👍🏽😀😀ab😀ccab👍🏽👍🏽👍🏽😀😀abcab😀😀ab😀c👍🏽c👍🏽👍🏽👍🏽ab👍🏽cc👍🏽😀👍🏽😀😀👍🏽😀ab👍🏽cabc👍🏽😀c😀cab👍🏽ccabcab👍🏽abcab👍🏽😀👍🏽😀c👍🏽😀👍🏽👍🏽👍🏽ababc👍🏽abc👍🏽😀ab😀👍🏽ababab😀abab👍🏽😀👍🏽👍🏽ab👍🏽😀😀😀👍🏽😀cab😀👍🏽👍🏽c😀👍🏽😀cababc👍🏽abc😀👍🏽👍🏽abcab👍🏽ababab😀cabab👍🏽😀ab😀😀👍🏽👍🏽😀👍🏽cabab😀😀abab😀ababc😀c👍🏽😀ab👍🏽😀ab😀cab👍🏽👍🏽😀abcabab😀👍🏽cc😀c👍🏽👍🏽cabab👍🏽c😀cabab👍🏽abc👍🏽👍🏽ab 👍🏽c😀abccab😀👍🏽ab👍🏽ab😀cc😀cab👍🏽cab😀👍🏽👍🏽ab😀👍🏽cab😀abc👍🏽cabcc👍🏽c😀abab😀👍🏽😀👍🏽abccccabc👍🏽😀abab😀c👍🏽c😀ccabcab😀c😀cabab👍🏽👍🏽😀ab👍🏽cabc😀abc😀👍🏽cabababab👍🏽c👍🏽👍🏽👍🏽ab😀cc👍🏽ccabc👍🏽😀cabccab😀👍🏽😀😀😀👍🏽😀ab👍🏽👍🏽ab👍🏽c👍🏽😀👍🏽cab😀ab😀cabc👍🏽ab😀cc👍🏽👍🏽😀👍🏽😀ababab👍🏽c👍🏽👍🏽cabcc👍🏽👍🏽😀👍🏽ababcc👍🏽👍🏽c👍🏽c😀c👍🏽👍🏽😀ababcc😀😀cabcabab👍🏽👍🏽👍🏽👍🏽ab😀abab👍🏽ab👍🏽👍🏽😀👍🏽abc😀👍🏽😀cabccab👍🏽ab😀👍🏽ab😀👍🏽cc👍🏽abab👍🏽",
      },
      {
        expectedOverlap: 774,
        prev: "😀abccab👍🏽cc😀😀👍🏽😀👍🏽😀ab😀c👍🏽👍🏽ab😀abcab👍🏽c👍🏽abcc😀😀👍🏽😀😀👍🏽😀😀cab😀ababcccab😀ab👍🏽abc👍🏽ab😀c😀👍🏽👍🏽ab👍🏽👍🏽cccc😀😀c😀abc😀👍🏽👍🏽c😀😀👍🏽ab👍🏽cabc😀👍🏽c👍🏽👍🏽👍🏽👍🏽cabab😀c😀👍🏽👍🏽abab👍🏽c😀c👍🏽👍🏽abab😀abc😀😀abcc😀abc👍🏽😀👍🏽abab👍🏽cc👍🏽😀👍🏽abc👍🏽ababab👍🏽c😀😀ccc😀c👍🏽👍🏽👍🏽👍🏽😀👍🏽ab👍🏽c👍🏽c👍🏽ab😀c😀cab😀abcabc👍🏽cc😀ab😀😀😀ab👍🏽abc👍🏽c😀abccab👍🏽ab👍🏽abc👍🏽👍🏽c👍🏽c😀cab👍🏽cabab👍🏽👍🏽😀abab😀abc😀abababcabcc👍🏽cc😀c😀👍🏽😀abc👍🏽ab😀c👍🏽😀😀abab😀c👍🏽😀👍🏽😀😀ababcc😀abcc😀cab👍🏽ab👍🏽c👍🏽cab😀😀cab😀abcab😀ab😀abc👍🏽😀😀abc👍🏽ccccc😀abababccc👍🏽😀👍🏽cc👍🏽ab👍🏽😀ababcc😀c😀😀ab👍🏽😀😀👍🏽😀abc😀abc😀👍🏽c👍🏽😀c👍🏽👍🏽😀ab👍🏽c😀ab😀👍🏽😀😀cabcabc👍🏽cab😀ab👍🏽😀👍🏽👍🏽👍🏽c😀ccc😀cab😀ababc😀👍🏽👍🏽😀👍🏽👍🏽👍🏽cab😀😀ab👍🏽👍🏽abcab👍🏽cc👍🏽👍🏽ccc👍🏽ccc👍🏽ab👍🏽cab👍🏽ab👍🏽😀👍🏽c👍🏽c😀😀ab😀👍🏽ababab😀cabcabc👍🏽ababab😀cccab 😀cccab👍🏽👍🏽👍🏽😀ab👍🏽😀👍🏽😀abab😀ccab😀😀abc👍🏽cabab😀cab👍🏽cabab😀👍🏽ab👍🏽c😀😀😀👍🏽😀ab👍🏽cababcab😀cc👍🏽cccab👍🏽ab😀cab😀ab👍🏽😀cab😀👍🏽c😀👍🏽😀👍🏽😀👍🏽👍🏽👍🏽ab😀😀ab👍🏽😀👍🏽ab👍🏽cc😀😀👍🏽abab😀👍🏽cababab👍🏽😀c👍🏽abcab👍🏽ab😀abab😀cc😀👍🏽😀ab👍🏽ab👍🏽cabcccab👍🏽👍🏽👍🏽😀👍🏽c👍🏽👍🏽c😀ccc👍🏽ab😀abab👍🏽ab😀cc👍🏽👍🏽cab👍🏽c😀ab👍🏽😀ab😀👍🏽😀ab👍🏽c😀👍🏽c😀👍🏽👍🏽ab👍🏽👍🏽cc😀👍🏽abcab👍🏽👍🏽abc👍🏽ccc😀👍🏽c👍🏽ccccabccabab👍🏽c👍🏽👍🏽😀ccab😀c👍🏽😀c👍🏽👍🏽ab😀👍🏽👍🏽ab👍🏽abc👍🏽👍🏽cab👍🏽😀c👍🏽😀👍🏽😀abc👍🏽c👍🏽👍🏽😀😀ab😀c👍🏽ab😀😀abc😀abccc😀cababab😀👍🏽👍🏽😀👍🏽😀😀cab😀cc😀👍🏽👍🏽👍🏽😀😀c😀cab😀😀👍🏽ab😀😀😀abc👍🏽😀abab👍🏽ababab👍🏽👍🏽ab😀👍🏽😀👍🏽👍🏽ab😀😀😀ab😀👍🏽c👍🏽ab😀👍🏽😀😀c👍🏽cc😀abc😀😀abc😀c😀😀👍🏽👍🏽abcc😀😀😀abab👍🏽ab😀cc👍🏽abcc👍🏽😀😀ab😀ccab👍🏽👍🏽👍🏽😀😀abcab😀😀ab😀c👍🏽c👍🏽👍🏽👍🏽ab👍🏽cc👍🏽😀👍🏽😀😀👍🏽😀ab👍🏽cabc👍🏽😀c😀cab👍🏽ccabcab👍🏽abcab👍🏽😀👍🏽😀c👍🏽😀👍🏽👍🏽👍🏽ababc👍🏽abc👍🏽😀ab😀👍🏽ababab😀abab👍🏽😀👍🏽👍🏽ab👍🏽😀😀😀👍🏽😀cab😀👍🏽👍🏽c😀👍🏽😀cababc👍🏽abc😀👍🏽👍🏽abcab👍🏽ababab😀cabab👍🏽😀ab😀😀👍🏽👍🏽😀👍🏽cabab😀😀abab😀ababc😀c👍🏽😀ab👍🏽😀ab😀cab👍🏽👍🏽😀abcabab😀👍🏽cc😀c👍🏽👍🏽cabab👍🏽c😀cabab👍🏽abc👍🏽👍🏽ab 👍🏽c😀abccab😀👍🏽ab👍🏽ab😀cc😀cab👍🏽cab😀👍🏽👍🏽ab😀👍🏽cab😀abc👍🏽cabcc👍🏽c😀abab😀👍🏽😀👍🏽abccccabc👍🏽😀abab😀c👍🏽c😀ccabcab😀c😀cabab👍🏽👍🏽😀ab👍🏽cabc😀abc😀👍🏽cabababab👍🏽c👍🏽👍🏽👍🏽ab😀cc👍🏽ccabc👍🏽😀cabccab😀👍🏽😀😀😀👍🏽😀ab👍🏽👍🏽ab👍🏽c👍🏽😀👍🏽cab😀ab😀cabc👍🏽ab😀cc👍🏽👍🏽😀👍🏽😀ababab👍🏽c👍🏽👍🏽cabcc👍🏽👍🏽😀👍🏽ababcc👍🏽👍🏽c👍🏽c😀c👍🏽👍🏽😀ababcc😀😀cabcabab👍🏽👍🏽👍🏽👍🏽ab😀abab👍🏽ab👍🏽👍🏽😀👍🏽abc😀👍🏽😀cabccab👍🏽ab😀👍🏽ab😀👍🏽cc👍🏽abab👍🏽",
        next: "👍🏽abc👍🏽😀ab😀👍🏽ababab😀abab👍🏽😀👍🏽👍🏽ab👍🏽😀😀😀👍🏽😀cab😀👍🏽👍🏽c😀👍🏽😀cababc👍🏽abc😀👍🏽👍🏽abcab👍🏽ababab😀cabab👍🏽😀ab😀😀👍🏽👍🏽😀👍🏽cabab😀😀abab😀ababc😀c👍🏽😀ab👍🏽😀ab😀cab👍🏽👍🏽😀abcabab😀👍🏽cc😀c👍🏽👍🏽cabab👍🏽c😀cabab👍🏽abc👍🏽👍🏽ab 👍🏽c😀abccab😀👍🏽ab👍🏽ab😀cc😀cab👍🏽cab😀👍🏽👍🏽ab😀👍🏽cab😀abc👍🏽cabcc👍🏽c😀abab😀👍🏽😀👍🏽abccccabc👍🏽😀abab😀c👍🏽c😀ccabcab😀c😀cabab👍🏽👍🏽😀ab👍🏽cabc😀abc😀👍🏽cabababab👍🏽c👍🏽👍🏽👍🏽ab😀cc👍🏽ccabc👍🏽😀cabccab😀👍🏽😀😀😀👍🏽😀ab👍🏽👍🏽ab👍🏽c👍🏽😀👍🏽cab😀ab😀cabc👍🏽ab😀cc👍🏽👍🏽😀👍🏽😀ababab👍🏽c👍🏽👍🏽cabcc👍🏽👍🏽😀👍🏽ababcc👍🏽👍🏽c👍🏽c😀c👍🏽👍🏽😀ababcc😀😀cabcabab👍🏽👍🏽👍🏽👍🏽ab😀abab👍🏽ab👍🏽👍🏽😀👍🏽abc😀👍🏽😀cabccab👍🏽ab😀👍🏽ab😀👍🏽cc👍🏽abab👍🏽👍🏽abcabcc👍🏽😀😀c😀😀ab👍🏽ccab👍🏽ccab😀abab😀ababc😀😀cab👍🏽😀👍🏽👍🏽👍🏽👍🏽c👍🏽abcabc👍🏽ab👍🏽abccabc😀ab😀😀cc👍🏽c👍🏽ab😀c👍🏽👍🏽abcc😀ccc😀c👍🏽ab😀👍🏽ab😀c😀😀😀ccab😀😀👍🏽😀👍🏽😀abc👍🏽abc😀😀👍🏽👍🏽abab😀👍🏽👍🏽cc😀👍🏽ab👍🏽c😀ab👍🏽c😀😀👍🏽c😀😀😀abc😀😀😀😀c😀👍🏽😀abccabc😀cabab👍🏽ab👍🏽😀👍🏽ab😀😀😀abab👍🏽c😀abc😀👍🏽👍🏽ab😀😀👍🏽ab😀😀👍🏽😀abcabababc👍🏽cc😀abab👍🏽abab😀👍🏽👍🏽abc😀😀👍🏽😀cabab👍🏽😀👍🏽😀abc😀ab😀👍🏽👍🏽👍🏽😀abcc😀👍🏽cabcc😀😀ab👍🏽😀👍🏽👍🏽c😀abc😀👍🏽abc👍🏽ab😀c👍🏽👍🏽😀👍🏽👍🏽abab👍🏽c👍🏽ababc😀ab👍🏽👍🏽abc👍🏽😀cababc👍🏽👍🏽abab😀👍🏽😀abc👍🏽👍🏽😀👍🏽😀ccc😀👍🏽😀ab👍🏽cabc👍🏽cab😀👍🏽cccabc😀👍🏽cab👍🏽😀😀ab👍🏽😀👍🏽😀😀👍🏽😀ab👍🏽ab😀cc👍🏽😀👍🏽c👍🏽ab👍🏽abab😀abc😀👍🏽👍🏽👍🏽cab👍🏽cc😀😀abc😀cabab👍🏽abc👍🏽ab👍🏽c😀abccc😀c👍🏽ab👍🏽👍🏽😀😀😀😀ab👍🏽😀😀👍🏽ab😀😀👍🏽abc😀😀😀👍🏽👍🏽😀abab👍🏽👍🏽c😀 cabab👍🏽abc😀c👍🏽😀👍🏽c👍🏽😀ababab😀👍🏽cabc👍🏽c👍🏽cabab😀😀😀👍🏽👍🏽😀cab👍🏽👍🏽😀c👍🏽😀c👍🏽👍🏽cababcabab👍🏽😀👍🏽😀c👍🏽c😀cabccc👍🏽ab👍🏽ab😀c😀ab😀ababcc😀abccabab👍🏽abc👍🏽c👍🏽ab👍🏽c👍🏽ab😀cccab😀👍🏽abcabc😀😀😀c👍🏽👍🏽ab😀😀abcab👍🏽😀😀😀😀cab😀abab👍🏽ab😀cababab👍🏽cab👍🏽👍🏽😀😀😀abc😀👍🏽😀😀abcab👍🏽cab👍🏽😀👍🏽😀ab😀😀😀😀👍🏽c👍🏽👍🏽😀ab😀cab👍🏽ab👍🏽😀ababccab👍🏽ab👍🏽👍🏽👍🏽👍🏽😀c😀👍🏽ccabc👍🏽cabc😀👍🏽😀ab😀abcab😀ababab👍🏽abc👍🏽👍🏽ab😀😀😀👍🏽😀c😀😀😀😀c😀cab👍🏽ab👍🏽ab👍🏽cabab😀c👍🏽👍🏽c👍🏽ccab👍🏽ab😀cc👍🏽c😀ab👍🏽👍🏽👍🏽ababab👍🏽ababc👍🏽ab😀😀😀ab👍🏽ab😀abccc👍🏽😀c😀abab👍🏽👍🏽👍🏽ab😀c😀ab😀abcabcab👍🏽😀abc😀👍🏽ababab👍🏽👍🏽😀😀c😀👍🏽c👍🏽abcc👍🏽abc👍🏽😀cab😀c👍🏽👍🏽c😀ab😀ab😀ab😀c👍🏽cabcab👍🏽abababc😀cababab👍🏽ccab👍🏽😀c😀😀👍🏽😀cabab😀ccabcabcab😀c😀👍🏽ab😀😀abc👍🏽👍🏽ab👍🏽😀ababccabcabcc👍🏽😀😀ab😀👍🏽😀abab😀😀😀cab😀ab👍🏽c😀abc😀😀👍🏽abab😀👍🏽cc👍🏽c👍🏽😀👍🏽ab😀ccc😀😀ab👍🏽😀cc👍🏽abab👍🏽c😀😀a",
      },
    ];
    for (const pair of storedPairs) {
      expect(repeatedStart(pair.prev, pair.next)).toBe(pair.expectedOverlap);
      const joined = withoutOverlap([windowed(0, pair.prev), windowed(1, pair.next)])
        .map((passage) => passage.text)
        .join("");
      expect(joined).toBe(pair.prev + pair.next.slice(pair.expectedOverlap));
    }
  });

  test("records the pre-existing main quirk of a lone low surrogate as the 501st unit of a 501-unit word", () => {
    const word501 = `${"a".repeat(500)}\uDF0A`;
    const line = `${word501} `.repeat(18).trim();
    const built = buildPassages([{ page: null, text: line }]);
    expect(built.length).toBeGreaterThan(1);
    const first = built[0];
    const second = built[1];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (!first || !second) return;
    // Both main and this branch step past the 501st-unit lone low surrogate, so the stored boundary
    // repeats on main and here alike (no drop, no crash).
    expect(repeatedStart(first.text, second.text)).toBe(0);
  });

  // protects=workbook ingest computes each Passage's ownKeywords from exact sheet-scoped textRanges offsets rather than repeatedStart across a flat Passage list (#3989); fails_when=a second sheet opening with rows that match the end of the first sheet loses those opening rows from its ownKeywords
  test("does not trim repeated opening rows across workbook sheet boundaries during ingest", async () => {
    const pad = "word ".repeat(65).trim();
    const paddingRows: [string, string][] = Array.from({ length: 3 }, (_, i) => [
      `Row-${i + 1}`,
      `${pad} padding-${i + 1}`,
    ]);
    const sharedRows: [string, string][] = [
      ["SharedAlpha", `sharedalpha ${"alpha ".repeat(44).trim()}`],
      ["SharedBeta", `sharedbeta ${"beta ".repeat(44).trim()}`],
    ];
    const bytes = xlsxOf([
      { name: "Sheet1", rows: [...paddingRows, ...sharedRows] },
      {
        name: "Sheet2",
        rows: [...sharedRows, ["Sheet2Only", `sheet2only ${"delta ".repeat(85).trim()}`]],
      },
    ]);
    const dir = await createSourceFolder();
    const path = join(dir, "workbook.xlsx");
    await writeFile(path, bytes);
    const result = await runJob({
      task: "process",
      documentId: "wb-1",
      kind: "xlsx",
      file: path,
    });
    expect(result.outcome).toBe("ready");
    if (result.outcome !== "ready") return;
    const sheet2First = result.passages.find((p) => p.text.includes("Sheet2Only"));
    expect(sheet2First).toBeDefined();
    if (!sheet2First) return;
    // Sheet2's first Passage is the start of its own sheet run, so none of its text is overlap.
    expect(sheet2First.ownKeywords).toBe(sheet2First.keywords);
    expect(sheet2First.ownKeywords).toContain("sharedalpha");
  });
});

/** A Passage of one Document as reading gives it. */
function windowed(position: number, text: string): WindowedPassage {
  return {
    passageId: `p${position}`,
    documentId: "d",
    documentName: "Report",
    documentKind: "markdown",
    contentHash: "v1",
    pageFrom: null,
    pageTo: null,
    position,
    seq: position,
    windowFrom: position,
    windowTo: position,
    text,
  };
}

/** Lines of every kind that repeat each other, in an order a seed fixes. */
function mixedText(seed: number): string {
  let state = seed;
  const next = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const kinds = [
    () => "Yes.",
    () => "  indented line that repeats",
    () => `Line ${Math.floor(next() * 5)}: the harbour office counted the sailings.`,
    () => "word ".repeat(450 + Math.floor(next() * 300)),
    () => "注意力机制。".repeat(20 + Math.floor(next() * 120)),
    () => "",
  ];
  return Array.from({ length: 400 }, () => kinds[Math.floor(next() * kinds.length)]?.() ?? "").join(
    "\n",
  );
}

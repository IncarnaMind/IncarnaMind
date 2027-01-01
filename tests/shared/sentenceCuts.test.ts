/** What an earlier check left on sentences cut the way checks did before #5013 stays on its words. */
import { describe, expect, test } from "vitest";
import { resultsInText } from "../../src/shared/claimSentences";
import { projectInlineText } from "../../src/shared/inlineText";
import { blockLineKey, sentenceKey } from "../../src/shared/mindCheck";
import { sentenceSpansWith, sentencesAt } from "../../src/shared/sentenceCuts";
import { citationSignOffBasis, signOffShown } from "../../src/shared/signOffs";
import { recutKeysOf, withRecuts } from "../../src/shared/skippedRecuts";

const NAMES = "It opened in May. A. Smith and B. Jones own 40% each. The U.S. Government paid.";
const WHOLE = [
  "It opened in May.",
  "A. Smith and B. Jones own 40% each.",
  "The U.S. Government paid.",
];

/** A result on `words`, which it judged as `judged`. */
const on = (text: string, words: string, judged = words) => {
  const from = text.indexOf(words);
  return { from, to: from + words.length, text: judged };
};
const cut = (text: string, results: { from: number; to: number; text?: string }[]) =>
  sentenceSpansWith(text, results).map(({ from, to }) => text.slice(from, to).trim());

describe("sentences with an earlier check's results", () => {
  test("a stretch stays cut as its result left it, and the rest is cut whole", () => {
    expect(cut(NAMES, [])).toEqual(WHOLE);
    expect(cut(NAMES, [on(NAMES, "Jones own 40% each.")])).toEqual([
      WHOLE[0],
      "A.",
      "Smith and B.",
      "Jones own 40% each.",
      WHOLE[2],
    ]);
  });

  test("a result on the whole sentence, or on words since edited, keeps no cut", () => {
    expect(
      cut(
        NAMES,
        WHOLE.map((words) => on(NAMES, words)),
      ),
    ).toEqual(WHOLE);
    expect(cut(NAMES, [on(NAMES, "Jones own 40% each.", "Jones own 30% each.")])).toEqual(WHOLE);
  });

  test("two sentences once read as one keep the one result they had", () => {
    const text = "It was bought by Harbour Inc. The company then closed.";
    expect(cut(text, [])).toHaveLength(2);
    expect(cut(text, [on(text, text)])).toEqual([text]);
  });
});

// protects=what an earlier check said of a sentence, and of the source's name it asked about on its own, stays where it was (#5028); fails_when=a checked sentence asks for a new check because a source is named after it
test.each([
  ["The ferry ran on 341 days. ", "(City News)"],
  ["全年运营341天。（", "海港日报）"],
])("%s keeps its result beside its source's name", (said, source) => {
  const text = `${said}${source}`;
  const each = [said.trim(), source];
  expect(cut(text, [])).toEqual([text]);
  expect(cut(text, [on(text, said.trim())])).toEqual(each);
  expect(
    cut(
      text,
      each.map((words) => on(text, words)),
    ),
  ).toEqual(each);
});

test("a result that starts with a character of two code units keeps its first", () => {
  const text = "收入增长。𠮷野家开业。";
  const pieces = projectInlineText([{ kind: "text", text, from: 1, to: 1 + text.length }]);
  const first = { from: 1, to: 6 };
  const second = { from: 6, to: 1 + text.length };
  expect(resultsInText(pieces, [first, second])).toEqual([
    { from: 0, to: 5 },
    { from: 5, to: text.length },
  ]);
});

describe("a line a check left out", () => {
  const recuts = (blockId: string, text: string) => [{ blockId, keys: () => recutKeysOf(text) }];
  const text = "J. K. Rowling opened the pier.";
  const half = sentenceKey("Rowling opened the pier.");
  const whole = sentenceKey(text);

  test("stays left out whole once each piece asked about was", () => {
    expect(withRecuts(new Set([half]), recuts("b1", text)).has(whole)).toBe(true);
    const both = "A. Smith and B. Jones own 40% each.";
    const one = new Set([sentenceKey("Jones own 40% each.")]);
    expect(withRecuts(one, recuts("b1", both))).toEqual(one);
  });

  test("left out with its Block stays so in that Block alone", () => {
    const skipped = withRecuts(new Set([blockLineKey("b1", half)]), [
      ...recuts("b1", text),
      ...recuts("b2", text),
    ]);
    expect(skipped).toEqual(new Set([blockLineKey("b1", half), blockLineKey("b1", whole)]));
  });

  test("a newer check must also have left out the short pieces", () => {
    const keys = [{ blockId: "b1", keys: () => recutKeysOf(text, true) }];
    expect(withRecuts(new Set([half]), keys).has(whole)).toBe(false);
    expect(withRecuts(new Set([sentenceKey("J."), sentenceKey("K."), half]), keys).has(whole)).toBe(
      true,
    );
  });
});

test("a person's own check stands on the sentence as it was cut when they made it", () => {
  const cited = { documentId: "d1", contentHash: "h1", quote: "40% each" };
  const readings = sentencesAt(NAMES, NAMES.indexOf("40%"));
  expect(readings.map((each) => each.trim())).toEqual([WHOLE[1], "Jones own 40% each."]);
  const shown = (sentence: string) =>
    signOffShown(
      {
        id: "s1",
        target: { kind: "citation", id: "c1" },
        at: "2026-12-01T09:00:00.000Z",
        contentHash: citationSignOffBasis(sentence, cited),
        deletedAt: null,
      },
      readings.map((each) => citationSignOffBasis(each, cited)),
      [cited],
      null,
    ).state;
  expect(shown("Jones own 40% each.")).toBe("checked");
  expect(shown(WHOLE[1] ?? "")).toBe("checked");
  expect(shown("Jones own 30% each.")).toBe("changed");
});

test("a person's own check stands on the line of a wrapped sentence it was made on", () => {
  const text =
    "The harbour opened its second pier in May 2024 after two years of\nwork, and the city paid for all of it.";
  const cited = { documentId: "d1", contentHash: "h1", quote: "the city paid" };
  const bases = sentencesAt(text, text.indexOf("city")).map((each) =>
    citationSignOffBasis(each, cited),
  );
  expect(bases).toEqual([
    citationSignOffBasis(text.replace("\n", " "), cited),
    citationSignOffBasis("work, and the city paid for all of it.", cited),
  ]);
});

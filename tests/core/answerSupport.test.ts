import { describe, expect, test } from "vitest";
import { citedSentences } from "../../src/shared/citedSentences";

/**
 * An Answer in the assistant shows a found Citation's green check only on a sentence its quote
 * supports (#2311): each sentence with a Citation is checked as Check this Note checks it once
 * the Answer ends, and its Citations wait as checking until then. The two cases are the walk's: a Chinese sentence that read "installed" as
 * already installed, and "dated 2026" under a quote of the Document's title.
 */


















describe("the sentences of an Answer its check reads", () => {
  test("a table's row and a sentence with a Calculated figure are told apart from an ordinary cited sentence", () => {
    const text = [
      "The library opened in 1968[^1]. 图书馆于 1968 年开放[^2]。",
      "",
      "| Quarter | Revenue |",
      "|:--|--:|",
      "| Q1 | Revenue was 289.4 [^3] |",
      "",
      "Revenue grew [=1] in 2025[^4].",
    ].join("\n");

    const found = citedSentences(text, [{ marker: 1, shown: "20.4%" }]);

    expect(
      found.map(({ sentence, markers, calculated, inTable }) => [
        sentence,
        markers,
        calculated,
        inTable,
      ]),
    ).toEqual([
      ["The library opened in 1968.", [1], false, false],
      ["图书馆于 1968 年开放。", [2], false, false],
      ["Q1 Revenue was 289.4", [3], false, true],
      ["Revenue grew 20.4% in 2025.", [4], true, false],
    ]);
  });

});

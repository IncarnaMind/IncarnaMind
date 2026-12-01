import { describe, expect, it } from "vitest";
import { matchable } from "../../src/core/agents/phraseMatches";
import { normaliseText } from "../../src/shared/text";

const PIECES = [
  "inter",
  "national",
  "Ann",
  "7",
  "4,200",
  "79.6",
  "-",
  "`",
  "'",
  '"',
  "\u0000",
  "\u0001",
  "\u007f",
  " ",
  "  ",
  "\n",
  "\t",
  "\r\n",
  "\v",
  ".",
  "２０２５",
  "é",
  "-\n",
  "don`t",
];

describe("Text as a phrase search matches it", () => {
  // protects=a phrase search reads each Passage as the one normaliser reads it, plain ASCII text taken without it included (#3970); fails_when=a word normalising joins or changes, at a line-end hyphen, a backtick, a NUL or a full-width figure, or a run of white space, is read otherwise
  it("is the normalised text, plain text included", () => {
    let seed = 1;
    const next = () => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed / 2_147_483_647;
    };
    const texts = [
      "inter-\nnational",
      "the inter- \t\r\n national office",
      "COVID-\n19",
      "don`t",
      "Ann\u0000Lee",
      "carried ２０２５ passengers",
      "  The Gate\n\n  closed.  ",
      ...Array.from({ length: 3_000 }, () =>
        Array.from(
          { length: 1 + Math.floor(next() * 12) },
          () => PIECES[Math.floor(next() * PIECES.length)] ?? "",
        ).join(""),
      ),
    ];
    for (const text of texts) {
      expect(matchable(text), JSON.stringify(text)).toBe(normaliseText(text).toLowerCase());
    }
  });
});

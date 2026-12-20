/**
 * Structured output's one request for exact quotes (src/core/answers/quoteRetry.ts):
 * a small local model whose quotes the check doesn't find is asked for them
 * once more, and a new quote counts only when the check finds it. Against a
 * stub of Ollama's API, and, for a cloud model, a scripted one.
 */
import { describe, expect, test } from "vitest";
import { estimateTokens } from "../../src/core/answers/context";
import { markedSentence } from "../../src/core/answers/markerPlacement";
import { nearestExcerpt, parseCorrections } from "../../src/core/answers/quoteRetry";
import { translate } from "../../src/shared/i18n";
import {
  
  
  
  
  
  
  TIDES,
} from "../helpers/localModels";

const SPRING = "Spring tides happen at new moon and at full moon";
const NEAP = "Neap tides happen at the quarter moons";










describe("What the request shows of an Answer and a Passage", () => {
  test("the sentence a marker is on, without markers; a marker after a full stop is the sentence before's", () => {
    const answer =
      "Spring tides come at full moon [^1]. Neap tides are smaller. [^2]\n\n潮汐每天两次[^3]。";
    expect(markedSentence(answer, 1)).toBe("Spring tides come at full moon.");
    expect(markedSentence(answer, 2)).toBe("Neap tides are smaller.");
    expect(markedSentence(answer, 3)).toBe("潮汐每天两次。");
    expect(markedSentence(answer, 4)).toBeNull();
  });

  test("a long Passage gives the part nearest the quote, grown around it while it fits", () => {
    const filler = (n: number) => `Unrelated line number ${n} about something else entirely.\n`;
    const text = [
      ...Array.from({ length: 20 }, (_, n) => filler(n)),
      `${SPRING}, when the Sun and the Moon pull in line.\n`,
      `${NEAP}.\n`,
      ...Array.from({ length: 20 }, (_, n) => filler(n + 20)),
    ].join("");
    const excerpt = nearestExcerpt(
      text,
      "Spring tides come at new and full moon",
      "",
      60,
      estimateTokens,
    );

    expect(estimateTokens(excerpt)).toBeLessThanOrEqual(60);
    expect(excerpt).toContain(SPRING);
    expect(excerpt).not.toContain("number 0 ");
    // A Passage that fits is given whole.
    expect(nearestExcerpt(TIDES, "anything", "", 1_000, estimateTokens)).toBe(TIDES);
  });

  test("the reply's quotes are read by marker, whatever form the marker takes", () => {
    expect(
      parseCorrections({
        quotes: [
          { marker: 1, quote: " Spring tides " },
          { marker: "[^2]", quote: "" },
          { marker: 3 },
          "not a record",
        ],
      }),
    ).toEqual(
      new Map([
        [1, "Spring tides"],
        [2, ""],
      ]),
    );
    expect(parseCorrections(undefined).size).toBe(0);
  });

  test("the phase is said in English and in Chinese", () => {
    expect(translate("en", "answer.phase.checking-quotes")).toBe("Checking quotes…");
    expect(translate("zh-CN", "answer.phase.checking-quotes")).toBe("正在核对引文…");
  });
});


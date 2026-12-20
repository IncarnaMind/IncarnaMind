import { describe, expect, test } from "vitest";
import { estimateTokens } from "../../src/core/answers/context";
import { skimWithin } from "../../src/core/answers/documentText";
import type { WindowedPassage } from "../../src/core/documents/search";

/**
 * A summary of each Document reads a long one from all its parts (#894): its opening and
 * Passages spread over the rest, given up front, so a 10-K isn't summarised from whichever part a
 * search happened to return. Through the core as the assistant asks, with a scripted model.
 */

const passage = (seq: number, text: string): WindowedPassage =>
  ({
    seq,
    passageId: `p${seq}`,
    documentId: "d",
    documentName: "Filing",
    documentKind: "markdown",
    contentHash: "h",
    pageFrom: null,
    pageTo: null,
    position: seq,
    windowFrom: seq,
    windowTo: seq,
    text,
  }) as unknown as WindowedPassage;

const words = (count: number, word: string) => Array.from({ length: count }, () => word).join(" ");

describe("A long Document's skim", () => {
  // protects=a Document that fits is read whole; fails_when=part of it is left out; no_claim=none beyond protects.
  test("a short one is read whole", () => {
    const all = [passage(0, "One."), passage(1, "Two."), passage(2, "Three.")];
    expect(skimWithin(all, 1_000)).toEqual(all);
  });

  // protects=a long one is read from its opening and from across the rest, in reading order, moved to the Passages that start its parts, within its room; fails_when=it takes only the opening, or runs over its room; no_claim=how many Passages a model needs.
  test("a long one is read from its opening and every part, within its room", () => {
    const all = Array.from({ length: 40 }, (_, at) =>
      passage(
        at,
        at % 10 === 1 ? `Item ${at}. Part\n${words(90, "detail")}` : words(100, `filler${at}`),
      ),
    );
    const skim = skimWithin(all, 1_200);
    const seqs = skim.map((each) => each.seq);
    expect(seqs[0]).toBe(0);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(seqs).toEqual(expect.arrayContaining([11, 21, 31]));
    const tokens = skim.reduce((sum, each) => sum + estimateTokens(each.text), 0);
    expect(tokens).toBeLessThanOrEqual(1_200);
  });
});








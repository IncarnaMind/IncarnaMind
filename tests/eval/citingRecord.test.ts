import { describe, expect, test } from "vitest";
import {  } from "../../eval/everyday/asking";
import {  countCiting } from "../../eval/lib/citingCount";
import { type CitingRecord,  } from "../../eval/lib/citingRecord";









describe("The count over run files", () => {

  // protects=Answers with a marker that has no record add up to asked and not asked: a marker that just went, with no request, is not asked, whatever else is cited; fails_when=it counts as asked; no_claim=why no request went out.
  test("an Answer whose marker just went, with no request, isn't counted as asked", () => {
    const citing = (
      asked: CitingRecord["asked"],
      from: CitingRecord["citations"][number]["from"] | null,
    ): CitingRecord => ({
      written: ["Hosting stays in Europe [^1]."],
      passages: [],
      records: [],
      unrecorded: [1],
      asked,
      citations: from
        ? [
            {
              marker: 1,
              document: "Hosting terms",
              quote: "Kept in Frankfurt.",
              from,
              check: "found",
              checkReason: null,
              judged: true,
            },
          ]
        : [],
    });
    const answers = [
      citing(null, null),
      citing(null, "check"),
      citing({ answer: "Hosting stays in Europe [^1].", given: [], failed: true }, null),
    ].map((each) => ({ model: "anthropic/claude-haiku-5-5", language: "en", citing: each }));
    expect(countCiting(answers)).toEqual([
      expect.objectContaining({
        unrecorded: 3,
        asked: 1,
        askedFailed: 1,
        askedGiven: 0,
        askedNone: 0,
        neither: 2,
      }),
    ]);
  });
});



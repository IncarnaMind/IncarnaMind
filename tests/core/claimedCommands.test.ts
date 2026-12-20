import { describe, expect, test } from "vitest";
import { CLAIM_CHECK_INSTRUCTIONS } from "../../src/core/answers/claimedChanges";

/**
 * A reply that says it did something in the app that no call did (#2407): the check of what a
 * reply claims reads it against the record of what each call did (ran, refused, failed, not
 * allowed, or never made), asks the model once with that record, and a reply that still says it
 * keeps a line under it. What only the User changes is named on that line, so "I've turned on
 * Local mode" never reads as done. The assistant's calls and replies are scripted, and so is the
 * judge, which here flags a claim only by its sentence; what a real judge makes of a reply is for
 * the live probes (tests/live/claimedCommands.live.test.ts).
 */















describe("A reply that says it changed what only the User changes (#2407)", {
  timeout: 60_000,
}, () => {



  // protects=the claim check is told a card-pointing or completion sentence is about the record, not another action (#2252); fails_when=either clause is dropped; no_claim=the judge's verdicts.
  test("the claim check's instructions excuse pointing at the card and a completion sentence", () => {
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("points to the card under the reply");
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("says the request is done or complete");
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("other things stayed as they were");
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("Undo puts a change back");
    // The line is shared with #2470's Chinese denials and the app's own marks.
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("没有, 未, 没能, 无法 or 尚未 before a verb");
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("「已在笔记中标出」");
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain(
      "were marked, flagged, noted, not supported, not confirmed or couldn't be checked, in whatever words, is about check_marks",
    );
  });
});





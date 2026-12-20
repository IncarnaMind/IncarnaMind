import { describe, expect, test } from "vitest";
import { CLAIM_CHECK_INSTRUCTIONS } from "../../src/core/answers/claimedChanges";

/**
 * A summary the assistant wrote into the empty Note in front, which the window applied, then made
 * longer: the change log read by the claim check must back the reply's claim (#1559).
 */





describe("A claim about its own summary made longer", { timeout: 30_000 }, () => {
  // protects=the judge is told, in Chinese, that a sentence saying a change was not confirmed or
  // did not take effect claims nothing, and that the app's own marks in the Note are not a change;
  // fails_when=those rules are dropped from the instructions.
  test("the judge is told what a Chinese denial and an app mark are", () => {
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("没能, 无法 or 尚未");
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("已在笔记中标出");
  });




});

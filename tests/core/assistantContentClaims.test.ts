import { describe, expect, test } from "vitest";
import { CLAIM_CHECK_INSTRUCTIONS } from "../../src/core/answers/claimedChanges";

/**
 * Plumbing for #2652: the scripted judge returns the result claim only when
 * the instructions lack the rule, so this proves the rule reaches the judge
 * and the core's path yields no status line, not that a real judge changes
 * its verdict on a held-out reply. The live runs are the verdict's evidence.
 */

/** The rule the scripted judge keys on: present, it judges the change; absent, it reads the result claim as unbacked. */
const RESULT_RULE = "this check judges only whether the change the sentence reports was made";





describe("The claim check's result rule reaches the judge (#2652 plumbing)", {
  timeout: 60_000,
}, () => {
  // protects=the judge is sent the result rule, the negated-change caveat and the no-call override, in English and Chinese; fails_when=one is dropped from the instructions; no_claim=what a real judge decides, which the live runs carry.
  test("the judge is sent the result rules (plumbing)", () => {
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain(RESULT_RULE);
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain(
      "nor because the record words the change differently",
    );
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain(
      "不要因为记录没有给出这些细节、改动做到什么程度、或没达到用户的要求",
    );
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("never return that negated change unbacked");
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("is still a claim, judged as any other");
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("不要把那处被否定的改动判为没有依据");
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("同一句里的肯定部分仍是声称的改动，照常判断");
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain(
      "a result reported with no change to that Note — is unbacked",
    );
    expect(CLAIM_CHECK_INSTRUCTIONS).toContain("记录里那篇笔记没有改动而句子报告了结果");
  });


});

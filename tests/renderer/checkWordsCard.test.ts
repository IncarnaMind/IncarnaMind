import { describe, expect, test, vi } from "vitest";
import type { ClaimCheckAttributes } from "../../src/core";

vi.mock("../../src/renderer/src/editor/ClaimPartRows", () => ({ partReason: () => null }));

import { claimCardProblem } from "../../src/renderer/src/editor/claimCardProblem";
import { translate } from "../../src/shared/i18n";
import { onlyOwnWorkings } from "../../src/shared/ownWorkings";

function makeCheck(overrides: Partial<ClaimCheckAttributes> = {}): ClaimCheckAttributes {
  return {
    id: "c1",
    request: "r1",
    action: "check-against-documents",
    text: "Gross margin in Europe was 18.4% and in North America was 21.0%.",
    state: "unsupported",
    scope: { folderId: null, widened: false },
    evidence: null,
    says: null,
    calculation: null,
    unsupported: null,
    excluded: [],
    citedCaseUnchecked: false,
    citedCaseFound: false,
    versions: [{ documentId: "d1", contentHash: "h1" }],
    checkedAt: "2026-10-01T00:00:00.000Z",
    providerId: "scripted",
    modelId: "scripted",
    reason: null,
    detail: null,
    ...overrides,
  };
}

describe("claimCardProblem with own-workings and needs-recheck", () => {
  test.each(["partly-supported", "overstated"] as const)(
    "keeps %s explanation on the card even when search also excluded a Not cited file",
    (word) => {
      const check = makeCheck({
        unsupported: {
          word,
          reason: "The Document supports Europe only.",
          covered: null,
          uncovered: null,
          found: true,
          quoted: {
            passageId: "p1",
            documentId: "d1",
            documentName: "Annual Report",
            contentHash: "h1",
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote: "Gross margin in Europe was 18.4%.",
            check: "found",
            checkReason: null,
          },
        },
        excluded: [{ documentId: "dOwn", documentName: "Working Notes", reason: "own-workings" }],
      });
      const shown = { state: "unsupported" as const };
      expect(onlyOwnWorkings(shown, check)).toBe(false);
      const problem = claimCardProblem({
        t: (key, params) => translate("en", key, params),
        language: "en",
        check,
        state: "unsupported",
        reason: null,
        lineAction: false,
        sentenceStopped: false,
        partsShown: false,
        soleRow: null,
        stale: false,
        lookedIn: "All Documents",
        pickRead: null,
        replacedExplanation: null,
        ownView: false,
        differs: false,
        fixes: false,
        covers: null,
        unconfirmed: null,
        ownWorkings: onlyOwnWorkings(shown, check),
        decisionMissing: false,
        nothingFound: false,
      });
      expect(problem?.text).toBe("The Document supports Europe only.");
    },
  );

  test("needs-recheck shows the re-check reason and never the stale old explanation", () => {
    const check = makeCheck({
      state: "contradicted",
      says: "Stale old contradiction explanation.",
    });
    const problem = claimCardProblem({
      t: (key, params) => translate("en", key, params),
      language: "en",
      check,
      state: "needs-recheck",
      reason: translate("en", "claim.recheck.new-version"),
      lineAction: false,
      sentenceStopped: false,
      partsShown: false,
      soleRow: null,
      stale: true,
      lookedIn: "All Documents",
      pickRead: null,
      replacedExplanation: null,
      ownView: false,
      differs: false,
      fixes: false,
      covers: null,
      unconfirmed: null,
      ownWorkings: false,
      decisionMissing: false,
      nothingFound: false,
    });
    expect(problem?.text).toBe("A Document it was checked against has a new version.");
    expect(problem?.text).not.toContain("Stale old");
  });
});

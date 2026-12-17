import { describe, expect, test } from "vitest";
import type { CitationAttributes, ClaimCheckAttributes } from "../../src/core/api";
import { withPageChecked, withPageConfirmed } from "../../src/shared/scanConfirmed";

const scanned = (passageId: string, quote: string, word: string): CitationAttributes => ({
  passageId,
  documentId: "doc-scan",
  documentName: "Utility bill",
  contentHash: "hash-scan",
  pageFrom: 1,
  pageTo: 1,
  location: { kind: "page", from: 1, to: 1 },
  quote,
  check: "cant-check",
  checkReason: "unsure-word",
  unsure: [word],
});

const charges = scanned("p-charges", "Q3 water charges were £2.4 million.", "£2.4");
const depots = scanned("p-depots", "Charges cover 14 depots.", "14");

const held: ClaimCheckAttributes = {
  id: "check",
  request: "request",
  action: "check-against-documents",
  state: "not-checked",
  text: "Water charges for Q3 totalled £2.4 million across 14 depots.",
  evidence: charges,
  says: null,
  unsupported: null,
  calculation: null,
  reason: "unsure-word",
  detail: "£2.4",
  providerId: null,
  modelId: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [{ documentId: "doc-scan", contentHash: "hash-scan" }],
  excluded: [],
  checkedAt: "2026-12-13T00:00:00.000Z",
  given: { verdict: "supported", says: null, unsupported: null, calculation: null, found: [] },
  scanQuotes: [depots],
};

describe("a verdict resting on two quotes a scan was unsure of (#4346)", () => {
  // protects=with two unsure quotes and nothing found, the kept verdict shows only once the confirmed quotes hold every figure the sentence states; one confirmed quote short of that leaves it Not checked (#4346); fails_when=one press shows Supported while the other quote, holding a figure the sentence states, is unconfirmed
  test("shows once both are confirmed, not after one", () => {
    const one = withPageChecked(held, charges);
    expect(withPageConfirmed(one)).toMatchObject({ state: "not-checked", reason: "unsure-word" });
    const both = withPageChecked(one, depots);
    expect(withPageConfirmed(both)).toMatchObject({ state: "supported", evidence: charges });
  });

  // protects=when the one confirmed quote holds every figure of the sentence, the verdict shows without the other (#4346); fails_when=the hold asks for a confirm the figures don't need
  test("shows on one when it holds every figure", () => {
    const sentence = { ...held, text: "Water charges for Q3 totalled £2.4 million." };
    expect(withPageConfirmed(withPageChecked(sentence, charges)).state).toBe("supported");
  });
});

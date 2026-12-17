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
  // protects=with two unsure quotes and nothing found, the kept verdict shows only once both are confirmed; one confirmed leaves it Not checked (#4346); fails_when=one press shows Supported while the other quote is unconfirmed
  test("shows once both are confirmed, not after one", () => {
    const one = withPageChecked(held, charges);
    expect(withPageConfirmed(one)).toMatchObject({ state: "not-checked", reason: "unsure-word" });
    const both = withPageChecked(one, depots);
    expect(withPageConfirmed(both)).toMatchObject({ state: "supported", evidence: charges });
  });

  // protects=one confirmed quote never stands for another that still waits, even when its digits are the sentence's: the sign, unit or range end may be the word still unsure (#4346); fails_when=a confirmed +7.8 shows Supported for a -7.8 whose minus sign is the unsure word
  test("stays Not checked while another quote waits, whatever the first one's figures", () => {
    const sentence = { ...held, text: "Water charges for Q3 totalled £2.4 million." };
    expect(withPageConfirmed(withPageChecked(sentence, charges))).toMatchObject({
      state: "not-checked",
      reason: "unsure-word",
    });
    const plus = scanned("p-plus", "Margin moved +7.8 points.", "+7.8");
    const minus = scanned("p-minus", "Margin moved −7.8 points.", "−7.8");
    const signed = {
      ...held,
      text: "Margin moved −7.8 points.",
      evidence: plus,
      detail: "+7.8",
      scanQuotes: [minus],
    };
    expect(withPageConfirmed(withPageChecked(signed, plus)).state).toBe("not-checked");
    expect(withPageConfirmed(withPageChecked(withPageChecked(signed, plus), minus)).state).toBe(
      "supported",
    );
  });
});

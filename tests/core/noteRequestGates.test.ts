import { expect, test } from "vitest";
import { gateEditedRequest } from "../../src/core/agents/noteRequestGates";
import { quoteCheckAfterEdit } from "../../src/shared/fixRequest";

const original = { sentence: "The hidden value was 42.", verdict: "contradicted" as const };
const gates = {
  sentenceGateFor: () => [
    { ...original, sentence: "The hidden value was Kept inside its Folder." },
  ],
};
const check = { kind: "fix" as const, sentences: [original] };

test("keeps the User's instruction while replacing the carried sentence", () => {
  const safe = gateEditedRequest(
    gates,
    "pair",
    "note",
    `Please shorten: ${original.sentence}`,
    check,
  );
  expect(safe).toBe("Please shorten: The hidden value was Kept inside its Folder.");
  expect(gateEditedRequest(gates, "pair", "note", safe, check)).toBe(safe);
});

test("does not guess which copy was typed by the User", () => {
  expect(() =>
    gateEditedRequest(gates, "pair", "note", `${original.sentence} ${original.sentence}`, check),
  ).toThrow();
});

test("does not send a partially edited sentence whose hidden words cannot be located", () => {
  expect(() =>
    gateEditedRequest(gates, "pair", "note", "Please use the value 42.", check),
  ).toThrow();
});

test.each(["web-search", "update-citation"] as const)(
  "keeps sentence metadata for an edited %s request",
  (kind) => {
    const composed =
      kind === "web-search"
        ? { kind, sentence: original.sentence, language: "en" as const }
        : {
            kind,
            sentence: original.sentence,
            documentId: "open",
            documentName: "Open",
            newQuote: null,
            language: "en" as const,
          };
    const saved = quoteCheckAfterEdit({ composed });
    expect(
      gateEditedRequest(gates, "pair", "note", `Please search: ${original.sentence}`, saved),
    ).toBe("Please search: The hidden value was Kept inside its Folder.");
  },
);

test("inserts gated words literally when the sentence holds a replacement pattern", () => {
  const typed = { sentence: "$& reports 42.", verdict: "contradicted" as const };
  const safe = gateEditedRequest(
    { sentenceGateFor: () => [{ ...typed, sentence: "$& reports Kept inside its Folder." }] },
    "pair",
    "note",
    `Fix: ${typed.sentence}`,
    { kind: "fix", sentences: [typed] },
  );
  expect(safe).toBe("Fix: $& reports Kept inside its Folder.");
});

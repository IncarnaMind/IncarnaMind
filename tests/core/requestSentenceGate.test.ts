import { expect, test } from "vitest";
import { createFixSliceGate, redactFixText } from "../../src/core/agents/requestSentenceGate";
import type { KeptRequest } from "../../src/core/agents/requests";
import type { AskedSentence } from "../../src/core/api";

const sentence = {
  sentence: "A hidden value.",
  verdict: "contradicted" as const,
  checkId: "check",
};
const raw = `Before “${sentence.sentence}” after.`;
const start = raw.indexOf(sentence.sentence);
const make = (legacy: boolean): KeptRequest => ({
  id: "r",
  pairingId: "p",
  mindId: "m",
  title: "Note",
  sentences: [{ sentence: sentence.sentence, checkId: "check" }],
  createdAt: "",
  readAt: null,
  text: raw,
  named: legacy
    ? null
    : {
        open: [],
        folders: [],
        documents: [],
        fixQuotes: [{ kind: "sentence", start, end: start + sentence.sentence.length, sentence }],
      },
});
const gate = (asked: readonly AskedSentence[]) =>
  asked.map((each) => ({ ...each, sentence: "Kept inside" }));

test.each([false, true])("redacts a stored sentence, including legacy metadata (%s)", (legacy) => {
  const result = redactFixText(make(legacy), raw, gate);
  expect(result.text).toBe("Before “Kept inside” after.");
  expect(result.remaining).toHaveLength(1);
});

test("a continuation starting inside a replaced span does not repeat the label or reveal a suffix", () => {
  const slice = createFixSliceGate(make(false), raw, gate);
  expect(slice(start + 3, raw.length)).toBe("” after.");
  expect(slice(0, start + 3)).toBe("Before “Kept inside");
});

test("an unlocatable legacy sentence is not delivered", () => {
  expect(redactFixText(make(true), "The old format changed.", gate).text).toBe("");
});

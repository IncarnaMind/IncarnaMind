import { expect, test } from "vitest";
import * as Y from "yjs";
import { heldWhileRead } from "../../src/core/answers/checks/pagesReading";
import type { ClaimCheckResult, FigureCheckResult } from "../../src/core/api";
import { partWithResult, resultFromParts } from "../../src/shared/claimParts";
import { emptyFigureFinding } from "../../src/shared/figureChecks";
import { readFigures } from "../../src/shared/figures";

const SENTENCE = "The budget was $4 million.";

const unsupported: Exclude<ClaimCheckResult, { verdict: "not-checked" }> = {
  verdict: "unsupported",
  evidence: null,
  says: null,
  unsupported: { reason: "Not stated.", covered: null, uncovered: null },
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  versions: [],
  excluded: [],
};

function figureUnsupported(): FigureCheckResult {
  const reading = readFigures("$4 million", { language: "en" })[0];
  if (!reading) throw new Error("No figure read.");
  const from = SENTENCE.indexOf("$4");
  return {
    ...emptyFigureFinding({
      id: "budget",
      reading,
      calculated: null,
      locator: {
        kind: "text",
        from: { blockId: "block", offset: from },
        to: { blockId: "block", offset: from + "$4 million".length },
      },
    }),
    result: unsupported,
  };
}

function hold(result: ClaimCheckResult, doc: Y.Doc) {
  return heldWhileRead(
    result,
    { live: (ids) => ids.map((id) => ({ id, name: "Harbour plan" })) },
    {
      blocks: doc.getXmlFragment("content"),
      check: { id: "check", scope: { folderId: null, widened: false } },
      mindId: "mind",
      reading: () => ["harbour"],
      readable: () => true,
    },
    () => ({ check: { scope: { documentIds: null } } }),
  );
}

const waiting = { verdict: "not-checked", reason: "pages-reading", detail: "Harbour plan" };

// protects=a sentence whose figure no Passage backs, while a Document's scanned pages are read, is held Not checked yet in its figure, its part and itself (#3289); fails_when=the hold turns the part only, and the part's figure rebuilds it Unsupported; no_claim=the words, tested with the Check.
test("a figure no Passage backs yet is held with its sentence while pages are read", () => {
  const doc = new Y.Doc();
  const result = resultFromParts([
    partWithResult(
      { kind: "fact", span: { start: 0, end: SENTENCE.length } },
      { ...unsupported, figures: [figureUnsupported()], remainder: null },
    ),
  ]);
  expect(result.verdict).toBe("unsupported");

  const held = hold(result, doc);
  expect(held).toMatchObject(waiting);
  expect(held.parts?.[0]).toMatchObject(waiting);
  expect(held.parts?.[0]?.figures?.[0]?.result).toMatchObject(waiting);
  doc.destroy();
});

// protects=a sentence of one part whose figure no Passage backs, while pages are read, keeps its figure, held Not checked yet (#3289); fails_when=the held sentence loses its figures; no_claim=the words, tested with the Check.
test("a sentence without parts keeps its figures, held, while pages are read", () => {
  const doc = new Y.Doc();
  const held = hold({ ...unsupported, figures: [figureUnsupported()], remainder: null }, doc);
  expect(held).toMatchObject(waiting);
  expect(held.figures).toHaveLength(1);
  expect(held.figures?.[0]?.result).toMatchObject(waiting);
  doc.destroy();
});

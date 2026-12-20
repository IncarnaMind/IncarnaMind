import { describe, expect, test } from "vitest";
import {
  createFastPaths,
  type FastPathDependencies,
  type FirstLook,
  holdsFigure,
} from "../../src/core/answers/checks/fastPaths";
import type { CitationSource } from "../../src/core/documents";

/**
 * Before a sentence the assistant writes with one Citation goes to its check's Run, the quick-tasks
 * model of the same provider looks first, under an Answers model listed beside the catalog: only
 * its plain yes makes the sentence Supported, named for it; anything else, and any sentence
 * another Document or period could contradict, is checked as before (#1667). The models are
 * scripted.
 */

const DELIVERY = "Quillowgarth delivers the equipment free of charge within the city boundary.";
const PARAPHRASE = "Within the city boundary, Quillowgarth brings the equipment over for free.";






describe("which sentences and Citations the quick model may look at", () => {
  const RECORD = "Id. states the terms.";
  const TEXT = `${DELIVERY} ${RECORD}`;
  const SOURCE: CitationSource = {
    passageId: "passage",
    text: TEXT,
    pageFrom: 1,
    pageTo: 1,
    documentId: "terms",
    documentName: "Terms",
    documentKind: "markdown",
    contentHash: "v2",
    documentDeleted: false,
    notCited: false,
    citedBy: null,
    yourNoteAt: null,
  };
  const CITATION = {
    passageId: "passage",
    documentId: "terms",
    contentHash: "v2",
    pageFrom: 1,
    pageTo: 1,
    location: null,
    quote: DELIVERY,
    check: "found" as const,
  };
  const deps = (changed: Partial<FastPathDependencies> = {}): FastPathDependencies => ({
    citationSource: () => SOURCE,
    pageTexts: () => [{ page: 1, text: TEXT }],
    othersHoldTerms: () => false,
    walled: () => false,
    versionNow: () => "v2",
    ...changed,
  });
  const look = (changed: Partial<FirstLook> = {}): FirstLook => ({
    claim: PARAPHRASE,
    figures: 0,
    inCell: false,
    place: { opens: true, after: { kind: "heading", text: "Notes" } },
    paragraph: PARAPHRASE,
    citations: [CITATION],
    scope: { documentIds: null, excluded: new Map() },
    ask: async () => "yes",
    signal: new AbortController().signal,
    ...changed,
  });

  // protects=every guard on the sentence and its Citation: one Citation, not in a cell, no figure, time or record cite, a Document still there, cited, not a Note's snapshot, a quote not found elsewhere, read for sure, of the version cited and current, outside any wall, in the check's scope, its quote on its page, and no other Document with its words (#1667); fails_when=any guard is removed and the quick model is asked; no_claim=none beyond protects.
  test.each<[string, Partial<FastPathDependencies>, Partial<FirstLook>]>([
    [
      "after a sentence",
      {},
      { place: { opens: false, after: { kind: "heading", text: "Notes" } } },
    ],
    ["after a paragraph", {}, { place: { opens: true, after: { kind: "paragraph" } } }],
    ["after what it can't see", {}, { place: { opens: true, after: { kind: "unknown" } } }],
    ["two Citations", {}, { citations: [CITATION, CITATION] }],
    ["in a table's cell", {}, { inCell: true }],
    ["a figure the check reads", {}, { figures: 1 }],
    ["a number in words", {}, { claim: "Up to five machines are delivered free." }],
    ["a time", {}, { claim: "Quillowgarth delivers free on the last day." }],
    ["a record cite", {}, { claim: RECORD }],
    ["a deleted Document", { citationSource: () => ({ ...SOURCE, documentDeleted: true }) }, {}],
    ["own workings", { citationSource: () => ({ ...SOURCE, notCited: true }) }, {}],
    ["a Note's snapshot", { citationSource: () => ({ ...SOURCE, yourNoteAt: "2026-10-01" }) }, {}],
    ["a quote not found", {}, { citations: [{ ...CITATION, check: "not-found" as const }] }],
    ["a quote read unsure", {}, { citations: [{ ...CITATION, unsure: ["deliver"] }] }],
    ["another version cited", {}, { citations: [{ ...CITATION, contentHash: "v1" }] }],
    ["a newer version now", { versionNow: () => "v3" }, {}],
    ["behind a wall", { walled: () => true }, {}],
    [
      "left out of the check",
      {},
      { scope: { documentIds: null, excluded: new Map([["terms", "own-workings" as const]]) } },
    ],
    ["outside the check's scope", {}, { scope: { documentIds: ["other"], excluded: new Map() } }],
    ["a quote not on its page", {}, { citations: [{ ...CITATION, quote: "free anywhere" }] }],
    [
      "a Location with no Units",
      {},
      { citations: [{ ...CITATION, pageFrom: null, pageTo: null }] },
    ],
    ["another Document with its words", { othersHoldTerms: () => true }, {}],
  ])("%s: no first look", async (_, changed, looked) => {
    const asked: string[] = [];
    const ask = async ({ sentence }: { sentence: string }) => {
      asked.push(sentence);
      return "yes" as const;
    };
    expect((await createFastPaths(deps())(look({ ask }))).result?.verdict).toBe("supported");
    expect(await createFastPaths(deps(changed))(look({ ask, ...looked }))).toEqual({
      result: null,
      asked: false,
    });
    expect(asked).toHaveLength(1);
  });

  // protects=only a plain yes is Supported, and a failure is no use of AI (#1667); fails_when=a no or a failure lands Supported, or a failure counts as read; no_claim=none beyond protects.
  test.each([
    ["no" as const, { result: null, asked: true }],
    ["failed" as const, { result: null, asked: false }],
  ])("%s is no Supported", async (reply, outcome) => {
    expect(await createFastPaths(deps())(look({ ask: async () => reply }))).toEqual(outcome);
  });

  // protects=a sentence with any number or time, in digits, Chinese or English words, or a month, never gets a first look (#1667); fails_when=a number, order or time written out passes as none; no_claim=none beyond protects.
  test.each([
    ["Up to five unused days may be carried over.", true],
    ["员工每年有十五天带薪年休假。", true],
    ["The fee is twice the deposit.", true],
    ["The policy starts in March.", true],
    ["Revenue rose in the third quarter.", true],
    ["Last year the company was profitable.", true],
    ["Payment is due on Monday.", true],
    ["去年公司盈利。", true],
    ["本季度收入上升。", true],
    ["北岭每星期送货。", true],
    ["Quillowgarth delivers once a fortnight.", true],
    ["Rooms are cleaned by noon.", true],
    ["北岭数分钟内送达。", true],
    ["The rent is 950 a month.", true],
    ["The Hirer may lend the equipment.", false],
    ["承租人不得将设备转借他人。", false],
  ])("%s holds a figure or a time: %s", (text, held) => {
    expect(holdsFigure(text)).toBe(held);
  });
});

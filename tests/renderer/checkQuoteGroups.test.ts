/**
 * A check card groups its quotes by what they do, as the check said (#3715): those that say
 * otherwise first, then those that say so; where it said nothing, no label is made up.
 */
import { describe, expect, it } from "vitest";
import type { CitationAttributes } from "../../src/core/api";
import { evidenceCheck, quoteGroups } from "../../src/renderer/src/editor/quoteGroups";

const quote = (words: string): CitationAttributes => ({
  passageId: `passage-${words.length}`,
  documentId: "transcript",
  documentName: "Kestrel Bay Harbour Board meeting transcript",
  contentHash: "v1",
  pageFrom: null,
  pageTo: null,
  location: { kind: "lines", from: 5, to: 5 },
  quote: words,
  check: "found",
  checkReason: null,
});

const PONTOON = quote("The new pontoon opens to the public in May, once the last pile is driven.");
const SPRING = quote(
  "Half-hourly sailings are possible only on spring tides, and only in July and August.",
);
const PROMISE = quote("We can't promise a boat every 30 minutes.");

describe("a check card's groups of quotes (#3715)", () => {
  // protects=the reason for the verdict comes first: the quotes that say otherwise, then those that say so; fails_when=a quote the check said says otherwise shows under Says so, or the order flips
  it("puts the quotes that say otherwise first, then those that say so", () => {
    expect(
      quoteGroups({ otherwise: [SPRING.quote ?? "", PROMISE.quote ?? ""] }, "unsupported", [
        PONTOON,
        SPRING,
        PROMISE,
      ]),
    ).toEqual([
      { role: "otherwise", quotes: [SPRING, PROMISE] },
      { role: "so", quotes: [PONTOON] },
    ]);
  });

  // protects=a check that named no roles is shown as it was given: a contradicted sentence's one quote contradicts it, anything else has no label; fails_when=code makes up which quote backs the sentence
  it("labels nothing the check didn't say, but a contradicted sentence's one quote", () => {
    expect(quoteGroups({}, "contradicted", [SPRING])).toEqual([
      { role: "otherwise", quotes: [SPRING] },
    ]);
    expect(quoteGroups({}, "contradicted", [SPRING, PONTOON])).toEqual([
      { role: null, quotes: [SPRING, PONTOON] },
    ]);
    expect(quoteGroups({}, "unsupported", [PONTOON])).toEqual([{ role: null, quotes: [PONTOON] }]);
  });

  // protects=the rows a contradicting total was added up from aren't said to agree with the sentence; fails_when=twelve months' rows stand under a green "Says so" of the total they disprove
  it("doesn't say that the numbers of a contradicting sum say so", () => {
    const named = { otherwise: [SPRING.quote ?? ""] };
    expect(quoteGroups(named, "contradicted", [PONTOON, SPRING], true)).toEqual([
      { role: "otherwise", quotes: [SPRING] },
      { role: null, quotes: [PONTOON] },
    ]);
    expect(quoteGroups(named, "unsupported", [PONTOON, SPRING], true)).toEqual([
      { role: "otherwise", quotes: [SPRING] },
      { role: "so", quotes: [PONTOON] },
    ]);
  });

  // protects=a ✓ card shows its quote with no label at all; fails_when=a supported sentence's quotes are split or labelled
  it("leaves a supported sentence's quotes in one group with no label", () => {
    expect(
      quoteGroups({ otherwise: [SPRING.quote ?? ""] }, "supported", [PONTOON, SPRING]),
    ).toEqual([{ role: null, quotes: [PONTOON, SPRING] }]);
    expect(quoteGroups({}, "supported", [])).toEqual([]);
  });
});

describe("the Document opened from a checked sentence", () => {
  const shown = { state: "contradicted" };
  const part = {
    verdict: "contradicted" as const,
    restsOnEveryQuote: true as const,
    evidence: [PONTOON, SPRING],
  };
  const reads = { evidence: SPRING, parts: [part], otherwise: [SPRING.quote ?? ""] };
  const claim = { shown, reads };

  // protects=only the quote that says otherwise in this sentence is outlined as a contradiction; fails_when=the whole sentence, a duplicate in another place, or an earlier version gets the outline
  it("distinguishes the opposing quote from supporting quotes at the same place", () => {
    expect(evidenceCheck(claim, { ...SPRING }, "found")).toBe("contradicted");
    for (const citation of [
      PONTOON,
      { ...SPRING, contentHash: "v2" },
      { ...SPRING, documentId: "another" },
      { ...SPRING, passageId: "another" },
    ]) {
      expect(evidenceCheck(claim, citation, "found")).toBe("found");
    }
    const unnamed = { shown, reads: { evidence: SPRING, parts: [part] } };
    expect(evidenceCheck(unnamed, SPRING, "found")).toBe("found");
  });

  // protects=one exception to an “all” claim can be the only evidence against it; fails_when=the exception opens green or the rest of the group is marked as contradictory
  it("marks just the contradicting member when a group is checked one by one", () => {
    const coverage = {
      quantifier: "all" as const,
      unit: "projects",
      complete: true,
      domainEvidence: [PROMISE],
      members: [
        { label: "Pontoon", verdict: "supported" as const, evidence: [PONTOON] },
        { label: "Spring", verdict: "contradicted" as const, evidence: [SPRING] },
      ],
    };
    const parts = [{ verdict: "contradicted" as const, evidence: [], coverage }];
    const grouped = { shown, reads: { evidence: SPRING, parts } };
    expect(evidenceCheck(grouped, SPRING, "found")).toBe("contradicted");
    expect(evidenceCheck(grouped, PONTOON, "found")).toBe("found");
    expect(evidenceCheck(grouped, PROMISE, "found")).toBe("found");
    expect(evidenceCheck(grouped, SPRING, "not-found")).toBe("not-found");
  });

  // protects=the current check decides the opening, and a missing or uncertain quote keeps its warning; fails_when=an old contradiction overrides a recheck or a warning
  it("keeps the Citation's own check when the verdict no longer applies", () => {
    for (const state of ["needs-recheck", "checking", "supported", "unsupported"]) {
      expect(evidenceCheck({ shown: { state }, reads }, SPRING, "found")).toBe("found");
    }
    expect(evidenceCheck(undefined, SPRING, "found")).toBe("found");
    expect(evidenceCheck(claim, SPRING, "not-found")).toBe("not-found");
    expect(evidenceCheck(claim, SPRING, "cant-check")).toBe("cant-check");
  });

  // protects=the deciding quote can stand alone or belong to a contradicted part; fails_when=a supporting part takes the verdict of a neighbouring part or an unrelated quote is picked
  it("carries a single contradiction or the deciding quote of a part", () => {
    const single = { shown, reads: { evidence: SPRING } };
    expect(evidenceCheck(single, SPRING, "found")).toBe("contradicted");
    const parts = [
      { verdict: "supported" as const, evidence: [PONTOON] },
      { verdict: "contradicted" as const, evidence: [PROMISE, SPRING], decidingEvidence: 1 },
    ];
    const divided = { shown, reads: { evidence: null, parts } };
    expect(evidenceCheck(divided, PONTOON, "found")).toBe("found");
    expect(evidenceCheck(divided, PROMISE, "found")).toBe("found");
    expect(evidenceCheck(divided, SPRING, "found")).toBe("contradicted");
  });
});

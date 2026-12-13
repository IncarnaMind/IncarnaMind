/**
 * The best Document's second Passage in a Check (#4346): one that shows nothing of the sentence
 * beyond what the first Passage shows gives way to the next.
 */
import { describe, expect, it } from "vitest";
import { pickDiversePassages } from "../../src/core/agents/diversePassages";
import { keywordTerms } from "../../src/core/documents/keywords";
import { buildPassages } from "../../src/core/documents/passages";

const TERMS = keywordTerms(
  "The Berth 4 shore-power upgrade cost £2.4 million and was completed on schedule.",
);
const COST = "The Berth 4 shore-power upgrade cost £2.4 million.";
const DONE = "The Berth 4 shore-power upgrade was completed on schedule on 18 October 2026.";
const UNITS = "All figures in this account are in pounds sterling.";
const WORDS = [
  "harbour",
  "tide",
  "pilotage",
  "reefer",
  "crane",
  "fender",
  "dredging",
  "mooring",
  "bollard",
  "quay",
  "apron",
  "gantry",
  "lashing",
  "tally",
  "pallet",
  "gate",
  "truck",
  "queue",
  "weather",
  "swell",
  "fog",
  "survey",
  "channel",
  "buoy",
  "beacon",
  "tug",
  "handler",
  "roster",
  "safety",
  "drill",
  "ballast",
  "hatch",
  "cargo",
  "vessel",
  "anchorage",
  "pontoon",
  "winch",
  "signal",
  "radar",
];

/** A paragraph of eight sentences that hold none of the sentence's words. */
function filler(seed: number): string {
  let state = seed * 7919 + 17;
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return WORDS[state % WORDS.length] ?? "tide";
  };
  return Array.from({ length: 8 }, () => {
    const words = Array.from({ length: 8 }, next);
    const first = words[0] ?? "tide";
    return `${[first.charAt(0).toUpperCase() + first.slice(1), ...words.slice(1)].join(" ")}.`;
  }).join(" ");
}

interface Candidate {
  id: string;
  documentId: string;
  rank: number;
  position?: number;
  text?: string;
}

/** The Passages of a Final Account laid out as `lines`, each "F" a filler paragraph. */
function finalAccount(lines: readonly string[]): Candidate[] {
  let seed = 0;
  const text = lines.map((line) => (line === "F" ? filler(++seed) : line)).join("\n\n");
  return buildPassages([{ page: null, text }]).map((passage) => ({
    id: `a${passage.position}`,
    documentId: "final-account",
    rank: passage.position,
    position: passage.position,
    text: passage.text,
  }));
}

const ESTIMATE: Candidate = {
  id: "b0",
  documentId: "estimate",
  rank: 100,
  position: 0,
  text: "The Berth 4 shore-power upgrade cost £3.1 million according to the 2025 estimate.",
};
const whole = (passage: Candidate) => ({ start: 0, end: passage.text?.length ?? 0 });
const picked = (passages: readonly Candidate[], shown = whole) =>
  pickDiversePassages(passages, 3, TERMS, shown).map((passage) => passage.id);
const holding = (passages: readonly Candidate[], line: string) =>
  passages.filter((passage) => passage.text?.includes(line)).map((passage) => passage.id);

const F = "F";
const COPY = finalAccount([F, F, F, COST, F, F, F, F, F, F, F, F, F]);
const TWO_FACTS = finalAccount([F, F, F, F, COST, F, F, F, DONE, F, F, F, F]);

describe("the best Document's second Passage in a Check (#4346)", () => {
  // protects=the #4328 rule: the next Passage, holding the sentence's words only in the overlap the first shows, gives way to the one after it; fails_when=the overlapping copy takes the second place
  it("passes over the next Passage when all it shows of the sentence is the overlap the first shows", () => {
    expect(holding(COPY, COST)).toEqual(["a0", "a1"]);
    expect(picked([...COPY, ESTIMATE])).toEqual(["a0", "b0", "a2"]);
  });

  // protects=#4328's first-Passage fix: when the first is shown only its start, its hit in the overlap is not in what the check sees, so the next Passage, which shows it, is kept; fails_when=the first is judged on all its text
  it("keeps the next Passage when the check is not shown the overlap in the first", () => {
    const fromStart = (passage: Candidate) =>
      passage.id === "a0" ? { start: 0, end: 1200 } : whole(passage);
    expect(COPY[0]?.text?.indexOf(COST)).toBeGreaterThan(1200);
    expect(picked([...COPY, ESTIMATE], fromStart)).toEqual(["a0", "b0", "a1"]);
  });

  // protects=a neighbour that shows another fact of the sentence beyond the overlap is kept; fails_when=any neighbour sharing a hit with the first is passed over
  it("keeps the next Passage when it shows another of the sentence's facts beyond the overlap", () => {
    expect(holding(TWO_FACTS, COST)).toEqual(["a0", "a1"]);
    expect(holding(TWO_FACTS, DONE)).toEqual(["a1", "a2"]);
    expect(picked([...TWO_FACTS, ESTIMATE])).toEqual(["a0", "b0", "a1"]);
  });

  // protects=#4346: a Passage whose other fact lies outside what the check is shown of it (one shown from its start because its best sentence can't be cited) gives way to the next, which shows it; fails_when=the second Passage is judged on all its text rather than what it shows
  it("passes over the next Passage when its other fact lies outside what the check is shown of it", () => {
    const fromStart = (passage: Candidate) =>
      passage.id === "a1" ? { start: 0, end: 1200 } : whole(passage);
    expect(TWO_FACTS[1]?.text?.indexOf(DONE)).toBeGreaterThan(1200);
    expect(picked([...TWO_FACTS, ESTIMATE], fromStart)).toEqual(["a0", "b0", "a2"]);
  });

  // protects=a neighbour that matches none of the sentence's words (a line of units, say) still follows the first as before #4328; fails_when=a Passage that is no hit at all is passed over as a copy
  it("keeps a neighbour that matches none of the sentence's words", () => {
    const units = finalAccount([F, F, COST, F, F, F, UNITS, F, F, F, F, F]);
    expect(holding(units, COST)).toEqual(["a0"]);
    expect(holding(units, UNITS)).toContain("a1");
    expect(picked([...units, ESTIMATE])).toEqual(["a0", "b0", "a1"]);
  });

  // protects=with no Passage after the copy, the copy is still given rather than a second Document's next Passage; fails_when=the best Document's second place is left to another Document
  it("gives the overlapping copy when the best Document has no other Passage", () => {
    const estimates: Candidate[] = [
      { ...ESTIMATE, rank: 2 },
      { id: "b1", documentId: "estimate", rank: 3 },
    ];
    expect(picked([...COPY.slice(0, 2), ...estimates])).toEqual(["a0", "b0", "a1"]);
  });

  // protects=only a Passage just before or after the first shares its overlap; fails_when=a Passage further away is judged against the first's text as if it were its neighbour
  it("judges a Passage that is not next to the first on all it shows", () => {
    const [p0, p1, p2] = COPY;
    if (!p0 || !p1 || !p2) throw new Error("Missing Passages");
    const later = [
      { ...p0, position: 1 },
      { ...p1, position: 3 },
      { ...p2, position: 5 },
    ];
    expect(picked([...later, ESTIMATE])).toEqual(["a0", "b0", "a1"]);
    const earlier = [
      { ...p1, rank: 0, position: 3 },
      { ...p0, rank: 1, position: 1 },
      { ...p2, rank: 2, position: 5 },
    ];
    expect(picked([...earlier, ESTIMATE])).toEqual(["a1", "b0", "a0"]);
  });
});

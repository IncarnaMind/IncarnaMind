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
const COPY_THEN_DONE = finalAccount([F, F, F, COST, F, F, F, F, F, DONE, F, F, F, F, F, F]);
const COPY_FILLER_DONE = finalAccount([F, F, F, COST, F, F, F, F, F, F, F, F, DONE, F, F, F]);

/** A window of `passage` ending `into` characters into `word` of `line`, or starting there. */
const cutAt = (passage: Candidate, line: string, word: string, into: number) => {
  const at = (passage.text?.indexOf(line) ?? -1) + line.indexOf(word) + into;
  return { end: { start: Math.max(0, at - 1200), end: at }, start: { start: at, end: at + 1200 } };
};

describe("the best Document's second Passage in a Check (#4346)", () => {
  // protects=#4328 as main has it: with no later Passage showing a word of the sentence the first doesn't, the overlapping copy gives way to the Passage after it, whatever that shows; fails_when=the copy is kept, or the head differs from main with no word to tell the two apart
  it("passes over the overlapping copy when no later Passage shows more of the sentence", () => {
    expect(holding(COPY, COST)).toEqual(["a0", "a1"]);
    expect(picked([...COPY, ESTIMATE])).toEqual(["a0", "b0", "a2"]);
  });

  // protects=#4357's second step is main's choice: with no Passage showing more, a copy gives way to the Passage after it even when that one repeats the first too; fails_when=the second step is judged otherwise than main and the pick differs from main with no word to tell the two apart
  it("gives the Passage after a copy, as main does, when that one repeats the first too", () => {
    const AUDITED = "The Berth 4 shore-power upgrade cost was audited.";
    const both = finalAccount([F, F, F, F, COST, F, F, F, AUDITED, F, F, F, F]);
    const [a0, a1, a2] = both;
    if (!a0 || !a1 || !a2) throw new Error("Missing Passages");
    expect([holding(both, COST), holding(both, AUDITED)]).toEqual([
      ["a0", "a1"],
      ["a1", "a2"],
    ]);
    const order = [
      { ...a1, rank: 0 },
      { ...a0, rank: 1 },
      { ...a2, rank: 2 },
    ];
    expect(picked([...order, ESTIMATE])).toEqual(["a1", "b0", "a2"]);
  });

  // protects=the #4328 rule under #4357's walk: the overlapping copy gives way to the first later Passage that shows a word of the sentence the first doesn't, past one that shows none; fails_when=the copy is kept while a later Passage shows the other fact, or the Passage right after the copy is taken whatever it shows
  it("gives the copy's place to the next Passage that shows more of the sentence, past one that shows none", () => {
    expect(holding(COPY_THEN_DONE, COST)).toEqual(["a0", "a1"]);
    expect(holding(COPY_THEN_DONE, DONE)).toEqual(["a2"]);
    expect(picked([...COPY_THEN_DONE, ESTIMATE])).toEqual(["a0", "b0", "a2"]);
    expect(holding(COPY_FILLER_DONE, DONE)).toEqual(["a3"]);
    expect(picked([...COPY_FILLER_DONE, ESTIMATE])).toEqual(["a0", "b0", "a3"]);
  });

  // protects=#4357: a word of the sentence that the first's window cuts at its end is not shown by the first, so the next Passage, which shows it whole, is kept; fails_when=a word split across the window's edge counts as shown by the first
  it("keeps the next Passage when the first's window ends inside a word of the sentence", () => {
    const [a0] = COPY_THEN_DONE;
    if (!a0) throw new Error("Missing Passage");
    const cut = cutAt(a0, COST, "million", 3).end;
    expect(a0.text?.slice(cut.end - 3, cut.end)).toBe("mil");
    const shown = (passage: Candidate) => (passage.id === "a0" ? cut : whole(passage));
    expect(picked([...COPY_THEN_DONE, ESTIMATE], shown)).toEqual(["a0", "b0", "a1"]);
  });

  // protects=#4357, the mirror: a word the first's window cuts at its start, the second before the first; fails_when=a word split across the window's start counts as shown by the first
  it("keeps the Passage before the first when the first's window starts inside a word of the sentence", () => {
    const [a0, a1, a2] = COPY_THEN_DONE;
    if (!a0 || !a1 || !a2) throw new Error("Missing Passages");
    const cut = cutAt(a1, COST, "Berth", 2).start;
    expect(a1.text?.slice(cut.start, cut.start + 3)).toBe("rth");
    const shown = (passage: Candidate) => (passage.id === "a1" ? cut : whole(passage));
    const order = [
      { ...a1, rank: 0 },
      { ...a0, rank: 1 },
      { ...a2, rank: 2 },
    ];
    expect(picked([...order, ESTIMATE], shown)).toEqual(["a1", "b0", "a0"]);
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

  // protects=#4357's second step as main has it: a neighbour whose overlap with the first holds none of the sentence's words, and whose own words lie past what the check is shown of it, is no copy and keeps its place; fails_when=a neighbour that shows none of the sentence's words is passed over as a copy
  it("keeps a neighbour whose overlap with the first holds none of the sentence's words", () => {
    const passages = finalAccount([COST, F, F, F, F, F, F, DONE, F, F, F, F, F, F]);
    const [a0, a1] = passages;
    const far = passages.find(
      (passage) =>
        (passage.position ?? 0) >= 3 &&
        !holding([passage], COST).length &&
        !holding([passage], DONE).length,
    );
    if (!a0 || !a1 || !far) throw new Error("Missing Passages");
    expect([holding(passages, COST), holding([a1], DONE)]).toEqual([["a0"], ["a1"]]);
    const before = { start: 0, end: a1.text?.indexOf(DONE) ?? 0 };
    const shown = (passage: Candidate) => (passage === a1 ? before : whole(passage));
    expect(picked([a0, a1, { ...far, rank: 2 }, ESTIMATE], shown)).toEqual(["a0", "b0", "a1"]);
  });

  // protects=with no Passage after the copy, the copy is still given rather than a second Document's next Passage; fails_when=the best Document's second place is left to another Document
  it("gives the overlapping copy when the best Document has no other Passage", () => {
    const [a0, a1] = COPY;
    if (!a0 || !a1) throw new Error("Missing Passages");
    const passages: Candidate[] = [
      a0,
      { ...ESTIMATE, rank: 1 },
      { id: "b1", documentId: "estimate", rank: 2 },
      { ...a1, rank: 3 },
    ];
    expect(picked(passages)).toEqual(["a0", "b0", "a1"]);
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

  // protects=#4357: a Passage not next to the first, shown from its start where it holds no word of the sentence, is replaced only by a later one that shows a match (the after-ph7 shape), never by filler; fails_when=it gives way to whatever ranks after it
  it("replaces a Passage that shows no match only with one that does", () => {
    const [p0, p1, p2] = TWO_FACTS;
    if (!p0 || !p1 || !p2) throw new Error("Missing Passages");
    const far = { ...p2, rank: 1, position: 7 };
    const fromStart = (passage: Candidate) =>
      passage === far ? { start: 0, end: 10 } : whole(passage);
    expect(
      picked(
        [p0, far, { ...COPY[2], id: "f", rank: 2, position: 3 } as Candidate, ESTIMATE],
        fromStart,
      ),
    ).toEqual(["a0", "b0", "a2"]);
    expect(picked([p0, far, { ...p1, rank: 2 }, ESTIMATE], fromStart)).toEqual(["a0", "b0", "a1"]);
  });

  // protects=#4357: the window was centred by matchingTerms, which matches a Chinese word inside a longer one ("发电" in "发电机"), so the same matcher judges it; fails_when=the window is judged by whole segmented words and the Passage that shows the contradiction gives way to filler
  it("judges a Chinese window with the matcher that chose it", () => {
    const terms = keywordTerms("北海风电场一期风力发电全年稳定运行。");
    const log = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => `LOG-${from + i} node=T${i % 9} status ok`).join("\n");
    const second: Candidate = {
      id: "a6",
      documentId: "review",
      rank: 1,
      position: 6,
      text: `${log(1, 10)}\n四号机位永磁发电机在寒潮期间因轴承过温被迫停机并更换了整套定子绕组。\n${log(20, 60)}\n该机位台账已于全年汇总归档。`,
    };
    const passages: Candidate[] = [
      {
        id: "a0",
        documentId: "review",
        rank: 0,
        position: 0,
        text: "北海风电场一期风力发电全年稳定运行，年度可利用率达到设计值。",
      },
      second,
      {
        id: "a3",
        documentId: "review",
        rank: 2,
        position: 3,
        text: `${log(100, 10)}\n全年巡检记录已归档。\n${log(120, 10)}`,
      },
      {
        id: "b0",
        documentId: "study",
        rank: 3,
        position: 0,
        text: "北海风电场一期的装机规模与投资估算见附表。",
      },
    ];
    const shown = (passage: Candidate) =>
      passage === second ? { start: 0, end: 1200 } : whole(passage);
    expect(second.text?.indexOf("全年")).toBeGreaterThan(1200);
    expect(pickDiversePassages(passages, 3, terms, shown).map((each) => each.id)).toEqual([
      "a0",
      "b0",
      "a6",
    ]);
  });

  // protects=#4357's cost: no window is read for a second place with nothing after it, nor when the first two Passages fill the limit; a neighbour sharing no text with the first never reads the first's window; a Passage that holds none of the sentence's words is never read, and each window is read once; fails_when=the cite step runs for an answer that is thrown away
  it("reads a window only when the answer can change the pick", () => {
    const read: string[] = [];
    const counted = (passage: Candidate) => {
      read.push(passage.id);
      return whole(passage);
    };
    const [a0, a1] = COPY;
    if (!a0 || !a1) throw new Error("Missing Passages");
    pickDiversePassages([a0, a1, ESTIMATE], 3, TERMS, counted);
    expect(read).toEqual([]);
    pickDiversePassages([...COPY, ESTIMATE], 2, TERMS, counted);
    expect(read).toEqual([]);
    pickDiversePassages([...COPY, ESTIMATE], 3, TERMS, counted);
    expect(read.sort()).toEqual(["a0", "a1"]);
    read.length = 0;
    const apart = { ...TWO_FACTS[2], id: "n1", rank: 1, position: 1 } as Candidate;
    pickDiversePassages(
      [a0, apart, { ...COPY[2], rank: 2 } as Candidate, ESTIMATE],
      3,
      TERMS,
      counted,
    );
    expect(read).not.toContain("a0");
  });
});

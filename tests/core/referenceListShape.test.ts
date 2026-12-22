/**
 * Two readings of a reference list (#4244). The reference check looks up every entry it read
 * before; a file's Check leaves out of its sentences only the entries whose shape is an entry's
 * too, named by its model, in a run of two or more. A real entry the shape misses is looked up and
 * checked as a sentence; a sentence that names an author and a year, a line leading into the list
 * and a numbered line out of the list's numbering are never left out. Each row of the case table.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { blockTextKey } from "../../src/shared/mindCheck";
import {
  leavesOut,
  referenceCandidatesOf,
  referenceProposalOf,
  referencesToSend,
} from "../../src/shared/referenceEntries";
import { checkableReferences, type ListBlock } from "../../src/shared/referenceList";
import { buildAgentShim } from "../helpers/agents";
import {
  A,
  B,
  BETWEEN,
  ENTRY_CASES,
  type ListCase,
  MODEL_CASES,
  RECOMMENDATION,
  SENTENCE_CASES,
  WRAPPED,
  ZA,
  ZB,
  ZH_BETWEEN,
  ZH_RECOMMENDATION,
} from "../helpers/referenceListCases";
import { checkFile, PROSE, reader, ZH_PROSE } from "../helpers/referenceLists";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

/** A paragraph, then `lines` under the heading `title`, each a Block whose id is its place. */
const listOf = (title: string, lines: readonly string[]): ListBlock[] => [
  { id: "body", heading: false, text: "Berth 1 handled 511 vessels in 2025." },
  { id: "heading", heading: true, text: title },
  ...lines.map((text, at) => ({ id: `${at}`, heading: false, text })),
];
const lookedUp = (blocks: readonly ListBlock[]) =>
  checkableReferences(blocks).map(({ blockId }) => blockId);
/** What a Check leaves out when its model names every Block, or `named` alone. */
function leftOut(blocks: readonly ListBlock[], named = blocks.map(({ id }) => id)): string[] {
  const proposal = referenceProposalOf(blocks);
  return proposal ? [...leavesOut(proposal, new Set(named), () => false)].sort() : [];
}
/** The words the lookup sends when the model was asked about every Block and named `named`. */
function sends(blocks: readonly ListBlock[], named: readonly string[]): string[] {
  const keys = (ids: readonly string[]) =>
    new Set(blocks.flatMap(({ id, text }) => (ids.includes(id) ? [blockTextKey(id, text)] : [])));
  const answers = { answered: keys(blocks.map(({ id }) => id)), named: keys(named) };
  return referencesToSend(referenceCandidatesOf(blocks), answers).references.map(
    ({ text }) => text,
  );
}

function expectCase([, title, lines, looked, out]: ListCase) {
  const blocks = listOf(title, lines);
  expect(lookedUp(blocks)).toEqual(looked.map(String));
  expect(leftOut(blocks)).toEqual(out.map(String));
  for (const { blockIds } of referenceProposalOf(blocks)?.entries ?? []) {
    expect(lookedUp(blocks)).toContain(blockIds[0]);
  }
}

describe("a reference list's two readings: looked up as before, left out by its shape (#4244)", () => {
  // protects=each style of entry the reference check looked up stays looked up, and is left out of the sentences only where its shape is an entry's, each one left out looked up too; fails_when=an entry is no longer looked up, a row's left-out lines change, or a line is left out that no lookup reads
  test.each(ENTRY_CASES)("%s", (...row) => expectCase(row));

  // protects=a sentence that names an author and a year, a line leading into the list and a numbered line out of its numbering are looked up as they were and never left out, even when the model names them; fails_when=one is left out or the lookup differs
  test.each(SENTENCE_CASES)("%s", (...row) => expectCase(row));

  // protects=a sentence that still has an entry's shape, a full name with a middle initial, is looked up as it was and left to the model's answer; fails_when=its shape refuses it, as it would a one-author AMA entry, or the lookup differs
  test.each(MODEL_CASES)("%s", (...row) => expectCase(row));

  // protects=a sentence that is a paragraph of its own between two entries is the model's to tell from the entry before it, however it ends: one it doesn't name is checked, and both entries are left out and looked up without its words; fails_when=its words decide it, an entry beside it is checked for it or isn't looked up, or its words go out with the entry
  test.each([
    ...BETWEEN.map((sentence) => [sentence, "References", A, B] as const),
    ...ZH_BETWEEN.map((sentence) => [sentence, "参考文献", ZA, ZB] as const),
  ])("between two entries: %s", (sentence, title, first, second) => {
    const lines = [`[1] ${first}`, sentence, `[2] ${second}`];
    const blocks = listOf(title, lines);
    expect(referenceProposalOf(blocks)?.proposed).toEqual(new Set(["0", "1", "2"]));
    expect(leftOut(blocks, ["0", "2"])).toEqual(["0", "2"]);
    expect(sends(blocks, ["0", "2"])).toEqual([lines[0], lines[2]]);
  });

  // protects=an entry broken over two paragraphs is one, left out and looked up with both when the model names both; one whose second it misses has that checked, and is still left out and looked up by its first; fails_when=the two count as two entries, or an entry is left out that the lookup drops
  test.each(WRAPPED)("an entry broken in two: %s / %s", (first, rest) => {
    const lines = [`[1] ${first}`, rest, `[2] ${B}`];
    const blocks = listOf("References", lines);
    expect(referenceProposalOf(blocks)?.entries).toHaveLength(2);
    expect(leftOut(blocks)).toEqual(["0", "1", "2"]);
    const missed = sends(blocks, ["0", "2"]);
    expect(leftOut(blocks, ["0", "2"])).toEqual(missed.length === 2 ? ["0", "2"] : ["2"]);
    expect(missed).toEqual(missed.length === 2 ? [lines[0], lines[2]] : [lines[2]]);
  });

  // protects=an entry over three paragraphs is looked up as far as the model names it without a gap, and a paragraph after the gap is still the model's to leave out; fails_when=a missed middle paragraph drops the entry from the lookup, or its words are sent
  test("an entry over three paragraphs, the middle one missed", () => {
    const lines = [
      `[1] ${A}`,
      "[2] Bhatia, B. (2004). Harbour dredging survey of the quays.",
      "survey of the northern quays,",
      "Ocean Journal, 4(1), 20-29.",
      "[3] Cole, M. (2019). Widgets and the tide. Ocean Press.",
    ];
    const blocks = listOf("References", lines);
    expect(sends(blocks, ["0", "1", "2", "3", "4"])[1]).toBe(lines.slice(1, 4).join(" "));
    expect(sends(blocks, ["0", "1", "3", "4"])).toEqual([lines[0], lines[1], lines[4]]);
    expect(leftOut(blocks, ["0", "1", "3", "4"])).toEqual(["0", "1", "3", "4"]);
  });

  // protects=an entry left out of the sentences is one the lookup reads: a web page over two paragraphs, an opening too short to find without the paragraph the model missed, and one whose opening the model missed, are checked instead; fails_when=any is left out and never looked up
  test.each([
    [
      "a web page",
      "Harbour Board, H. (2020). Port statistics of the year.",
      "https://example.org/x",
      ["0", "1", "2"],
    ],
    [
      "too short alone",
      "Aldridge, A. (2001).",
      "Coastal sediment record. Maritime Press.",
      ["0", "2"],
    ],
    [
      "its opening missed",
      "Aldridge, A. (2001). Coastal sediment record.",
      "Maritime Press.",
      ["1", "2"],
    ],
  ])("an entry the lookup can't read is checked: %s", (_, first, rest, named) => {
    const blocks = listOf("References", [`[1] ${first}`, rest, `[2] ${B}`]);
    expect(sends(blocks, named)).toEqual([`[2] ${B}`]);
    expect(leftOut(blocks, named)).toEqual(["2"]);
  });

  // protects=a paragraph that opens an item of a numbered list ends the entry before it, as a number in its text does: it is checked, and none of its words go out; fails_when=its number, which its text doesn't hold, is passed over and it is left out or sent
  test("a numbered item between two entries is no part of the first", () => {
    const blocks = listOf("References", [`[1] ${A}`, "Shore Power Plan, 2026.", `[2] ${B}`]);
    expect(leftOut(blocks)).toEqual(["0", "1", "2"]);
    const numbered = blocks.map((block) =>
      block.id === "1" ? { ...block, numbered: true } : block,
    );
    expect(leftOut(numbered)).toEqual(["0", "2"]);
    expect(sends(numbered, ["0", "1", "2"])).toEqual([`[1] ${A}`, `[2] ${B}`]);
  });

  // protects=a numbered line in the list's own numbering, which its shape can't tell from an entry, is left to the model's answer: one that reads it as a sentence has it checked; fails_when=it is left out though the model didn't name it
  test.each([
    ["English", PROSE, "# References", [`1. ${A}`, `2. ${B}`], `3. ${RECOMMENDATION}`],
    ["Chinese", ZH_PROSE, "# 参考文献", [`1. ${ZA}`, `2. ${ZB}`], `3. ${ZH_RECOMMENDATION}`],
  ] as const)(
    "a numbered line in the list's numbering is the model's to name (%s)",
    async (_, prose, title, entries, line) => {
      // Written as a PDF prints it: Markdown would read "1." as its own list's number.
      const asPrinted = (text: string) => text.replace(/^(\d+)\./, "$1\\.");
      const {
        asked,
        checked,
        leftOut: count,
      } = await checkFile(
        ["# Harbour report", ...prose, title, ...[...entries, line].map(asPrinted)],
        reader,
      );
      expect(asked).toEqual([...entries, line]);
      expect(checked).toEqual([...prose, asPrinted(line)]);
      expect(count).toBe(2);
    },
    60_000,
  );
});

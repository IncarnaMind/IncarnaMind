/**
 * Two readings of a reference list (#4244). The reference check looks up every entry it read
 * before; a file's Check leaves out of its sentences only the entries whose shape is an entry's
 * too, named by its model, in a run of two or more. A real entry the shape misses is looked up and
 * checked as a sentence; a sentence that names an author and a year, a line leading into the list
 * and a numbered line out of the list's numbering are never left out. Each row of the case table.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { lookupEntries } from "../../src/core/answers/checks/referenceEntries";
import { namedWhole, referenceProposalOf } from "../../src/shared/referenceEntries";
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
/** What a Check leaves out when its model names every Block. */
function leftOut(blocks: readonly ListBlock[]): string[] {
  const proposal = referenceProposalOf(blocks);
  if (!proposal) return [];
  const named = new Set(blocks.map(({ id }) => id));
  return [...namedWhole(proposal, named, () => false)].sort();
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

  // protects=a sentence that is a paragraph of its own between two entries isn't the rest of the entry before it: both entries are left out and it is not, though the model names all three, and the model is still asked about it for the lookup; fails_when=it is left out with the entry before it, or an entry beside it is checked for it
  test.each([
    ...BETWEEN.map((sentence) => [sentence, "References", A, B] as const),
    ...ZH_BETWEEN.map((sentence) => [sentence, "参考文献", ZA, ZB] as const),
  ])("between two entries: %s", (sentence, title, first, second) => {
    const blocks = listOf(title, [`[1] ${first}`, sentence, `[2] ${second}`]);
    expect(leftOut(blocks)).toEqual(["0", "2"]);
    const proposal = referenceProposalOf(blocks);
    expect(proposal && lookupEntries(proposal).map(({ blockIds }) => blockIds)).toContainEqual([
      "1",
    ]);
  });

  // protects=an entry broken over two paragraphs is still one, left out whole and counted once; fails_when=its second paragraph is checked as a sentence, or the two count as two entries
  test.each(WRAPPED)("an entry broken in two: %s / %s", (first, rest) => {
    const blocks = listOf("References", [`[1] ${first}`, rest, `[2] ${B}`]);
    expect(leftOut(blocks)).toEqual(["0", "1", "2"]);
    expect(referenceProposalOf(blocks)?.entries).toHaveLength(2);
  });

  // protects=a paragraph that opens an item of a numbered list isn't the rest of an entry, however it reads; fails_when=its number, which its text doesn't hold, is passed over and it is left out
  test("a numbered item between two entries is no part of the first", () => {
    const blocks = listOf("References", [`[1] ${A}`, "Shore Power Plan, 2026.", `[2] ${B}`]);
    expect(leftOut(blocks)).toEqual(["0", "1", "2"]);
    const numbered = blocks.map((block) =>
      block.id === "1" ? { ...block, numbered: true } : block,
    );
    expect(leftOut(numbered)).toEqual(["0", "2"]);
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

/**
 * Two readings of a reference list (#4244). The reference check looks up every entry it read
 * before; a file's Check leaves out of its sentences only the entries whose shape is an entry's
 * too, named by its model, in a run of two or more. A real entry the shape misses is looked up and
 * checked as a sentence; a sentence that names an author and a year, a line leading into the list
 * and a numbered line out of the list's numbering are never left out. Each row of the case table.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { namedWhole, referenceProposalOf } from "../../src/shared/referenceEntries";
import { checkableReferences, type ListBlock } from "../../src/shared/referenceList";
import { buildAgentShim } from "../helpers/agents";
import {
  A,
  B,
  ENTRY_CASES,
  type ListCase,
  MODEL_CASES,
  RECOMMENDATION,
  SENTENCE_CASES,
  ZA,
  ZB,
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

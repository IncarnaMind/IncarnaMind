/**
 * A file's reference list never costs a sentence its Check (#4244): the list is asked only on a
 * page that goes to the model with a sentence on it, in what room that sentence leaves, and an
 * entry offered on a page that never goes out, or that the model walks away from, is asked again
 * or checked, never stranded. On the sealed Check and in a Note's conversation, through the core's
 * public interface, the scripted model standing in for the User's own AI.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { heading, note } from "../helpers/minds";
import {
  ALDRIDGE,
  BHATIA,
  COLE,
  checkFile,
  handedNote,
  longSentence,
  PROSE,
  reader,
} from "../helpers/referenceLists";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

/** A first sentence that fills most of a page alone, as the reviewer's: about 28,000 bytes. */
const FILLS = longSentence(28_000);
/** Sentences no page holds, the first a check draws: each over the 32,000-byte bound alone. */
const TOO_LONG = [1, 2, 3].map((berth) => longSentence(40_000, berth));
const BERTHS = Array.from(
  { length: 12 },
  (_, at) => `Berth ${at + 3} handled ${500 + at} vessels in 2025.`,
);
const ENTRIES = Array.from(
  { length: 40 },
  (_, at) =>
    `[${at + 1}] Aldridge, A. (${2000 + (at % 24)}). Coastal Sediment Record ${at + 1}. Maritime Press, 14(2), 45-62.`,
);
const LIST = [ALDRIDGE, BHATIA, COLE];

/**
 * The entries of `list` a check asked about, and those it judged as sentences: an entry's first
 * sentence, its number and authors, is its own.
 */
const splitOf = (list: readonly string[], run: { asked: string[]; drawn: string[] }) => ({
  asked: list.filter((entry) => run.asked.includes(entry)),
  checked: list.filter((entry) => run.drawn.some((line) => entry.startsWith(line))),
});

describe("the reference list takes only the room a page's sentences leave (#4244)", () => {
  // protects=a sentence that fills most of a page still goes, with as many entries as fit beside it, and the rest are asked on later pages: the check lands as it does with no list; fails_when=the page waits for ever, the check fails or marks nothing, or an entry is neither asked nor checked
  test("on the Check, a sentence that fills most of a page goes with what entries fit", async () => {
    const paragraphs = [FILLS, ...BERTHS, "# References", ...ENTRIES];
    const run = await checkFile(paragraphs, reader, { program: "codex" });
    expect(run.end).toMatchObject({ outcome: "landed", problem: null });
    expect(run.drawn).toContain(FILLS);
    expect([...run.asked].sort()).toEqual([...ENTRIES].sort());
    expect(run.checked).toEqual([FILLS, ...BERTHS]);
    expect(run.leftOut).toBe(ENTRIES.length);
    const alone = await checkFile([FILLS, ...BERTHS, "# References"], reader, { program: "codex" });
    expect(run.runs).toBe(alone.runs);
  }, 120_000);

  // protects=in a Note's conversation, a sentence that fills most of a page goes too, each entry asked about or checked; fails_when=the page waits for ever and the sentence is never drawn, or an entry is stranded
  test("in a Note's conversation, a sentence that fills most of a page goes", async () => {
    const handed = await handedNote(
      [
        note(FILLS),
        ...BERTHS.map((line) => note(line)),
        heading(1, "References"),
        ...ENTRIES.map((line) => note(line)),
      ],
      reader,
    );
    try {
      expect(await handed.ask()).toMatchObject({ state: "landed" });
      expect(handed.seen.drawn).toContain(FILLS);
      const { asked, checked } = splitOf(ENTRIES, handed.seen);
      expect(asked.length).toBeGreaterThan(0);
      expect([...asked, ...checked].sort()).toEqual([...ENTRIES].sort());
      expect(handed.counts().leftOut).toBe(asked.length);
      expect(handed.runs()).toBe(1);
    } finally {
      handed.close();
    }
  }, 120_000);

  // protects=a draw of sentences too long for any page claims no entry, so the list is asked on the next page that goes out; fails_when=the entries are held by the draw that never went out and are neither asked nor checked
  test("on the Check, sentences too long for a page leave the list to the next page", async () => {
    const paragraphs = [...TOO_LONG, ...PROSE, "# References", ...LIST];
    const run = await checkFile(paragraphs, reader, { program: "codex" });
    expect(run.end).toMatchObject({ outcome: "landed" });
    expect(run.asked).toEqual(LIST);
    expect(run.checked).toEqual(PROSE);
    expect(run.leftOut).toBe(3);
    const alone = await checkFile([...TOO_LONG, ...PROSE, "# References"], reader, {
      program: "codex",
    });
    expect(run.runs).toBe(alone.runs);
  }, 120_000);

  // protects=in a Note's conversation, a sentence too long for a page claims no entry either; fails_when=the entries are held by the too-long draw and stranded
  test("in a Note's conversation, a sentence too long for a page leaves the list to the next page", async () => {
    const handed = await handedNote([
      heading(1, "Harbour report"),
      note(TOO_LONG[0] ?? ""),
      ...PROSE.map((line) => note(line)),
      heading(1, "References"),
      ...LIST.map((line) => note(line)),
    ]);
    try {
      expect(await handed.ask()).toMatchObject({ state: "landed" });
      expect(handed.seen.asked).toEqual(LIST);
      expect(
        handed.seen.drawn.filter((line) => line !== "Harbour report" && line !== "References"),
      ).toEqual(PROSE);
      expect(handed.counts().leftOut).toBe(3);
      expect(handed.runs()).toBe(1);
    } finally {
      handed.close();
    }
  }, 120_000);

  // protects=a run that walks away from a page that asked about the list leaves it to be asked again, not stranded nor judged as sentences; fails_when=the recovery run is never asked about the entries and checks them as sentences
  test("a run that walks away from the question leaves the list to be asked again", async () => {
    const run = await checkFile(["# Harbour report", ...PROSE, "# References", ...LIST], reader, {
      leave: true,
    });
    expect(run.end).toMatchObject({ outcome: "landed", problem: null });
    expect(run.runs).toBe(2);
    expect(run.asked).toEqual([...LIST, ...LIST]);
    expect(run.checked).toEqual(PROSE);
    expect(run.leftOut).toBe(3);
  }, 60_000);
});

/**
 * Which lines of a reference list the reference check sends (#4382): each the model that ran the
 * file's Check named as an entry, and, where it wasn't asked, each whose shape is an entry's. No
 * sentence under a References heading goes out or is shown as a reference; one not sent is checked
 * as a sentence, and the lines not sent are counted for the User. Each row of the case table, with
 * the model's answers right and with the model silent, then the issue's sentences through a file's
 * Check and Check references, the services the local stand-in.
 */
import { beforeAll, describe, expect, test } from "vitest";
import {
  type ReferenceAnswers,
  referenceCandidatesOf,
  referencesToSend,
} from "../../src/shared/referenceEntries";
import type { ListBlock } from "../../src/shared/referenceList";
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
import { type Asked, checkFile, PROSE, reader, ZH_PROSE } from "../helpers/referenceLists";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const listOf = (title: string, lines: readonly string[]): ListBlock[] => [
  { id: "body", heading: false, text: "Berth 1 handled 511 vessels in 2025." },
  { id: "heading", heading: true, text: title },
  ...lines.map((text, at) => ({ id: `${at}`, heading: false, text })),
];

/** What the lookup sends of a row's lines, by their place, when the model named `named`, or was silent. */
function sent(title: string, lines: readonly string[], named: readonly number[] | null) {
  const candidates = referenceCandidatesOf(listOf(title, lines));
  const answers: ReferenceAnswers =
    named === null
      ? { answered: new Set(), named: new Set() }
      : {
          answered: new Set(candidates.map(({ key }) => key)),
          named: new Set(
            candidates
              .filter(({ blockId }) => named.includes(Number(blockId)))
              .map(({ key }) => key),
          ),
        };
  const { references, withheld } = referencesToSend(candidates, answers);
  return { lines: references.map(({ blockId }) => Number(blockId)), withheld };
}

/** The entries of a model row: its two entries, never the sentence beside them. */
const entriesOf = ([, , lines]: ListCase) =>
  lines.flatMap((line, at) => ([A, B].includes(line) ? [at] : []));

/** Entry rows the shape alone sends less of than main looks up, and what it sends. */
const SHAPE_SENDS_LESS: Readonly<Record<string, readonly number[]>> = {
  "Harvard with commas between its parts, looked up and checked as sentences": [],
  "Chinese with commas between its parts, looked up and checked as sentences": [],
  "a colon between title and publisher, looked up and checked as a sentence": [1],
  "a PDF's full stops without a space, looked up and checked as a sentence": [1],
  "1. among [2] and [3], looked up and checked as a sentence": [1, 2],
  "an entry wrapped onto a line that starts like a sentence, as before": [],
  "a Chinese entry wrapped onto a line that starts like an entry": [0, 2],
};

describe("the reference check sends what the model named an entry (#4382)", () => {
  // protects=every entry main looks up, in each style and as a PDF gives it, is still sent when the model names it, shape or not; fails_when=a row sends other lines than main looked up, or counts one as not sent
  test.each(ENTRY_CASES)("named: %s", (_, title, lines, lookedUp) => {
    expect(sent(title, lines, lookedUp)).toEqual({ lines: lookedUp, withheld: 0 });
  });

  // protects=a sentence under a References heading, a line leading into the list or a numbered line out of its numbering is never sent when the model reads it as a sentence, and is counted as not sent; fails_when=one is sent, or an entry beside it isn't
  test.each(SENTENCE_CASES)("named: %s", (_, title, lines, lookedUp, entries) => {
    expect(sent(title, lines, entries)).toEqual({
      lines: entries,
      withheld: lookedUp.length - entries.length,
    });
  });

  // protects=a sentence shaped as an entry, a full name with a middle initial, is the model's to name: one that reads it as a sentence keeps it from the lookup; fails_when=it is sent though the model didn't name it
  test.each(MODEL_CASES)("named: %s", (...row) => {
    const [, title, lines, lookedUp] = row;
    const entries = entriesOf(row);
    expect(sent(title, lines, entries)).toEqual({
      lines: entries,
      withheld: lookedUp.length - entries.length,
    });
  });

  // protects=with no answer from the model, the shape decides alone: an entry it confirms is sent, and an entry it doesn't is counted as not sent, never dropped unsaid; fails_when=a row sends other lines than its shape confirms, or the count misses one
  test.each(ENTRY_CASES)("model silent: %s", (name, title, lines, lookedUp) => {
    const expected = SHAPE_SENDS_LESS[name] ?? lookedUp;
    expect(sent(title, lines, null)).toEqual({
      lines: expected,
      withheld: lookedUp.length - expected.length,
    });
  });

  // protects=with no answer from the model, no sentence of the case table is sent: its shape keeps each out; fails_when=a sentence, a lead-in line or a numbered line out of the numbering is sent
  test.each(SENTENCE_CASES)("model silent: %s", (_, title, lines, lookedUp, entries) => {
    expect(sent(title, lines, null)).toEqual({
      lines: entries,
      withheld: lookedUp.length - entries.length,
    });
  });

  // protects=what is left over, said in the description: with no answer, a sentence shaped as a one-author entry is sent as main sends it; fails_when=the shape reading changes, and this row should be looked at again
  test.each(MODEL_CASES)("model silent: %s", (_, title, lines, lookedUp) => {
    expect(sent(title, lines, null)).toEqual({ lines: lookedUp, withheld: 0 });
  });

  /** As a PDF prints a numbered line, which Markdown would read as its own list's number. */
  const asPrinted = (text: string) => text.replace(/^(\d+)\./, "$1\\.");

  // protects=the issue's four sentences, in English and Chinese, through a file's Check and Check references: the model is asked about each, none is sent to a service or shown as a reference, each is checked as a sentence, and every entry is looked up; fails_when=a sentence is sent or listed, an entry isn't, or a sentence goes unchecked
  test.each([
    [
      "English",
      PROSE,
      [
        "Smith, J. (2025) reported that 511 vessels called at Berth 1.",
        "J. Smith reported that 511 vessels called at Berth 1 in 2025.",
      ],
      "The sources below were checked against the 2025 maritime register.",
      [`[1] ${A}`, `[2] ${B}`],
      `1. ${RECOMMENDATION}`,
      [A, B],
      ["Berth", "maritime register", "shore power"],
    ],
    [
      "Chinese",
      ZH_PROSE,
      [
        "张三, 李四 (2025) 报告称 511 艘船停靠一号泊位。",
        "李四, 王五 (2024) 发现二号泊位的疏浚已于五月完成。",
      ],
      "以下文献均已与 2025 年海事登记册核对。",
      [`[1] ${ZA}`, `[2] ${ZB}`],
      `1. ${ZH_RECOMMENDATION}`,
      [ZA, ZB],
      ["泊位", "海事登记册", "岸电"],
    ],
  ] as const)(
    "the issue's sentences are checked, never sent (%s)",
    async (_, prose, [sentence, other], leadIn, numbered, numberedLine, plain, words) => {
      const paragraphs = [
        "# Harbour report",
        ...prose,
        "## Literature",
        sentence,
        other,
        "## References",
        leadIn,
        ...numbered,
        asPrinted(numberedLine),
        "## Bibliography",
        ...plain,
        sentence,
      ];
      const {
        asked,
        checked,
        lookedUp,
        sent: requests,
      } = await checkFile(paragraphs, reader, {
        lookUp: true,
      });
      const lines = [sentence, other, leadIn, asPrinted(numberedLine)];
      for (const line of [sentence, other, leadIn, numberedLine]) {
        expect(asked.some((text) => text.includes(line.slice(3)))).toBe(true);
      }
      expect(checked).toEqual(expect.arrayContaining([...prose, ...lines]));
      expect(lookedUp).toHaveLength(numbered.length + plain.length);
      for (const reference of lookedUp) {
        expect([...numbered, ...plain].some((entry) => entry.includes(reference))).toBe(true);
      }
      expect(requests.length).toBeGreaterThan(0);
      for (const word of words) {
        expect(requests.filter((request) => request.includes(word))).toEqual([]);
      }
    },
    60_000,
  );

  // protects=a model that gives no answer about the list leaves the lookup to the shape alone: the issue's sentences still aren't sent, and the entries are; fails_when=a sentence is sent once the model is silent
  test("a model silent about the list sends no sentence", async () => {
    const silent = (_: readonly Asked[]) => undefined;
    const { lookedUp, sent: requests } = await checkFile(
      [
        "# Harbour report",
        ...PROSE,
        "## References",
        A,
        B,
        "Smith, J. (2025) reported that 511 vessels called at Berth 1.",
      ],
      silent,
      { lookUp: true },
    );
    expect(lookedUp).toHaveLength(2);
    expect(requests.filter((request) => request.includes("vessels"))).toEqual([]);
  }, 60_000);
});

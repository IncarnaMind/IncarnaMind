/**
 * Which lines of a reference list the reference check sends (#4382): each the model that ran the
 * file's Check named as an entry, and, where it wasn't asked, each whose shape is an entry's. No
 * sentence under a References heading goes out or is shown as a reference; one not sent is checked
 * as a sentence, and the lines not sent are counted for the User. Each row of the case table, with
 * the model's answers right and with the model silent, then the issue's sentences through a file's
 * Check and Check references, the services the local stand-in.
 */
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  numberedAsks,
  type ReferenceAsk,
  referenceOfferIn,
} from "../../src/core/answers/checks/referenceEntries";
import { referenceQuestionsOf } from "../../src/core/answers/checks/referenceQuestions";
import { MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../src/core/api";
import {
  type ReferenceAnswers,
  readReferenceAnswers,
  referenceCandidatesOf,
  referenceProposalOf,
  referencesToSend,
  writeReferenceAnswers,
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
import {
  ALDRIDGE,
  type Asked,
  BHATIA,
  COLE,
  checkFile,
  every,
  PROSE,
  reader,
  ZH_PROSE,
} from "../helpers/referenceLists";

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
          answered: new Set(candidates.flatMap(({ keys }) => keys)),
          named: new Set(
            candidates
              .filter(({ blockId }) => named.includes(Number(blockId)))
              .flatMap(({ keys }) => keys),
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

  // protects=a sentence under a References heading, a line leading into the list or a numbered line out of its numbering is never sent when the model reads it as a sentence, and no line says it may be a reference; fails_when=one is sent or counted, or an entry beside it isn’t sent
  test.each(SENTENCE_CASES)("named: %s", (_, title, lines, __, entries) => {
    expect(sent(title, lines, entries)).toEqual({ lines: entries, withheld: 0 });
  });

  // protects=a sentence shaped as an entry, a full name with a middle initial, is the model's to name: one that reads it as a sentence keeps it from the lookup; fails_when=it is sent though the model didn't name it
  test.each(MODEL_CASES)("named: %s", (...row) => {
    const [, title, lines] = row;
    const entries = entriesOf(row);
    expect(sent(title, lines, entries)).toEqual({ lines: entries, withheld: 0 });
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
        "## References",
        leadIn,
        ...numbered,
        asPrinted(numberedLine),
        "## Literature",
        sentence,
        other,
        "## Bibliography",
        ...plain,
        sentence,
      ];
      const {
        asked,
        checked,
        lookedUp,
        withheld,
        sent: requests,
      } = await checkFile(paragraphs, reader, {
        lookUp: true,
      });
      expect(withheld).toBe(0);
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
    const {
      lookedUp,
      withheld,
      sent: requests,
    } = await checkFile(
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
    expect(withheld).toBe(1);
  }, 60_000);

  /** A numbered entry over two paragraphs, then one more entry, as a reference list holds them. */
  const WRAPPED = [
    "[1] Aldridge, A. (2001). Coastal sediment record.",
    "Journal of Maritime Studies, 14(2), 45-62.",
    `[2] ${B}`,
  ];

  // protects=an answer stands only for the words the model was shown: after an edit to any paragraph of an entry, a later one too, the lookup reads that entry as it does with no answer, whatever the model said of it before; fails_when=an earlier answer still decides for the edited entry
  test.each([
    ["named", ["0", "1", "2"]],
    ["called a sentence", ["2"]],
  ])("an edit to a later paragraph of an entry the model %s is no answer", (_, named) => {
    const blocks = listOf("References", WRAPPED);
    const doc = new Y.Doc();
    const shown = blocks.filter(({ id }) => /^\d+$/.test(id));
    writeReferenceAnswers(
      doc.getMap(MIND_SETTINGS_FIELD),
      shown.map(({ id, text }) => ({ blockId: id, full: text })),
      new Set(named),
      new Map(blocks.map(({ id, text }) => [id, text])),
    );
    const edited = blocks.map((block) =>
      block.id === "1"
        ? { ...block, text: "team note: the crew should advance departure." }
        : block,
    );
    const sends = (answers: ReferenceAnswers) =>
      referencesToSend(referenceCandidatesOf(edited), answers);
    const silent = sends({ answered: new Set(), named: new Set() });
    const after = sends(readReferenceAnswers(doc));
    expect(after.references.filter(({ blockId }) => blockId === "0")).toEqual(
      silent.references.filter(({ blockId }) => blockId === "0"),
    );
  });

  // protects=an entry over two paragraphs, asked about for the lookup alone, is asked about by each of them, and sent with those the model named: a sentence after it doesn't go out with it, nor keep it back; fails_when=the two are asked about as one, the entry isn't sent, or a paragraph the model didn't name is
  test("an entry over two paragraphs is asked about by each and sent as far as it is named", async () => {
    const lines = [
      "Cole, M. (2019). Widgets and the tide. In: Maritime Studies. Berlin:",
      "Springer,",
    ];
    const file = ["# Harbour report", ...PROSE, "## References", ...lines];
    const whole = await checkFile(file, every, { lookUp: true });
    expect(whole.asked).toEqual(lines);
    expect(whole.toSend).toEqual([lines.join(" ")]);
    expect(whole.lookedUp).toHaveLength(1);
    const first = await checkFile(file, reader, { lookUp: true });
    expect(first.toSend).toEqual([lines[0]]);
    expect(first.sent.filter((request) => request.includes("Springer"))).toEqual([]);
  }, 60_000);

  // protects=an answer naming a number no line was asked by is no answer: the shape decides for that page, so real entries are still looked up, and none is left out of the sentence check on it; fails_when=a stray number makes every entry count as a sentence
  test.each([[[999]], [[1, 999]]])(
    "an answer of %j is no answer",
    async (answer) => {
      const { lookedUp, leftOut, withheld } = await checkFile(
        ["# Harbour report", ...PROSE, "## References", ALDRIDGE, BHATIA],
        () => answer,
        { lookUp: true },
      );
      expect(lookedUp).toHaveLength(2);
      expect(leftOut).toBe(0);
      expect(withheld).toBe(0);
    },
    60_000,
  );

  /**
   * A file's list kept in a Y document, and its reference questions as a check's report answers
   * them from an AI's own app, for an answer to land after the list was edited, or after an earlier
   * one.
   */
  function answering(lines: readonly string[]) {
    const doc = new Y.Doc();
    let blocks = listOf("References", lines);
    const questions = referenceQuestionsOf(
      {
        edit: (_mindId, change) => change(doc.getXmlFragment(MIND_CONTENT_FIELD)),
        editSettings: (_mindId, change) => change(doc.getMap(MIND_SETTINGS_FIELD)),
      },
      () => ({ lines: [], proposal: referenceProposalOf(blocks), skipped: new Set<string>() }),
      () => "",
    );
    return {
      asks(): ReferenceAsk[] {
        const open = blocks.map(({ id }) => ({ blockId: id }));
        const offered = referenceOfferIn(
          referenceProposalOf(blocks),
          undefined,
          open,
          new Set(open),
          ({ blockId }) => blockId,
        );
        return numberedAsks(offered?.offer ?? []);
      },
      answer: (asks: readonly ReferenceAsk[], answer: unknown) => {
        questions.answerDirect("mind", asks, answer);
      },
      edit(id: string, text: string) {
        blocks = blocks.map((block) => (block.id === id ? { ...block, text } : block));
      },
      sent: () =>
        referencesToSend(referenceCandidatesOf(blocks), readReferenceAnswers(doc)).references.map(
          ({ blockId }) => blockId,
        ),
    };
  }

  // protects=a Block of several entries named whole, as an answer kept before entries were asked about one by one, still sends each of them (#4244); fails_when=such an answer is read by the entries' own names alone and they drop out of the lookup
  test("a Block named whole sends each entry in it", () => {
    const lines = [ALDRIDGE, `${BHATIA} ${COLE}`];
    expect(sent("References", lines, [0, 1])).toEqual({ lines: [0, 1, 1], withheld: 0 });
    expect(sent("References", lines, [0]).lines).toEqual([0]);
  });

  // protects=an answer naming two entries, one of which was edited before the answer landed, still names the other: its number was asked by on that page; fails_when=the unchanged entry is kept as called a sentence and not looked up
  test("an answer about an edited entry still names the entry beside it", () => {
    const list = answering(WRAPPED);
    const asks = list.asks();
    expect(asks.map(({ text }) => text)).toEqual(WRAPPED);
    list.edit("1", "team note: the crew should advance departure.");
    list.answer(asks, [1, 2, 3]);
    expect(list.sent()).toContain("2");
  });

  // protects=a page answered with a number it never asked by is no answer for that page, whatever an earlier page said: the lookup reads its entries by their shape; fails_when=an earlier answer still keeps real entries from the lookup
  test("a bad answer after an earlier one leaves the entries to their shape", () => {
    const list = answering([ALDRIDGE, BHATIA]);
    const asks = list.asks();
    list.answer(asks, []);
    expect(list.sent()).toEqual([]);
    list.answer(asks, [1, 999]);
    expect(list.sent()).toEqual(["0", "1"]);
  });

  // protects=a line leading into a later list, which main never sends, is not sent though the model names every line it is asked about; fails_when=the lead-in goes to a service
  test("a lead-in to a later list is never sent", async () => {
    const leadIn = "The BLUEORCHARD crew reviewed the 2025 maritime register before departure.";
    const { sent: requests, lookedUp } = await checkFile(
      [
        "# Harbour report",
        ...PROSE,
        "## Literature",
        COLE,
        "## References",
        leadIn,
        ALDRIDGE,
        BHATIA,
      ],
      every,
      { lookUp: true },
    );
    expect(lookedUp.length).toBeGreaterThan(0);
    expect(requests.filter((request) => request.includes("BLUEORCHARD"))).toEqual([]);
  }, 60_000);
});

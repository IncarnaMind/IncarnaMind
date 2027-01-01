/**
 * A file's Check leaves its reference list out of the sentences it checks (#4244): the reference
 * check's parser proposes the entries that sit beside another, the first page hands them to the
 * User's own AI, which says in the report it makes anyway which are entries, and only a Block both
 * agree on is left out, counted on the file's card. Through the core's public interface, with the
 * scripted model standing in for the User's own AI.
 */

import { beforeAll, describe, expect, test } from "vitest";
import type { AgentCheckTask, AgentReported } from "../../src/core/agents/access";
import { ANTIGRAVITY_RESULT_BYTES } from "../../src/core/agents/hostResultLimits";
import { referencesLeftOutOf } from "../../src/renderer/src/editor/referencesLeftOut";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { readReferenceAnswers } from "../../src/shared/referenceEntries";
import { buildAgentShim, connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import { BETWEEN, ZH_BETWEEN } from "../helpers/referenceListCases";
import {
  ALDRIDGE,
  type Answer,
  BHATIA,
  COLE,
  checkFile,
  every,
  LOG,
  type Page,
  PROSE,
  reader,
  ZH,
  ZH_PROSE,
} from "../helpers/referenceLists";
import { stable } from "../helpers/transcript";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

/** Sentences that name an author and a year and say what was found, as no entry does. */
const SMITHS = [
  "J. Smith reported that 511 vessels called at Berth 1 in 2025.",
  "J. Smith reviewed the harbour data for 2025 and found 511 calls at Berth 1.",
  "Smith, J. (2025) reported that 511 vessels called at Berth 1.",
  "Smith, J. reviewed the 2025 harbour data and found 511 calls at Berth 1.",
] as const;
const ZHANG = "张三, 李四 (2025) 报告称 511 艘船停靠一号泊位。";
/** Two entries as an author-date list writes them, with no number. */
const UNNUMBERED = [ALDRIDGE, BHATIA].map((entry) => entry.replace(/^\[\d+\] /, ""));

describe("a file's Check leaves its reference list out of its sentences (#4244)", () => {
  test.each([
    [
      "English",
      false,
      "# References",
      PROSE,
      (n: number) => `[${n}] Smith, J. (2024). Harbour Research ${n}. Maritime Press, 1(2), 1-10.`,
    ],
    [
      "Chinese",
      false,
      "# 参考文献",
      ZH_PROSE,
      (n: number) => `[${n}] 张三. 港口调查第${n}号[J]. 海洋科学, 2024, 1(2): 1-10.`,
    ],
    [
      "English without an answer",
      true,
      "# References",
      PROSE,
      (n: number) => `[${n}] Smith, J. (2024). Harbour Research ${n}. Maritime Press, 1(2), 1-10.`,
    ],
    [
      "Chinese without an answer",
      true,
      "# 参考文献",
      ZH_PROSE,
      (n: number) => `[${n}] 张三. 港口调查第${n}号[J]. 海洋科学, 2024, 1(2): 1-10.`,
    ],
  ])(
    "asks once more about an empty reference answer in %s",
    async (_language, missing, heading, prose, makeEntry) => {
      const entries = Array.from({ length: 6 }, (_, at) => makeEntry(at + 1));
      const body = [
        ...prose,
        ...Array.from(
          { length: 12 },
          (_, n) =>
            `Berth ${n + 10} handled vessels ${"safely and without delays ".repeat(45)}in 2025.`,
        ),
      ];
      let answers = 0;
      const run = await checkFile(
        ["# Coastal overview", ...body, heading, ...entries],
        (asked) => {
          answers++;
          return answers === 1 ? (missing ? undefined : []) : every(asked);
        },
        { apart: 1000 },
      );
      expect(answers).toBe(2);
      expect(run.asked).toEqual([...entries, ...entries]);
      expect(run.checked).toEqual(body);
      for (const sentence of body)
        expect(run.drawn.filter((text) => text === sentence)).toHaveLength(1);
      expect(run.leftOut).toBe(entries.length);
    },
    120_000,
  );

  test("two empty reference answers leave every entry to be checked", async () => {
    const entries = Array.from(
      { length: 6 },
      (_, n) => `[${n + 1}] Smith, J. (2024). Harbour Research ${n}. Maritime Press, 1(2), 1-10.`,
    );
    const body = [
      ...PROSE,
      ...Array.from(
        { length: 12 },
        (_, n) =>
          `Berth ${n + 10} handled vessels ${"safely and without delays ".repeat(45)}in 2025.`,
      ),
    ];
    let answers = 0;
    const run = await checkFile(
      ["# Coastal overview", ...body, "# References", ...entries],
      () => {
        answers++;
        return [];
      },
      { apart: 1000 },
    );
    expect(answers).toBe(2);
    expect(run.leftOut).toBe(0);
    expect(run.checked).toEqual([...body, ...entries]);
  }, 120_000);

  test("an empty answer about four entries is not asked again", async () => {
    const entries = Array.from(
      { length: 4 },
      (_, n) => `[${n + 1}] Smith, J. (2024). Harbour Research ${n}. Maritime Press, 1(2), 1-10.`,
    );
    const body = [
      ...PROSE,
      ...Array.from(
        { length: 12 },
        (_, n) =>
          `Berth ${n + 10} handled vessels ${"safely and without delays ".repeat(45)}in 2025.`,
      ),
    ];
    let answers = 0;
    const run = await checkFile(
      ["# Coastal overview", ...body, "# References", ...entries],
      () => {
        answers++;
        return [];
      },
      { apart: 1000 },
    );
    expect(answers).toBe(1);
    expect(run.leftOut).toBe(0);
    expect(run.checked).toEqual([...body, ...entries]);
  }, 120_000);

  test("an unanswered list is checked when no other sentence remains", async () => {
    const entries = Array.from(
      { length: 6 },
      (_, n) => `[${n + 1}] Smith, J. (2024). Harbour Research ${n}. Maritime Press, 1(2), 1-10.`,
    );
    const run = await checkFile(
      ["# Coastal overview", ...PROSE, "# References", ...entries],
      () => [],
      { apart: 1000 },
    );
    expect(run.leftOut).toBe(0);
    expect(run.checked).toEqual([...PROSE, ...entries]);
    expect(run.asked.length).toBeLessThanOrEqual(12);
  }, 120_000);

  test.each([5, 6])(
    "%i entries in one paragraph count for the retry",
    async (count) => {
      const entries = Array.from(
        { length: count },
        (_, n) => `[${n + 1}] Smith, J. (2024). Harbour Research ${n}. Maritime Press, 1(2), 1-10.`,
      );
      const body = [
        ...PROSE,
        ...Array.from(
          { length: 12 },
          (_, n) =>
            `Berth ${n + 10} handled vessels ${"safely and without delays ".repeat(45)}in 2025.`,
        ),
      ];
      let answers = 0;
      const run = await checkFile(
        ["# Coastal overview", ...body, "# References", entries.join(" ")],
        (asked) => {
          answers++;
          return answers === 1 ? [] : every(asked);
        },
        { apart: 1000 },
      );
      expect(answers).toBe(2);
      expect(run.asked).toEqual([...entries, ...entries]);
      expect(run.checked).toEqual(body);
      expect(run.leftOut).toBe(entries.length);
    },
    120_000,
  );

  test("prose under References stays checkable after an empty answer", async () => {
    const prose = Array.from(
      { length: 6 },
      (_, n) => `Smith, J. (2025) reported that ${511 + n} vessels called at Berth 1.`,
    );
    let answers = 0;
    const run = await checkFile(
      ["# Coastal overview", ...PROSE, "# References", ...prose],
      () => {
        answers++;
        return [];
      },
      { apart: 1000 },
    );
    expect(answers).toBeLessThanOrEqual(2);
    expect(run.leftOut).toBe(0);
    expect(run.checked).toEqual([...PROSE, ...prose]);
  }, 120_000);

  // protects=a file with no reference list is checked exactly as before #4244; fails_when=a page or report it is given differs by a byte from main's
  test("a file with no reference list is given the very pages it was given before", async () => {
    const { steps, record, asked, leftOut } = await checkFile(
      [
        "# Harbour report",
        ...PROSE,
        "[1] Aldridge, A. (2001). Coastal Sediment Record. Maritime Press, 14(2), 45-62.",
      ],
      reader,
      { rulesOnPages: true },
    );
    expect(asked).toEqual([]);
    expect(leftOut).toBe(0);
    await expect(stable([...steps, { record }])).toMatchFileSnapshot(
      "../fixtures/file-check-references/no-list.json.snap",
    );
  });

  // protects=entries side by side that the model names are left out of the sentences and counted, the prose and heading still checked; fails_when=an entry is judged as a sentence, the count is off, or the heading is counted
  test("entries side by side that the model names are left out and counted; the prose is checked", async () => {
    const paragraphs = ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE];
    const { end, runs, asked, checked, marked, leftOut } = await checkFile(paragraphs);
    expect(end).toMatchObject({ outcome: "landed", problem: null });
    expect(runs).toBe((await checkFile(["# Harbour report", ...PROSE, "# References"])).runs);
    expect(asked).toEqual([ALDRIDGE, BHATIA, COLE]);
    expect(checked).toEqual(PROSE);
    expect(marked).toEqual(PROSE);
    expect(leftOut).toBe(3);
  });

  // protects=a wrapped entry is one entry with its lines when the model names them all, and a line it omits is checked alone; fails_when=a wrapped entry counts twice, or a line the model didn't name goes unchecked
  test("a wrapped entry counts once with all its lines; a line the model omits is checked", async () => {
    const wrapped = [
      "Cole, M. (2019). Widgets and the tide. In: Maritime Studies. Berlin:",
      "Springer,",
      "Smith, J. (2020). Harbour sediment transport. Marine Geology, 14(2), 1-10.",
      "Jones, K. (2021). Coastal currents in winter. Ocean Science. doi:10.5555/winter.2021",
    ];
    const paragraphs = ["# Harbour report", ...PROSE, "# References", ...wrapped];
    const whole = await checkFile(paragraphs, every);
    expect(whole.checked).toEqual(PROSE);
    expect(whole.leftOut).toBe(3);

    const omitted = await checkFile(paragraphs, (asked) =>
      every(asked.filter(({ text }) => text !== "Springer,")),
    );
    expect(omitted.checked).toEqual([...PROSE, "Springer,"]);
    expect(omitted.leftOut).toBe(3);
  });

  // protects=an entry that goes on into a short Block is left out with it, counted once, and a Block after it longer than the model is shown is checked whatever the model says; fails_when=a Block the model saw only in part is left out, or the count misses an entry left out
  test("an entry going on into another Block is left out with it, but for a long one", async () => {
    const middle = "[2] Bhatia, B. (2004). Harbour Dredging Survey.";
    const goingOn = (times: number) =>
      `journal of maritime sediment transport${", records of the northern quays".repeat(times)}, 8(1), 10-22.`;
    const [short, long] = [goingOn(1), goingOn(7)];
    expect([short.length <= 200, long.length > 200]).toEqual([true, true]);
    const listed = (rest: string) =>
      checkFile(
        ["# Harbour report", ...PROSE, "# References", ALDRIDGE, middle, rest, COLE],
        every,
      );

    const whole = await listed(short);
    expect(whole.asked).toEqual([ALDRIDGE, middle, short, COLE]);
    expect(whole.checked).toEqual(PROSE);
    expect(whole.leftOut).toBe(3);

    const part = await listed(long);
    // Asked about for the lookup alone (#4382), as long Blocks are shown: it is checked all the same.
    expect(part.asked).toEqual([
      ALDRIDGE,
      middle,
      expect.stringMatching(/^journal of maritime.* … .*10-22\.$/),
      COLE,
    ]);
    expect(part.checked).toEqual([...PROSE, long]);
    expect(part.leftOut).toBe(3);
    expect(part.toSend).toEqual([ALDRIDGE, `${middle} ${long}`, COLE]);
  });

  // protects=two short entries in one Block are asked about one by one, each by its own words, and left out together when both are named, each counted (#4244); fails_when=the Block is asked about once by all its words, or is checked
  test("two entries in one Block are asked about one by one", async () => {
    const both =
      "[1] Aldridge, A. (2001). Coastal Record. Press. [2] Bhatia, B. (2004). Dredging Survey. Ocean.";
    const after = "Berth 3 handled 120 vessels in 2025.";
    const { asked, checked, leftOut } = await checkFile(
      ["# Harbour report", ...PROSE, "# References", both, "# Appendix", after],
      every,
    );
    expect(asked).toEqual([
      "[1] Aldridge, A. (2001). Coastal Record. Press.",
      "[2] Bhatia, B. (2004). Dredging Survey. Ocean.",
    ]);
    expect(checked).toEqual([...PROSE, after]);
    expect(leftOut).toBe(2);
  });

  // protects=a Block longer than the model is shown is asked about, its start and end shown, when the whole Block is one entry; a long Block of several is left out when the model saw every word of each and named each, and is checked when one of them is too long to show whole (#4244); fails_when=a sentence hidden in the middle of an entry the model saw cut goes unchecked with a Block of several, or a long entry is shown cut with its end hidden
  test("a long Block of one entry is shown by its start and end, and one of several by each entry", async () => {
    const long = (n: number) =>
      `[${n}] Aldridge, A., Bhatia, B. and Cole, M. (${2000 + n}). Coastal sediment transport and harbour dredging records for berth ${n}, a long-run survey of the northern quays. Journal of Maritime Studies, ${n}(2), 10-30. doi:10.5555/jms.${2000 + n}.${n}`;
    const merged = [
      "[3] Dunn, D. (2011). Tide gauges at Berth 3 and the northern quay. Ocean Journal, 2(1), 1-9.",
      "[4] Evans, E. (2012). Quay walls of the old harbour. Ocean Journal, 3(1), 10-19.",
      "[5] Ford, F. (2013). Berth 5 in winter storms. Ocean Journal, 4(1), 20-29.",
    ].join(" ");
    const [first, second] = [long(1), long(2)];
    expect([first.length, second.length, merged.length].every((each) => each > 200)).toBe(true);
    const { asked, checked, leftOut } = await checkFile(
      ["# Harbour report", ...PROSE, "# References", first, second, merged],
      every,
    );
    expect(asked).toHaveLength(5);
    expect(asked.slice(2).join(" ")).toBe(merged);
    for (const [shown, entry] of [
      [asked[0] ?? "", first],
      [asked[1] ?? "", second],
    ] as const) {
      expect(shown).toContain(" … ");
      expect(entry.startsWith(shown.split(" … ")[0] ?? "")).toBe(true);
      expect(entry.endsWith(shown.split(" … ")[1] ?? "")).toBe(true);
      expect([...shown].length).toBeLessThanOrEqual(203);
    }
    expect(checked).toEqual(PROSE);
    expect(leftOut).toBe(5);

    const cut = `[3] Dunn, D. (2011). Tide gauges at Berth 3. Ocean Journal, 2(1), 1-9. ${long(4)}`;
    const oneCut = await checkFile(
      ["# Harbour report", ...PROSE, "# References", first, second, cut],
      every,
    );
    expect(oneCut.asked).toHaveLength(4);
    expect(oneCut.checked).toEqual([...PROSE, cut]);
    expect(oneCut.leftOut).toBe(2);
  });

  // protects=a sentence that is a paragraph of its own between two entries, which the model doesn't name, is checked, and the entries beside it are still left out, counted and sent without its words; fails_when=it goes unchecked with the entry before it, the card's count is off, or the entry before it is neither checked nor looked up
  test.each([
    [
      "English",
      ["# Harbour report", ...PROSE, "# References"],
      [ALDRIDGE, BHATIA],
      ["1. Recommendation: upgrade shore power at Berth 1 next year.", ...BETWEEN],
    ],
    [
      "Chinese",
      ["# 港口报告", ...ZH_PROSE, "# 参考文献"],
      [ZH[0], ZH[1]],
      ["1. 建议：明年为一号泊位升级岸电设备。", ...ZH_BETWEEN],
    ],
  ] as const)(
    "a sentence between two entries is checked (%s)",
    async (_, before, [first, second], sentences) => {
      for (const sentence of sentences) {
        const { checked, marked, leftOut, toSend } = await checkFile([
          ...before,
          first,
          sentence,
          second,
        ]);
        const judged = [...before.filter((line) => !line.startsWith("#")), sentence];
        expect({ sentence, checked, marked, leftOut, toSend }).toEqual({
          sentence,
          checked: judged,
          marked: judged,
          leftOut: 2,
          toSend: [first, second],
        });
      }
    },
    180_000,
  );

  // protects=what the parser doesn't propose is checked whatever the model says, even one that names every Block it is asked about: a lone entry, prose before the entries, author-led prose, a one-word line and Korean or Thai after them; each the lookup may send is asked about for the lookup alone (#4382); fails_when=any of them is left out unjudged, or a line the lookup can't send is asked about
  test.each([
    ["a careful reader", reader],
    ["a model that names every Block", every],
  ])(
    "a lone entry and lines before or after the entries are checked (%s)",
    async (_, answer) => {
      const lone = await checkFile(
        ["# Harbour report", ...PROSE, "# References", ALDRIDGE],
        answer,
      );
      expect(lone.asked).toEqual([ALDRIDGE]);
      expect(lone.checked).toEqual([...PROSE, ALDRIDGE]);
      expect(lone.leftOut).toBe(0);

      const verified = "The sources below were checked against the 2025 maritime register.";
      const smith = "Smith, J. later reported that 511 vessels called at Berth 1 in 2025.";
      const korean = "부산항은 2025년에 511척의 선박을 받았다.";
      const thai = "ท่าเรือรับเรือ 511 ลำในปี 2025";
      for (const [lines, after] of [
        [[verified, ALDRIDGE, BHATIA], [verified]],
        [[ALDRIDGE, BHATIA, smith], [smith]],
        [[ALDRIDGE, BHATIA, "Thanks."], ["Thanks."]],
        [[ALDRIDGE, BHATIA, korean], [korean]],
        [[ALDRIDGE, BHATIA, thai], [thai]],
      ] as const) {
        const { asked, checked, leftOut } = await checkFile(
          ["# Harbour report", ...PROSE, "# References", ...lines],
          answer,
        );
        expect({ lines, asked }).toEqual({
          lines,
          asked: expect.arrayContaining([ALDRIDGE, BHATIA]),
        });
        expect(asked.every((each) => lines.some((line) => line === each))).toBe(true);
        expect({ lines, checked }).toEqual({ lines, checked: [...PROSE, ...after] });
        expect(leftOut).toBe(2);
      }
    },
    60_000,
  );

  // protects=an entry the model misses is checked, and one it names alone still left out; fails_when=a missed entry goes unjudged
  test("an entry the model misses is checked", async () => {
    const paragraphs = ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE];
    const { checked, leftOut } = await checkFile(paragraphs, (asked) =>
      reader(asked.filter(({ text }) => text !== BHATIA)),
    );
    expect(checked).toEqual([...PROSE, BHATIA]);
    expect(leftOut).toBe(2);
  });

  // protects=an entry is left out by its Block, never by its words: the other of two entries with the same words stays to check unless the model names it too; fails_when=naming one entry leaves out its twin unjudged
  test("of two entries with the same words, only the one the model names is left out", async () => {
    const paragraphs = ["# Harbour report", ...PROSE, "# References", ALDRIDGE, ALDRIDGE, COLE];
    const linesOf = (run: { drawn: string[] }) =>
      run.drawn.filter((line) => ALDRIDGE.includes(line)).length;
    const both = await checkFile(paragraphs);
    expect(both.asked).toEqual([ALDRIDGE, ALDRIDGE, COLE]);
    expect(linesOf(both)).toBe(0);
    expect(both.leftOut).toBe(3);
    expect(both.counted.filter((line) => ALDRIDGE.includes(line))).toEqual([]);

    const first = await checkFile(paragraphs, (asked) => [
      asked.findIndex(({ text }) => text === ALDRIDGE) + 1,
      ...reader(asked.filter(({ text }) => text === COLE)),
    ]);
    const neither = await checkFile(paragraphs, () => []);
    expect(linesOf(first)).toBeGreaterThan(0);
    expect(linesOf(neither)).toBe(2 * linesOf(first));
    expect(first.leftOut).toBe(2);
    const counts = (run: { counted: string[] }) =>
      run.counted.filter((line) => ALDRIDGE.includes(line));
    expect(counts(first).length).toBeGreaterThan(0);
    expect(counts(neither)).toEqual([...counts(first), ...counts(first)]);
  });

  // protects=an entry left out never takes a sentence of the body with the same words with it, whether the body repeats the whole entry or one of its sentences; fails_when=the body's copy goes unjudged
  test("an entry the body repeats word for word is left out, and the body's copy is checked", async () => {
    const said = "Sea levels at Berth 1 rose 4 cm in 2025.";
    const repeating = `[3] Cole, M. (2019). ${said} Journal of Maritime Studies, 3(2), 5-9.`;
    const paragraphs = [
      "# Harbour report",
      ...PROSE,
      said,
      BHATIA,
      "# References",
      ALDRIDGE,
      BHATIA,
      repeating,
    ];
    const run = await checkFile(paragraphs);
    expect(run.asked).toEqual([ALDRIDGE, BHATIA, repeating]);
    expect(run.leftOut).toBe(3);
    expect(run.drawn.filter((line) => line === said)).toEqual([said]);
    expect(run.drawn.filter((line) => BHATIA.includes(line)).join(" ")).toBe(BHATIA);
    expect(run.counted.filter((line) => line === said)).toEqual([said]);
    expect(run.counted.filter((line) => ALDRIDGE.includes(line))).toEqual([]);
    const counts = ({ counted }: { counted: string[] }) =>
      counted.filter((line) => BHATIA.includes(line));
    const none = await checkFile(paragraphs, () => []);
    expect(counts(run).length).toBeGreaterThan(0);
    expect(counts(none)).toEqual([...counts(run), ...counts(run)]);
  });

  // protects=a sentence of the body repeated inside the list's run is left out there only when the model names it, and its copy in the body is checked either way; fails_when=leaving the copy in the list out skips the body's copy
  test("a sentence of the body repeated inside the list is left out there alone", async () => {
    const said = "Sea levels at Berth 1 rose 4 cm in 2025.";
    const paragraphs = [
      "# Harbour report",
      ...PROSE,
      said,
      "# References",
      ALDRIDGE,
      said,
      BHATIA,
      COLE,
    ];
    const named = await checkFile(paragraphs, every);
    expect(named.asked).toContain(said);
    expect(named.drawn.filter((line) => line === said)).toEqual([said]);
    const notNamed = await checkFile(paragraphs);
    expect(notNamed.drawn.filter((line) => line === said)).toEqual([said, said]);
  });

  // protects=no answer, a bad answer, numbers never asked about, or the model naming more than it was shown leave nothing out: a list with a number no Block was asked by is no answer (#4382); fails_when=a reference list goes unjudged on an answer the code can't confirm
  test("an answer of nothing, a bad one or numbers never asked about leaves everything checked", async () => {
    const paragraphs = ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE];
    for (const answer of [
      () => undefined,
      () => [],
      () => "1, 2, 3",
      () => ["1", "2"],
      () => [1.5, 2.5],
      () => [0, 4, 7, 99],
    ] satisfies Answer[]) {
      const { checked, leftOut } = await checkFile(paragraphs, answer);
      expect(checked).toEqual([...PROSE, ALDRIDGE, BHATIA, COLE]);
      expect(leftOut).toBe(0);
    }

    const beyond = await checkFile(paragraphs, (asked) => [...every(asked), 4, 5, 6, 99]);
    expect(beyond.checked).toEqual([...PROSE, ALDRIDGE, BHATIA, COLE]);
    expect(beyond.leftOut).toBe(0);
  });

  // protects=a Note's own numbered list, whose numbers are not in its text, ends the entry above it: an item between two entries is checked, even by a model that names every Block it is asked about; fails_when=the Block loses that it opens an item, and its sentence is left out with the entry
  test.each([
    ["English", "# References", ALDRIDGE, "1. Shore Power Plan for Berth 1.", BHATIA],
    ["Chinese", "# 参考文献", ZH[0], "1. 一号泊位岸电升级计划。", ZH[1]],
  ])(
    "a Note's numbered item between two entries is checked, not left out with the one above (%s)",
    async (_, heading, first, item, second) => {
      const { asked, checked, leftOut } = await checkFile(
        ["# Harbour report", ...PROSE, heading, first, item, second],
        every,
      );
      expect(asked).toEqual([first, second]);
      expect(checked).toEqual([...PROSE, item]);
      expect(leftOut).toBe(2);
    },
  );

  // protects=a list longer than one page is asked over the pages that follow, every entry left out once and counted once, whether the runs start together or one after another, though its entries share lines word for word; and entries still to ask about start no run of their own; fails_when=entries past the first page are judged as sentences, asked twice, counted twice, or the check starts more runs than its prose alone does
  test.each([
    ["together", 0],
    ["one after another", 2_000],
  ])(
    "a long list is asked over several pages, each entry counted once (runs start %s)",
    async (_, apart) => {
      const entries = Array.from(
        { length: 300 },
        (_, at) =>
          `[${at + 1}] Aldridge, A., Bhatia, B. and Cole, M. (${2000 + (at % 24)}). Coastal sediment record ${at + 1} for the northern harbour berths. Maritime Press, 14(2), 45-62.`,
      );
      const prose = Array.from(
        { length: 40 },
        (_, at) => `Berth ${at + 1} handled ${500 + at} vessels in 2025.`,
      );
      const { steps, asked, checked, leftOut, runs } = await checkFile(
        ["# Harbour report", ...prose, "# References", ...entries],
        reader,
        { apart },
      );
      const asking = steps.filter(
        (step) => ((step as { given?: Page }).given?.references ?? []).length > 0,
      );
      expect(asking.length).toBeGreaterThan(1);
      expect([...asked].sort()).toEqual([...entries].sort());
      expect(checked).toEqual(prose);
      expect(leftOut).toBe(300);
      const alone = await checkFile(["# Harbour report", ...prose, "# References"], reader, {
        apart,
      });
      expect(runs).toBe(alone.runs);
    },
    120_000,
  );

  // protects=a Chinese reference list is left out and counted as an English one is; fails_when=Chinese entries are judged as sentences
  test("a Chinese reference list is left out and counted", async () => {
    const { checked, leftOut } = await checkFile(["# 港口报告", ...ZH_PROSE, "# 参考文献", ...ZH]);
    expect(checked).toEqual(ZH_PROSE);
    expect(leftOut).toBe(3);
  });

  // protects=each sentence the issue names as checked today is still checked beside a reference list in English, even by a model that names every Block it is asked about; fails_when=prose under a heading, a recommendation, an author-led sentence or a one-word paragraph goes unjudged
  test.each([
    ["a careful reader", reader],
    ["a model that names every Block", every],
  ])(
    "every English sentence the issue lists is still checked (%s)",
    async (_, answer) => {
      const verified = "The sources below were checked against the 2025 maritime register.";
      const cases: readonly (readonly [
        heading: string,
        lines: readonly string[],
        leftOut: number,
      ])[] = [
        ["# Literature", [verified], 0],
        ["# Literature", [verified, ALDRIDGE, BHATIA], 2],
        ["# Literature", UNNUMBERED, 2],
        ["# Literature", [SMITHS[0], SMITHS[2].replace("Berth 1", "Berth 2")], 0],
        ["# References", [verified], 0],
        ...[
          "The harbour expects more calls in 2026.",
          "1. Recommendation: upgrade shore power at Berth 1 in 2026.",
          "and the harbour expects more calls in 2026.",
          ...SMITHS,
          "Yes.",
          "Revenue.",
          "Conclusion",
        ].map((sentence) => ["# References", [ALDRIDGE, BHATIA, sentence], 2] as const),
        ...SMITHS.map((sentence) => ["# References", [...UNNUMBERED, sentence], 2] as const),
      ];
      for (const [heading, lines, leftOutCount] of cases) {
        const said = lines.filter((line) => ![ALDRIDGE, BHATIA, ...UNNUMBERED].includes(line));
        const { checked, leftOut } = await checkFile(
          ["# Harbour report", ...PROSE, heading, ...lines],
          answer,
        );
        expect({ lines, checked }).toEqual({ lines, checked: [...PROSE, ...said] });
        expect({ lines, leftOut }).toEqual({ lines, leftOut: leftOutCount });
      }
    },
    120_000,
  );

  // protects=each sentence the issue names as checked today is still checked beside a reference list in Simplified Chinese, even by a model that names every Block it is asked about; fails_when=prose under 参考文献, a recommendation, an author-led sentence or a one-word paragraph goes unjudged
  test.each([
    ["a careful reader", reader],
    ["a model that names every Block", every],
  ])(
    "every Simplified Chinese sentence the issue lists is still checked (%s)",
    async (_, answer) => {
      const [first, second] = ZH;
      const ZH_UNNUMBERED = [first, second].map((entry) => entry.replace(/^\[\d+\] /, ""));
      const verified = "以下文献均已与 2025 年海事登记册核对。";
      const cases: readonly (readonly [
        heading: string,
        lines: readonly string[],
        leftOut: number,
      ])[] = [
        ["# 参考资料", [verified], 0],
        ["# 参考资料", [verified, first, second], 2],
        ["# 参考文献", [verified], 0],
        ...[
          "我们认为青港明年应当升级岸电设备。",
          "1. 建议：明年为一号泊位升级岸电设备。",
          "张三报告称 2025 年有 511 艘船停靠一号泊位。",
          ZHANG,
          "是。",
          "收入。",
          "结论",
        ].map((sentence) => ["# 参考文献", [first, second, sentence], 2] as const),
        ["# 参考文献", [...ZH_UNNUMBERED, ZHANG], 2],
      ];
      for (const [heading, lines, leftOutCount] of cases) {
        const said = lines.filter((line) => ![first, second, ...ZH_UNNUMBERED].includes(line));
        const { checked, leftOut } = await checkFile(
          ["# 港口报告", ...ZH_PROSE, heading, ...lines],
          answer,
        );
        expect({ lines, checked }).toEqual({ lines, checked: [...ZH_PROSE, ...said] });
        expect({ lines, leftOut }).toEqual({ lines, leftOut: leftOutCount });
      }
    },
    120_000,
  );

  // protects=a list of prose alone under a Literature heading is asked about for the lookup alone (#4382), never left out: each sentence is checked and shows its own verdict, and the card counts no entry; fails_when=a sentence naming an author and a year is left out or counted
  test("prose alone under a Literature heading is checked, and no entry is counted", async () => {
    const lines = [SMITHS[0], SMITHS[2].replace("Berth 1", "Berth 2")];
    const { asked, checked, marked, leftOut } = await checkFile(
      ["# Harbour report", ...PROSE, "# Literature", ...lines],
      every,
    );
    expect(asked).toEqual(lines);
    expect(checked).toEqual([...PROSE, ...lines]);
    expect(marked).toEqual([...PROSE, ...lines]);
    expect(leftOut).toBe(0);
  });

  // protects=a file checked from an AI's own app (direct path) leaves its reference list out of the sentence check and counts it on the card, every page inside Antigravity's 10,000-byte bound (#4244); fails_when=the direct path checks confirmed entries as sentences, drops a prose sentence, fails to count left-out entries, or a page passes the bound
  test("from an AI's own app, a file's entries are left out and counted, inside Antigravity's bound", async () => {
    const entries = Array.from(
      { length: 40 },
      (_, at) =>
        `[${at + 1}] Aldridge, A., Bhatia, B. and Cole, M. (${2000 + at}). Coastal sediment transport and harbour dredging records for berth ${at + 1}, a long-run survey. Journal of Maritime Studies, ${at + 1}(2), ${10 + at}-${30 + at}. doi:10.5555/jms.${2000 + at}.${at + 1}`,
    );
    const prose = Array.from(
      { length: 16 },
      (_, at) => `Berth ${at + 1} handled ${500 + at} vessels in 2025.`,
    );
    const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
    const sources = await createSourceFolder();
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    const [log, report] = await addAndProcess(core, [
      await writeSourceFile(sources, "Harbour log.md", LOG),
      await writeSourceFile(
        sources,
        "Report.md",
        `${["# Harbour report", ...prose, "# References", ...entries].join("\n\n")}\n`,
      ),
    ]);
    if (!log || !report) throw new Error("The files weren't added.");
    await core.assignDocumentGroup(log.id, coast.id);
    await core.assignDocumentGroup(report.id, coast.id);
    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Antigravity",
      client: "antigravity",
      folderIds: [coast.id],
      propose: true,
    });
    const agy = await connectLegacyAgent(launch);
    try {
      const start = await core.checkItem({ item: { kind: "file", documentId: report.id } });
      if (start.kind !== "ask") throw new Error(`The Check wasn't handed over: ${start.kind}`);
      const mindId = start.targetId;
      // As the Check button does for an AI IncarnaMind doesn't start itself: ask it to check.
      await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
      const call = async <T>(name: string, args: Record<string, unknown>) => {
        const text = resultText(await agy.callTool({ name, arguments: args }));
        expect(Buffer.byteLength(text, "utf8"), name).toBeLessThanOrEqual(ANTIGRAVITY_RESULT_BYTES);
        return JSON.parse(text) as T & { tooLongCount?: number };
      };
      const judged: string[] = [];
      const asked: string[] = [];
      let lastReport: AgentReported | null = null;
      let page = await call<AgentCheckTask>("check_mind_yourself", { mindId });
      for (let round = 0; round < 40; round += 1) {
        expect(page.tooLongCount ?? 0).toBe(0);
        if (page.sentences.length === 0 && !page.more) break;
        if (page.sentences.length === 0) {
          page = await call<AgentCheckTask>("check_mind_yourself", { mindId, task: page.task });
          continue;
        }
        judged.push(...page.sentences.map(({ text }) => text));
        asked.push(...(page.references ?? []).map(({ text }) => text));
        const reported: AgentReported = await call<AgentReported>("report_check", {
          mindId,
          task: page.task,
          results: page.sentences.map(({ n, text }) => ({
            n,
            verdict:
              text === "Harbour report" || text === "References" ? "nothing to check" : "not found",
            explanation: "The Documents don't say.",
          })),
          ...(page.references && { references: reader(page.references) }),
        });
        lastReport = reported;
        if (!reported.sentences?.length || !reported.task) break;
        page = {
          ...page,
          task: reported.task,
          sentences: reported.sentences,
          references: reported.references,
        };
      }
      expect(asked).toHaveLength(entries.length);
      for (const shown of asked) {
        expect(entries.some((entry) => entry.startsWith(shown.split(" … ")[0] ?? ""))).toBe(true);
      }
      for (const sentence of prose) expect(judged).toContain(sentence);
      for (const entry of entries) expect(judged.some((line) => entry.includes(line))).toBe(false);
      expect(lastReport?.counts?.needLook).toBe(prose.length);
      const client = await connectToFileCheck(core, report.id);
      await client.settled();
      expect(referencesLeftOutOf(readMind(client), mindCheckOf(client.doc)?.skipped ?? [])).toBe(
        entries.length,
      );
      expect(readReferenceAnswers(client.doc).named.size).toBe(entries.length);
    } finally {
      await agy.close();
      core.close();
    }
  }, 60_000);
});

/**
 * One reading of a reference list (#4244): the lines a reference check looks up are the lines a
 * file's Check leaves out of its sentences. An entry stays one in each style the check reads, its
 * year anywhere or none; a sentence that names an author and a year, a line leading into the list
 * and a numbered line out of the list's numbering are neither looked up nor left out. Each row of
 * the case table, in English and Simplified Chinese.
 */
import { beforeAll, describe, expect, onTestFinished, test } from "vitest";
import type { Core } from "../../src/core";
import { referenceProposalOf } from "../../src/shared/referenceEntries";
import {
  checkableReferences,
  type ListBlock,
  parsedReferences,
} from "../../src/shared/referenceList";
import { buildAgentShim } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, writeMind } from "../helpers/minds";
import { checkFile, PROSE, reader, ZH_PROSE } from "../helpers/referenceLists";
import { startReferenceServices } from "../helpers/referenceServices";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const A =
  "Aldridge, A. (2001). Coastal sediment record. Journal of Maritime Studies, 14(2), 45-62.";
const B = "Bhatia, B. (2004). Harbour dredging survey. Ocean Journal, 8(1), 10-22.";
const ZA = "张三, 李四. 海岸小部件的分布研究[J]. 海洋科学, 2019, 12(3): 1-10.";
const ZB = "王五. 小部件与潮汐[M]. 北京: 海洋出版社, 2020.";
const SMITHS = [
  "J. Smith reported that 511 vessels called at Berth 1 in 2025.",
  "J. Smith reviewed the harbour data for 2025 and found 511 calls at Berth 1.",
  "Smith, J. (2025) reported that 511 vessels called at Berth 1.",
  "Smith, J. reviewed the 2025 harbour data and found 511 calls at Berth 1.",
];
const ZHANG = "张三, 李四 (2025) 报告称 511 艘船停靠一号泊位。";
const LEAD_IN = "The sources below were checked against the 2025 maritime register.";
const ZH_LEAD_IN = "以下文献均已与 2025 年海事登记册核对。";
const RECOMMENDATION = "Recommendation: upgrade shore power at Berth 1 in 2026.";
const ZH_RECOMMENDATION = "建议：明年为一号泊位升级岸电设备。";
/** The paper of the reference check's smoke spec, as it prints its list. */
const PAPER = [
  "Hochreiter, S., & Schmidhuber, J. (1997). Long short-term memory. Neural Computation.",
  "LeCun, Y., Bengio, Y., & Hinton, G. (2015). Deep learning. Nature. doi:10.1038/nature14539.",
  "Marlowe, T. (2019). Quantum gradient folding in recurrent attention lattices. J. Imagined Results, 4.",
  "Brown, T., et al. (2020). Language models are few-shot learners. Advances in NeurIPS, 33.",
];

/** A paragraph, then `lines` under the heading `title`, each a Block whose id is its place. */
const listOf = (title: string, lines: readonly string[]): ListBlock[] => [
  { id: "body", heading: false, text: "Berth 1 handled 511 vessels in 2025." },
  { id: "heading", heading: true, text: title },
  ...lines.map((text, at) => ({ id: `${at}`, heading: false, text })),
];
const lookedUp = (blocks: readonly ListBlock[]) =>
  checkableReferences(blocks).map(({ blockId }) => blockId);
const readAsEntries = (blocks: readonly ListBlock[]) =>
  parsedReferences(blocks).entries.flatMap(({ blockIds }) => blockIds);

type Row = readonly [
  name: string,
  title: string,
  lines: readonly string[],
  lookedUp: readonly number[],
];

const ENTRIES: readonly Row[] = [
  ["APA", "References", [A, "Bhatia, B. (2004). Harbour dredging survey. Ocean Press."], [0, 1]],
  [
    "Harvard",
    "References",
    [
      "Aldridge, A. (2001) 'Coastal sediment record', Journal of Maritime Studies, 14(2), 45-62.",
      "Bhatia, B. (2004) Harbour dredging survey. London: Ocean Press.",
    ],
    [0, 1],
  ],
  [
    "MLA, its year last, a one-word title too",
    "Works Cited",
    [
      'Aldridge, Anne. "Coastal Sediment Record." Journal of Maritime Studies, vol. 14, no. 2, 2001, pp. 45-62.',
      "Bhatia, Bina. Harbour Dredging Survey. Ocean Press, 2004.",
      "Cole, Mara. Tides. Ocean Press, 2019.",
    ],
    [0, 1, 2],
  ],
  [
    "Chicago notes and bibliography",
    "Bibliography",
    [
      'Aldridge, Anne. "Coastal Sediment Record." Journal of Maritime Studies 14, no. 2 (2001): 45-62.',
      "Bhatia, Bina. Harbour Dredging Survey. London: Ocean Press, 2004.",
    ],
    [0, 1],
  ],
  [
    "Vancouver without numbers",
    "References",
    [
      "Aldridge A, Bhatia B. Coastal sediment record. J Marit Stud. 2001;14(2):45-62.",
      "Cole M. Widgets and the tide. Mar Geol. 2019;3(2):5-9.",
    ],
    [0, 1],
  ],
  [
    "GB/T 7714 without numbers, in English",
    "References",
    [
      "ALDRIDGE A, BHATIA B. Coastal sediment record[J]. Journal of Maritime Studies, 2001, 14(2): 45-62.",
      "COLE M. Widgets and the tide[M]. London: Ocean Press, 2019.",
    ],
    [0, 1],
  ],
  [
    "GB/T 7714 without numbers, in Chinese",
    "参考文献",
    [ZA, ZB, "赵六，钱七．青港岸电设备调查[J]．港口工程，2021，5(1)：20-28．"],
    [0, 1, 2],
  ],
  [
    "a book with only a publisher, and theses",
    "References",
    [
      "Aldridge, A. (2001). Coastal sediment record. Maritime Press.",
      "Bhatia, B. (2004). Harbour dredging survey [Doctoral dissertation, University of Plymouth].",
      "张三. 海岸小部件研究[D]. 青岛: 中国海洋大学, 2019.",
    ],
    [0, 1, 2],
  ],
  [
    "web pages, which are read and not looked up, and a preprint",
    "References",
    [
      "World Health Organization. (2021). Air quality guidelines. https://www.who.int/publications/i/item/9789240034228. Accessed 3 May 2024.",
      "国家统计局. 2023年国民经济和社会发展统计公报[EB/OL]. (2024-02-29)[2024-05-03]. https://www.stats.gov.cn/sj/zxfb/202402/t20240228_1947915.html.",
      "Kingma, D. P., & Ba, J. (2014). Adam: A method for stochastic optimization. arXiv:1412.6980.",
    ],
    [2],
  ],
  [
    "no year",
    "References",
    [
      "Aldridge, A. (n.d.). Coastal sediment record. Maritime Press.",
      "Bhatia, B. (in press). Harbour dredging survey. Ocean Journal.",
      "张三. 海岸小部件研究[J]. 海洋科学, 待刊.",
    ],
    [0, 1, 2],
  ],
  ["the smoke spec's paper", "References", PAPER, [0, 1, 2, 3]],
  [
    "numbers skipped",
    "References",
    [`1. ${A}`, `2. ${B}`, "4. Cole, M. (2019). Widgets and the tide. Ocean Press."],
    [0, 1, 2],
  ],
  [
    "a number repeated",
    "References",
    [`[1] ${A}`, `[2] ${B}`, "[2] Cole, M. (2019). Widgets and the tide. Ocean Press."],
    [0, 1, 2],
  ],
  [
    "numbers skipped, in Chinese",
    "参考文献",
    [`[1] ${ZA}`, `[2] ${ZB}`, "[4] 赵六. 青港岸电设备调查[J]. 港口工程, 2021, 5(1): 20-28."],
    [0, 1, 2],
  ],
  [
    "an entry wrapped onto a second line",
    "References",
    [
      "Cole, M. (2019). Widgets and the tide. In: Maritime Studies. Berlin:",
      "Springer,",
      "Smith, J. (2020). Harbour sediment transport. Marine Geology, 14(2), 1-10.",
    ],
    [0, 2],
  ],
  [
    "authors on a line of their own",
    "References",
    [
      "Aldridge, A., Bhatia, B. and Cole, M.",
      "(2001). Coastal sediment record. Maritime Press.",
      B,
    ],
    [0, 2],
  ],
  [
    "a numbered entry wrapped onto a second line",
    "References",
    [
      "[1] Aldridge, A. (2001). Coastal sediment record.",
      "Journal of Maritime Studies, 14(2), 45-62.",
      `[2] ${B}`,
    ],
    [0, 2],
  ],
];

type SentenceRow = readonly [...Row, sentences: readonly number[]];

const SENTENCES: readonly SentenceRow[] = [
  ...SMITHS.map(
    (smith, at) =>
      [`Smith sentence ${at + 1} after entries`, "References", [A, B, smith], [0, 1], [2]] as const,
  ),
  ["张三 sentence after entries", "参考文献", [ZA, ZB, ZHANG], [0, 1], [2]],
  [
    "Smith sentences under Literature alone",
    "Literature",
    [SMITHS[0] ?? "", (SMITHS[2] ?? "").replace("Berth 1", "Berth 2")],
    [],
    [0, 1],
  ],
  [
    "张三 sentences under 参考文献 alone",
    "参考文献",
    [ZHANG, "李四, 王五 (2024) 发现二号泊位的疏浚已于五月完成。"],
    [],
    [0, 1],
  ],
  ["a line leading into the list", "References", [LEAD_IN, `[1] ${A}`, `[2] ${B}`], [1, 2], [0]],
  ["a line leading into no list", "References", [LEAD_IN], [], [0]],
  [
    "a line leading into the list, in Chinese",
    "参考文献",
    [ZH_LEAD_IN, `[1] ${ZA}`, `[2] ${ZB}`],
    [1, 2],
    [0],
  ],
  [
    "a numbered line out of the list's numbering",
    "References",
    [`[1] ${A}`, `[2] ${B}`, `1. ${RECOMMENDATION}`],
    [0, 1],
    [2],
  ],
  [
    "a numbered line out of the list's numbering, in Chinese",
    "参考文献",
    [`[1] ${ZA}`, `[2] ${ZB}`, `1. ${ZH_RECOMMENDATION}`],
    [0, 1],
    [2],
  ],
];

describe("one reading of a reference list, by its place and its shape (#4244)", () => {
  // protects=each style of entry the reference check looked up before stays looked up, every line of it read as the entry; fails_when=an entry of any row is no longer looked up or a line of it falls out of its entry
  test.each(ENTRIES)("%s stays entries", (_, title, lines, expected) => {
    const blocks = listOf(title, lines);
    expect(lookedUp(blocks)).toEqual(expected.map(String));
    expect([...new Set(readAsEntries(blocks))]).toEqual(lines.map((__, at) => `${at}`));
  });

  // protects=a body sentence that names an author and a year, a line leading into the list and a numbered line out of its numbering are read as sentences, the entries beside them still looked up; fails_when=any of them is read as an entry or an entry beside them is lost
  test.each(SENTENCES)("%s is read as a sentence", (_, title, lines, expected, sentences) => {
    const blocks = listOf(title, lines);
    expect(lookedUp(blocks)).toEqual(expected.map(String));
    const read = new Set(readAsEntries(blocks));
    expect(sentences.filter((at) => read.has(`${at}`))).toEqual([]);
  });

  // protects=what a file's Check may leave out is what the reference check looks up, for the smoke spec's paper and beside a body sentence, in English and Chinese; fails_when=the two sets differ
  test.each([
    ["the smoke spec's paper", "References", PAPER],
    ["a list with a sentence naming an author and a year", "References", [A, B, SMITHS[2] ?? ""]],
    ["a Chinese list with a sentence naming authors and a year", "参考文献", [ZA, ZB, ZHANG]],
  ] as const)("the lines left out are the lines looked up: %s", (_, title, lines) => {
    const blocks = listOf(title, lines);
    expect([...(referenceProposalOf(blocks)?.proposed ?? [])]).toEqual(lookedUp(blocks));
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
      const { asked, checked, leftOut } = await checkFile(
        ["# Harbour report", ...prose, title, ...[...entries, line].map(asPrinted)],
        reader,
      );
      expect(asked).toEqual([...entries, line]);
      expect(checked).toEqual([...prose, asPrinted(line)]);
      expect(leftOut).toBe(2);
    },
    60_000,
  );

  // protects=checking a Note's references sends only its entries: a sentence naming an author and a year, a line leading into the list and a numbered line out of its numbering are never sent to Crossref or OpenAlex, in English and Chinese; fails_when=any of them is sent or marked
  test("checking references sends no sentence of the list out", { timeout: 30_000 }, async () => {
    const services = await startReferenceServices({ works: [], openalex: [] });
    onTestFinished(() => services.close());
    const core: Core = startCore(await createTempDataFolder(), {
      referenceLookup: { crossref: services.url, arxiv: services.url, openalex: services.url },
    });
    const lists: readonly (readonly [string, readonly string[], readonly string[]])[] = [
      [
        "References",
        [LEAD_IN, `[1] ${A}`, `[2] ${B}`, `1. ${RECOMMENDATION}`],
        [`[1] ${A}`, `[2] ${B}`],
      ],
      ["References", [A, B, ...SMITHS.slice(2, 3)], [A, B]],
      ["Literature", SMITHS.slice(0, 2), []],
      [
        "参考文献",
        [ZH_LEAD_IN, `[1] ${ZA}`, `[2] ${ZB}`, `1. ${ZH_RECOMMENDATION}`],
        [`[1] ${ZA}`, `[2] ${ZB}`],
      ],
      ["参考文献", [ZA, ZB, ZHANG], [ZA, ZB]],
    ];
    for (const [title, lines, entries] of lists) {
      const mind = await core.createMind({ title: "Harbour report" });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        note(PROSE[0] ?? ""),
        heading(2, title),
        ...lines.map((line) => note(line)),
      ]);
      await client.settled();
      const result = await core.checkReferences(mind.id);
      expect(
        result.kind === "checked" ? result.references.map(({ reference }) => reference) : [],
      ).toEqual(entries);
    }
    const sent = services.requests.map(({ path }) => decodeURIComponent(path).replaceAll("+", " "));
    for (const sentence of [
      LEAD_IN,
      ZH_LEAD_IN,
      ...SMITHS,
      ZHANG,
      RECOMMENDATION,
      ZH_RECOMMENDATION,
    ]) {
      const words = sentence.slice(0, 24);
      expect(sent.filter((path) => path.includes(words))).toEqual([]);
    }
  });
});

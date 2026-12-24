/**
 * A reference-list Block that holds more than one numbered part, as a PDF's list can come out
 * (#4244): the model is asked about each part on its own words, and the Block is left out only when
 * it names every part. A part it doesn't name keeps the whole Block in the Check, and is never sent
 * to the reference check; a part it names is still looked up.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { SPLIT_CASES } from "../../eval/ownAiLive/referenceSplitCases";
import { buildAgentShim } from "../helpers/agents";
import { A, B } from "../helpers/referenceListCases";
import { type Asked, checkFile, every, PROSE } from "../helpers/referenceLists";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const SHORE = "Shore power at Berth 1 cut emissions by 12% in 2025.";
const COLE = "Cole, M. (2019). Widgets and the tide. Journal of Maritime Studies, 3(2), 5-9.";
/** A model that names what cites a work: a part with its year in brackets and a full stop. */
const cites = (asked: readonly Asked[]): number[] =>
  asked.filter(({ text }) => /\(\d{4}\)\./.test(text)).map(({ b }) => b);

const SPLIT = [
  ["bracketed", [`[1] ${A}`, `[2] ${B} [3] ${SHORE}`]],
  ["numbered", [`1. ${A}`, `2. ${B} 3. ${SHORE}`]],
  ["bracketed, the sentence first", [`[1] ${A}`, `[2] ${SHORE} [3] ${B}`]],
] as const;

type SplitLang = keyof typeof SPLIT_CASES;
/** Names each entry of the `split-blocks` file and no sentence. */
const rightOf =
  (lang: SplitLang) =>
  (asked: readonly Asked[]): number[] =>
    asked
      .filter(({ text }) => SPLIT_CASES[lang].entries.some((entry) => text.includes(entry)))
      .map(({ b }) => b);
const paragraphsOf = (lang: SplitLang): string[] => [
  "# Harbour report",
  ...PROSE,
  ...SPLIT_CASES[lang].sections.flatMap(([heading, ...lines]) => [
    `## ${heading}`,
    ...lines.map((line) => line.replace(/^(\d+)\./, "$1\\.")),
  ]),
];

describe("a reference-list Block holding several parts (#4244)", () => {
  // protects=#4244: a numbered sentence in one short Block with a real entry is asked about on its own words, and the Block is checked whole when the model names only the entry; fails_when=the Block is asked about once by all its words and left out, the sentence with it
  test.each(SPLIT)(
    "a sentence beside an entry in one Block is checked (%s)",
    async (_, list) => {
      const { asked, checked, leftOut } = await checkFile(
        ["# Harbour report", ...PROSE, "# References", ...list],
        cites,
      );
      expect(asked.some((text) => text.includes(SHORE) && text.includes("(2004)"))).toBe(false);
      expect(asked.some((text) => text.includes(SHORE))).toBe(true);
      expect(checked).toEqual(expect.arrayContaining([...PROSE, list[1]]));
      expect(leftOut).toBe(1);
    },
    60_000,
  );

  // protects=#4244: with one part of a Block named and one not, the reference check looks up the named entry and never sends the sentence; fails_when=the sentence is sent, or the entry beside it is neither looked up nor counted as withheld
  test("the entry beside the sentence is looked up and the sentence never sent", async () => {
    const { lookedUp, sent, withheld } = await checkFile(
      ["# Harbour report", ...PROSE, "# References", `[1] ${A}`, `[2] ${B} [3] ${SHORE}`],
      cites,
      { lookUp: true },
    );
    expect(lookedUp).toHaveLength(2);
    expect(lookedUp.some((reference) => reference.includes("Bhatia"))).toBe(true);
    expect(sent.filter((request) => request.includes("Shore power"))).toEqual([]);
    expect(withheld).toBe(0);
  }, 60_000);

  // protects=#4244: a Block holding several real entries is left out when the model names each, and each entry counts once on the card; fails_when=the Block is checked, or its entries count as one
  test("a Block holding several entries is left out when each is named", async () => {
    const { asked, checked, leftOut } = await checkFile(
      ["# Harbour report", ...PROSE, "# References", `[1] ${A}`, `[2] ${B} [3] ${COLE}`],
      every,
    );
    expect(asked.some((text) => text.includes("Bhatia") && text.includes("Cole"))).toBe(false);
    expect(checked).toEqual(PROSE);
    expect(leftOut).toBe(3);
  }, 60_000);

  // protects=#4244: the real-model fixture's expected answers hold on the scripted model: with each entry named and no sentence, no sentence is left out or sent, every entry is looked up, and the Blocks of entries alone are left out; fails_when=the fixture's counts drift from what the code does with a right answer
  test.each(["en", "zh"] as const)(
    "the split-blocks fixture with a right answer (%s)",
    async (lang) => {
      const { entries, sentences, leftOut: expected } = SPLIT_CASES[lang];
      const { checked, leftOut, lookedUp, sent } = await checkFile(
        paragraphsOf(lang),
        rightOf(lang),
        {
          lookUp: true,
        },
      );
      for (const sentence of sentences) {
        expect(checked.some((paragraph) => paragraph.includes(sentence))).toBe(true);
        expect(sent.filter((request) => request.includes(sentence.slice(-24, -1)))).toEqual([]);
      }
      expect(lookedUp).toHaveLength(entries.length);
      expect(leftOut).toBe(expected);
    },
    60_000,
  );

  // protects=#4244: a line with nothing to check in a paragraph that was checked leaves the card's count of entries left out as it is; fails_when=the paragraph's entries count as left out, though its sentence was judged
  test.each([
    ["en", (text: string) => /\(\d{4}\)\.$|^\d+\.$/.test(text)],
    ["zh", (text: string) => /\[[JM]\]\.$|^\[?\d+[\].]*$/.test(text)],
  ] as const)(
    "counts no entry of a checked Block as left out (%s)",
    async (lang, nothingToCheck) => {
      const { leftOut, checked } = await checkFile(paragraphsOf(lang), rightOf(lang), {
        nothingToCheck,
      });
      expect(leftOut).toBe(SPLIT_CASES[lang].leftOut);
      for (const sentence of SPLIT_CASES[lang].sentences)
        expect(checked.some((paragraph) => paragraph.includes(sentence))).toBe(true);
    },
    60_000,
  );

  // protects=a whole list written as one paragraph, its entries too many to show one by one on a page, is asked about whole as one paragraph, and each entry is looked up once it is named (#4244); fails_when=nothing on the list is asked and the lookup goes by shape alone
  test("a one-paragraph list too long to ask entry by entry is asked about whole", async () => {
    const entry = (n: number) =>
      `[${n}] 张三, 李四. 海岸小部件与潮汐沉积物分布的长期观测研究第${n}号报告[J]. 海洋科学, 2019, 12(3): 1-10.`;
    const list = Array.from({ length: 11 }, (_, at) => entry(at + 1)).join("\n");
    const { asked, lookedUp } = await checkFile(
      ["# Harbour report", ...PROSE, "## References", list, "## Bibliography", entry(12)],
      every,
      { lookUp: true },
    );
    expect(asked).toHaveLength(2);
    expect(asked[0]?.startsWith(entry(1))).toBe(true);
    expect(lookedUp).toHaveLength(12);
  }, 120_000);
});

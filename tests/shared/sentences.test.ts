import { describe, expect, test } from "vitest";
import { lastSentence } from "../../src/shared/lastSentence";
import { INLINE_NODE, isClaim, onlyNamesItsTable, sentenceSpans } from "../../src/shared/sentences";

const sentences = (text: string) => sentenceSpans(text).map(({ from, to }) => text.slice(from, to));

describe("The sentences of a paragraph", () => {
  test("are split at their full stops, and keep their figures whole", () => {
    expect(
      sentences(
        `Net leverage was 3.1× at the end of the quarter, ${INLINE_NODE} inside the 3.5× limit in clause 7.1. Online sales grew 12% in the quarter.`,
      ),
    ).toEqual([
      `Net leverage was 3.1× at the end of the quarter, ${INLINE_NODE} inside the 3.5× limit in clause 7.1.`,
      "Online sales grew 12% in the quarter.",
    ]);
  });

  test("the number typed before a heading or a line is not a sentence of its own", () => {
    expect(sentences("1. 摘要")).toEqual(["摘要"]);
    expect(sentences("2.1. Trips over the year")).toEqual(["Trips over the year"]);
    expect(sentences("II. 使用情况\nA. 全年骑行次数")).toEqual(["使用情况", "全年骑行次数"]);
    expect(sentences("3. The workshop closed. It opened again in May.")).toEqual([
      "The workshop closed.",
      "It opened again in May.",
    ]);
  });

  test("a number that says something stays a sentence", () => {
    expect(sentences("42.")).toEqual(["42."]);
    expect(sentences("How many stations are there? 24. The council built them.")).toEqual([
      "How many stations are there?",
      "24.",
      "The council built them.",
    ]);
    expect(sentences("2025. Riders made more trips.")).toEqual([
      "2025.",
      "Riders made more trips.",
    ]);
  });

  test("a Citation right after a full stop belongs to the sentence before it", () => {
    expect(
      sentences(`Spring tides come at full moon.${INLINE_NODE} Neap tides come between.`),
    ).toEqual([`Spring tides come at full moon.${INLINE_NODE}`, "Neap tides come between."]);
  });

  test("a court decision's citation stays in one sentence, with its court and year", () => {
    expect(
      sentences(
        "See Hallmark Builders v. Rio Grande Supply, 512 S.W.3d 101 (Tex. 2017). Penguins nest here. Cf. Acme Corp. v. Widget Co., 25 F. Supp. 2d 345, 350 (S.D.N.Y. 1998). Donoghue v Stevenson [1932] AC 562 is older.",
      ),
    ).toEqual([
      "See Hallmark Builders v. Rio Grande Supply, 512 S.W.3d 101 (Tex. 2017).",
      "Penguins nest here.",
      "Cf. Acme Corp. v. Widget Co., 25 F. Supp. 2d 345, 350 (S.D.N.Y. 1998).",
      "Donoghue v Stevenson [1932] AC 562 is older.",
    ]);
  });

  test.each([
    ["The duty arises under the Act.", "See Hallmark v. Rio Grande, 512 S.W.3d 101 (Tex. 2017)."],
    ["The lien attached in Texas.", "See Hallmark v. Rio Grande, 512 S.W.3d 101 (Tex. 2017)."],
    ["Revenue fell in Q3.", "See Hallmark v. Rio Grande, 512 S.W.3d 101 (Tex. 2017)."],
    ["The supplier was owned by IBM.", "See Hallmark v. Rio Grande, 512 S.W.3d 101 (Tex. 2017)."],
    ["Yes.", "See Hallmark v. Rio Grande, 512 S.W.3d 101 (Tex. 2017)."],
    [
      "It was formed in Delaware.",
      "Under Hallmark v. Rio Grande, 512 S.W.3d 101 (Tex. 2017), it attaches.",
    ],
    [
      "The plan is Plan A.",
      "In Hallmark v. Rio Grande, 512 S.W.3d 101 (Tex. 2017), it was upheld.",
    ],
    ["The case arose in the U.S.", "Brown v. Board of Education, 347 U.S. 483 (1954), decided it."],
    ["The buyer was Acme Co.", "Smith v. Jones, 12 F.3d 5 (1st Cir. 1994), is cited."],
  ])("the sentence before a citation stays apart from it: %j", (before, cited) => {
    expect(sentences(`${before} ${cited}`)).toEqual([before, cited]);
  });

  test.each([
    "Smith Dep. 45:3–12",
    "Compl. ¶ 14",
    "Smith Decl. ¶¶ 3–5",
    "Pl.'s Ex. 7, p. 3",
    "Dep. Tr. 45:3–12",
  ])("a record cite stays in one sentence: %s", (raw) => {
    expect(sentences(`See ${raw}. Next sentence stays apart.`)).toEqual([
      `See ${raw}.`,
      "Next sentence stays apart.",
    ]);
  });

  test("a parenthesized record cite stays in its English or Chinese sentence", () => {
    expect(
      sentences("The witness denied it (Smith Dep. 45:3–12). Next sentence stays apart."),
    ).toEqual(["The witness denied it (Smith Dep. 45:3–12).", "Next sentence stays apart."]);
    expect(sentences("笔录确认证人否认了这一点 (Smith Dep. 45:3–12)。下一句仍然独立。")).toEqual([
      "笔录确认证人否认了这一点 (Smith Dep. 45:3–12)。",
      "下一句仍然独立。",
    ]);
  });

  test("a record cite starts after the sentence before it", () => {
    expect(sentences("The testimony ended. Smith Dep. 45:3–12 is the cited passage.")).toEqual([
      "The testimony ended.",
      "Smith Dep. 45:3–12 is the cited passage.",
    ]);
  });

  test("a record cite with no space before it belongs to the sentence it supports", () => {
    expect(sentences("原告中午离开。Ex. 7 at 3。下一句。")).toEqual([
      "原告中午离开。Ex. 7 at 3。",
      "下一句。",
    ]);
  });

  test("a sentence of record cites alone belongs to the sentence it supports", () => {
    expect(sentences("Plaintiff left at noon. Smith Dep. 45:3–12. The next fact.")).toEqual([
      "Plaintiff left at noon. Smith Dep. 45:3–12.",
      "The next fact.",
    ]);
    expect(sentences("He signed it. See also Def.'s Ex. 7 at 3; Id. at 4.")).toEqual([
      "He signed it. See also Def.'s Ex. 7 at 3; Id. at 4.",
    ]);
    expect(sentences("原告中午离开。（Smith Dep. 45:3–12）。下一句。")).toEqual([
      "原告中午离开。（Smith Dep. 45:3–12）。",
      "下一句。",
    ]);
    expect(sentences("Smith Dep. 45:3–12. The first sentence cites only.")).toEqual([
      "Smith Dep. 45:3–12.",
      "The first sentence cites only.",
    ]);
  });

  // protects=a source named in brackets after the stop, as a chat page's source label pastes, is checked with the sentence it stands after, never on its own and never left out (#5028); fails_when=Check asks whether "(City News)" is supported, or a sentence in brackets with a stop of its own joins the one before
  test.each<[string, string[]]>([
    ["The ferry ran on 341 days. (City News)", ["The ferry ran on 341 days. (City News)"]],
    ["It ran on 341 days. (U.S. News, 2025).", ["It ran on 341 days. (U.S. News, 2025)."]],
    ["全年运营341天。（海港日报）", ["全年运营341天。（海港日报）"]],
    ["全年运营341天。（海港日报）。", ["全年运营341天。（海港日报）。"]],
    ["Fares rose. (No boat ran in May.)", ["Fares rose.", "(No boat ran in May.)"]],
    ["票价上涨。\n（海港日报）", ["票价上涨。", "（海港日报）"]],
    ["票价上涨。(五月停航。)", ["票价上涨。", "(五月停航。)"]],
    ["(City News)", ["(City News)"]],
    ["（海港日报）", ["（海港日报）"]],
  ])("a source's name in brackets goes with its sentence: %j", (text, found) => {
    expect(sentences(text)).toEqual(found);
  });

  test.each([
    // A name's initials, and an abbreviation written with spaces.
    "A. Smith and B. Jones own 40% each.",
    "J. K. Rowling wrote it.",
    "James D. Taiclet signed the 2023 report.",
    "The report was signed by Kenneth R. Possenriede and James D. Taiclet.",
    "The court followed 573 U. S., at 324, in May.",
    "The J. M. Smucker Company paid 3% more.",
    "张伟引用了 J. K. Rowling 的说法。",
    "业主 A. Smith 与 B. Jones 各持有 40%。",
    "报告由James D. Taiclet签署。",
    // An abbreviation with stops inside.
    "The U.S. Government paid 3% more.",
    "Sales to J.P. Morgan grew by 4%.",
    "Several laws (e.g. Regulation 5) apply.",
    "公司向 U.S. Steel 出售了 12% 的股份。",
    // An abbreviation before a number or a bracket.
    "NIST SP 800-53 Rev. 4 lists the controls.",
    "Zhang et al. (2010) found a 12% drop.",
    "Zhang 等人 (Li et al. 2016) 发现下降了 12%。",
    "The duty is in Sec. 3502 and Art. 5 of the Act.",
    "The cost is approx. 40 million.",
    "The filing is due on Sept. 30 each year.",
    // One party against another.
    "The court followed Smith v. Jones in May.",
  ])("a stop inside a name or an abbreviation ends no sentence: %j", (text) => {
    expect(sentences(text)).toEqual([text]);
  });

  test.each([
    ["The payments are set out in Schedule A.", "Rent is due in May."],
    ["The rates are in Appendix A.", "Costs rose by 3%."],
    ["Riders took vitamin D.", "Trips rose by 3%."],
    ["The slowest was growth D.", "Trips rose by 3%."],
    ["It was signed by James D.", "The company then paid 3%."],
    ["The report is in Section V.", "In addition, costs rose."],
    ["The office moved to the U.S.", "It opened again in May."],
    ["It opened at 9 a.m.", "Riders came at noon."],
    ["The deal closed in Sept.", "Riders came back in May."],
    ["董事会选择了方案 A.", "Costs rose by 3%."],
    ["Он приехал с Алексеем Ю.", "Впрочем, поезд опоздал."],
    // Joined before #5013.
    ["The buyer was Acme Inc.", "The price was $3 million."],
    ["It covers rent, power, etc.", "However, food is extra."],
    ["The pause lasted 300 ms.", "It ended at once."],
    ["Did sales rise? No.", "They fell by 3%."],
    ["买方是 Acme Ltd.", "However, the seller was not."],
  ])("two sentences stay two: %j", (first, second) => {
    const all = sentences(`${first} ${second}`);
    expect(all.at(-1)).toBe(second);
    expect(all.slice(0, -1).join(" ")).toBe(first);
  });

  test("a company's name goes on after its abbreviation", () => {
    const text = "Acme Inc. Holdings and Baker Co. Ltd. paid $3 million.";
    expect(sentences(text)).toEqual([text]);
  });

  test("an opening mark belongs to the sentence it opens", () => {
    expect(sentences("研发投入增长2.3%。“十五五”时期继续提高。")).toEqual([
      "研发投入增长2.3%。",
      "“十五五”时期继续提高。",
    ]);
    expect(sentences("成本下降了 3%。（其中不含税费。）")).toEqual([
      "成本下降了 3%。",
      "（其中不含税费。）",
    ]);
  });

  test("a source's number after a full stop belongs to the sentence it supports", () => {
    expect(sentences("冻结编码器可以提高稳定性。[77] 最大的模型更贵。")).toEqual([
      "冻结编码器可以提高稳定性。[77]",
      "最大的模型更贵。",
    ]);
    expect(sentences("Costs fell by 3%.[12][13] Riders came back.")).toEqual([
      "Costs fell by 3%.[12][13]",
      "Riders came back.",
    ]);
  });

  test("a court decision's citation sentence stays a sentence of its own", () => {
    expect(
      sentences("The rule is settled. Hallmark v. Rio Grande, 512 S.W.3d 101 (Tex. 2017)."),
    ).toEqual(["The rule is settled.", "Hallmark v. Rio Grande, 512 S.W.3d 101 (Tex. 2017)."]);
  });

  test.each(["Dep.", "Compl.", "Decl.", "p.", "Tr."])(
    "an incomplete record abbreviation does not join sentences: %s",
    (abbreviation) => {
      expect(
        sentences(`The note ends with ${abbreviation} Next sentence remains separate.`),
      ).toEqual([`The note ends with ${abbreviation}`, "Next sentence remains separate."]);
    },
  );

  test("Chinese sentences end at 。！？", () => {
    expect(sentences("今天的潮水很高。明天会更高！真的吗？")).toEqual([
      "今天的潮水很高。",
      "明天会更高！",
      "真的吗？",
    ]);
  });

  test("a title doesn't end a sentence, and a line break does", () => {
    expect(sentences("Mr. Smith signed it. Fig. 2 shows why.\nNext line")).toEqual([
      "Mr. Smith signed it.",
      "Fig. 2 shows why.",
      "Next line",
    ]);
  });

  test("a quotation never closed in a Chinese line ends at the line break (#3009)", () => {
    expect(sentences('他说“这句没有结束\nHe said "Stop." Then he left.')).toEqual([
      "他说“这句没有结束",
      'He said "Stop."',
      "Then he left.",
    ]);
  });

  test("nothing but spaces or a lone Citation is no sentence", () => {
    expect(sentences("   ")).toEqual([]);
    expect(sentences(` ${INLINE_NODE} `)).toEqual([]);
  });
});

describe("An Analysis table's caption line (#2378)", () => {
  test("only names its table while it holds one sentence that doesn't end", () => {
    for (const caption of [
      `Total amount by region${INLINE_NODE}`,
      `Sales vs. budget: total amount${INLINE_NODE}`,
      `Revenue by region (USD) ${INLINE_NODE}`,
      `各地区金额合计${INLINE_NODE}`,
    ])
      expect(onlyNamesItsTable(caption)).toBe(true);
    for (const typed of [
      `Total amount by region.${INLINE_NODE}`,
      `Total amount by region. ${INLINE_NODE}`,
      `Did North lead?${INLINE_NODE}`,
      `各地区金额合计。${INLINE_NODE}`,
      `North led. Total amount by region${INLINE_NODE}`,
      `North leads with 9,450${INLINE_NODE}`,
      `North: 9,450; South: 8,700${INLINE_NODE}`,
      `北部地区领先，金额合计 9,450${INLINE_NODE}`,
      `Sales vs. budget, 1.5x${INLINE_NODE}`,
    ])
      expect(onlyNamesItsTable(typed)).toBe(false);
  });
});

describe("A sentence that makes a claim", () => {
  test("has three words, or four characters of Chinese", () => {
    expect(isClaim("Online sales grew 12% in the quarter.")).toBe(true);
    expect(isClaim("Next steps")).toBe(false);
    expect(isClaim("Thanks!")).toBe(false);
    expect(isClaim("销售额增长了。")).toBe(true);
    expect(isClaim("谢谢。")).toBe(false);
  });
});

describe("The sentence being written (#281)", () => {
  test("is the text from its last full stop to the caret, without an inline node's mark", () => {
    expect(lastSentence(`Spring tides flood. The Moon rises.${INLINE_NODE} `)).toBe(
      "The Moon rises.",
    );
  });

  test("keeps a page reference with its number", () => {
    expect(lastSentence("See Dr. Smith at p. 4 ")).toBe("See Dr. Smith at p. 4");
  });

  test("is empty when nothing is written", () => {
    expect(lastSentence("")).toBe("");
  });
});

test("signs that nothing closes are read in one pass", () => {
  for (const sign of ["(", "“", "（", "![]("]) {
    const [sentence, ...more] = sentences(`${sign.repeat(50_000)}The harbour has two berths.`);
    expect(more).toEqual([]);
    expect(sentence).toMatch(/The harbour has two berths\.$/);
  }
});

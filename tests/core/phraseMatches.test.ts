import { describe, expect, it } from "vitest";
import {
  documentHits,
  matchable,
  type PlacedSentence,
  phrasesFrom,
} from "../../src/core/agents/phraseMatches";
import { normaliseText } from "../../src/shared/text";

const PIECES = [
  "inter",
  "national",
  "Ann",
  "7",
  "4,200",
  "79.6",
  "-",
  "`",
  "'",
  '"',
  "\u0000",
  "\u0001",
  "\u007f",
  " ",
  "  ",
  "\n",
  "\t",
  "\r\n",
  "\v",
  ".",
  "２０２５",
  "é",
  "-\n",
  "don`t",
];

describe("Text as a phrase search matches it", () => {
  // protects=a phrase search reads each Passage as the one normaliser reads it, plain ASCII text taken without it included (#3970); fails_when=a word normalising joins or changes, at a line-end hyphen, a backtick, a NUL or a full-width figure, or a run of white space, is read otherwise
  it("is the normalised text, plain text included", () => {
    let seed = 1;
    const next = () => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed / 2_147_483_647;
    };
    const texts = [
      "inter-\nnational",
      "the inter- \t\r\n national office",
      "COVID-\n19",
      "don`t",
      "Ann\u0000Lee",
      "carried ２０２５ passengers",
      "  The Gate\n\n  closed.  ",
      ...Array.from({ length: 3_000 }, () =>
        Array.from(
          { length: 1 + Math.floor(next() * 12) },
          () => PIECES[Math.floor(next() * PIECES.length)] ?? "",
        ).join(""),
      ),
    ];
    for (const text of texts) {
      expect(matchable(text), JSON.stringify(text)).toBe(normaliseText(text).toLowerCase());
    }
  });
});

function matched(phrase: string, sentences: readonly string[]): string[] {
  const { phrases } = phrasesFrom([phrase], (each) => each);
  const placed: PlacedSentence[] = sentences.map((text, index) => ({
    text,
    overlap: "new",
    passage: index,
    endsPassage: true,
    quotable: true,
  }));
  return documentHits(placed, phrases).shown.map((each) => each.text);
}

describe("phrase gap in languages written without spaces (#3989)", () => {
  // protects=a phrase in Chinese, Japanese or Thai allows as many words between its words as English does (up to 4 words, not 4 characters), while keeping multi-character words intact so unrelated sentences do not false-match (#3989); fails_when=a Chinese phrase misses a sentence with a city name and figure between its words, or starts matching sentences that scatter its characters across unrelated words
  it("matches Chinese phrases across a name and figure as English does, without false matches", () => {
    for (const positive of [
      "安全委员会审查了南通的6起事故。",
      "安全委员会审查了南通市6起事故。",
      "安全委员会审查了南通市的6起事故。",
      "安全委员会审查了江苏南通的6起事故。",
    ]) {
      expect(matched("安全委员会审查了起事故", [positive])).toEqual([positive]);
    }
    for (const negative of [
      "安全委员会随后审计并核查了全部记录，无一起事故。",
      "安全委员会审查了江苏省南通市港闸区去年全年登记的6起重大事故。",
      "安全标准要求各委员会在年度总结中审查去年的数据并提起新的事故预防方案。",
    ]) {
      expect(matched("安全委员会审查了起事故", [negative])).toEqual([]);
    }
  });

  it("keeps multi-character Chinese words intact and handles dropped slots cleanly", () => {
    expect(
      matched("运送旅客", [
        "长湾码头在2025年运送了84,871名旅客。",
        "北岭码头在 2025 年共运送旅客 61,020 人次。",
        "旅客中心的运营方送来了新的客运时刻表。",
        "运营方送来了新的旅游客车时刻表。",
        "运营管理部门随后送达了新版旅游客车时刻表。",
      ]),
    ).toEqual([
      "长湾码头在2025年运送了84,871名旅客。",
      "北岭码头在 2025 年共运送旅客 61,020 人次。",
    ]);

    expect(
      matched("南京长江大桥", [
        "南京市长江大桥于1968年建成通车。",
        "南京的港口管理处长期在江南地区举办大型桥梁展。",
      ]),
    ).toEqual(["南京市长江大桥于1968年建成通车。"]);

    expect(
      matched("向全体股东分红每股派发元", [
        "公司向全体股东分红每10股派发2.5元。",
        "公司向全体股东汇报了年度分红计划，并在会上说明了每股收益和派发流程，预计耗资百万元。",
      ]),
    ).toEqual(["公司向全体股东分红每10股派发2.5元。"]);
  });

  // protects=Chinese phrase queries with an omitted figure or prefix still match when Intl.Segmenter merges the numeral+classifier or prefix+word into one segment (一起, 一年, 三年, 三项, 十元, 高达, 三个月, 两次); fails_when=heldInOrder requires startsWord across phrase word boundaries so trailing characters inside merged segments miss
  it("matches Chinese phrases when a numeral+classifier or prefix+word segments together", () => {
    const pairs: [string, readonly string[]][] = [
      [
        "安全委员会审查了起事故",
        ["安全委员会审查了一起事故。", "安全委员会审查了南通的一起事故。"],
      ],
      ["合同期限为年", ["合同期限为一年。", "合同期限为三年。"]],
      ["公司完成了项收购计划", ["公司今年完成了三项收购计划。"]],
      ["每股派发元", ["每股派发十元。"]],
      ["持股比例达", ["股东持股比例高达30%。"]],
      ["合同期限为月", ["合同期限为三个月。"]],
      ["公司完成了次收购", ["公司今年完成了两次收购。"]],
    ];
    for (const [query, positives] of pairs) {
      for (const positive of positives) {
        expect(matched(query, [positive]), `${query} -> ${positive}`).toEqual([positive]);
      }
    }
  });

  it("allows word gaps in Japanese and Thai while keeping English gap unchanged", () => {
    expect(
      matched("安全委員会が件の事故を審査した", [
        "東京の安全委員会が6件の事故を審査した。",
        "安全委員会が昨年の財務報告を確認し、複数の案件とは別に最近の事故を審査した。",
      ]),
    ).toEqual(["東京の安全委員会が6件の事故を審査した。"]);

    expect(
      matched("รายงานท่าเรือบันทึกว่าเรือข้ามฟาก", [
        "รายงานท่าเรือหมายเลข 1 บันทึกว่าเรือข้ามฟากแล่นตรงเวลา",
        "รายงานท่าเรือประจำปีฉบับนี้จัดทำโดยคณะกรรมการบริหารเพื่อบันทึกว่าเรือข้ามฟากแล่นตรงเวลา",
      ]),
    ).toEqual(["รายงานท่าเรือหมายเลข 1 บันทึกว่าเรือข้ามฟากแล่นตรงเวลา"]);

    expect(
      matched("committee reviewed incidents", [
        "The committee reviewed the 6 Nantong harbour incidents.",
        "The committee reviewed the 6 Nantong city harbour incidents.",
      ]),
    ).toEqual(["The committee reviewed the 6 Nantong harbour incidents."]);
  });
});

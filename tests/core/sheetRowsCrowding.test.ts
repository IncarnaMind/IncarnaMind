/**
 * Three Passages go with each sentence of a check, and two pieces of one long sheet took two of
 * them: the note with the company's own exchange rate was never handed over, and a right sentence
 * was contradicted with another company's rate (#5098).
 */
import { beforeAll, describe, expect, test } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { checkOnOwnAi } from "../helpers/ownCheckAnswers";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const ORDERS = 240;
const amountOf = (at: number) => 15_000 + ((at * 7_919) % 9_000);
const csv = (heading: string, rowOf: (at: number) => string) =>
  [heading, ...Array.from({ length: ORDERS }, (_, at) => rowOf(at))].join("\n");

const SETS = [
  {
    language: "en",
    sentence: "Tamworth Toys' US dollar sales in the sheet come to £2,880,000.",
    sheet: "Tamworth Toys US dollar sales 2025",
    rows: csv("Order,Tamworth Toys sales (US dollar)", (at) => `TT${8001 + at},${amountOf(at)}`),
    other: "Farrow Trading sales 2025",
    otherWords:
      "# Farrow Trading sales 2025\n\nFarrow Trading exports small appliances.\n\nSales at home came to £62 million and US dollar sales to $8.5 million in the sheet of sales.\n\nUS dollar sales are given in pounds at $1 = £0.79.\n",
    rate: "Tamworth Toys currency note",
    rateWords:
      "# Currency note\n\nFinance converts the US dollar at £0.80.\n\nThe euro is explained elsewhere.\n",
    noise: "Milldale Clinic visits",
    noiseWords:
      "# Milldale Clinic visits\n\nThe clinic saw 4,120 people in 2025 and buys its supplies in US dollars, one dollar at a time.\n",
    compared: {
      sentence: "Tamworth Toys' order TT8171 was larger than order TT8003.",
      codes: ["TT8003", "TT8171"],
    },
    fx: ["US dollar", "0.80"],
  },
  {
    language: "zh-CN",
    sentence: "启明玩具表中的美元销售额折合人民币25,920,000元。",
    sheet: "启明玩具美国销售额2025",
    rows: csv("订单号,启明玩具销售额（美元）", (at) => `SO${8001 + at},${amountOf(at)}`),
    other: "远帆贸易2025年销售概况",
    otherWords:
      "# 远帆贸易2025年销售概况\n\n远帆贸易出口小家电并在国内开设网店。\n\n2025年国内销售额为6,200万元人民币，海外销售额为850万美元。\n\n年报按全年平均汇率1美元=7.10元人民币折算外币金额。\n",
    rate: "启明玩具外币折算说明",
    rateWords: "# 外币折算说明\n\n财务部按1美元兑7.20元折算本期收入。\n\n欧元收入另行说明。\n",
    noise: "柳溪社区诊所2025年诊疗情况",
    noiseWords: "# 柳溪社区诊所2025年诊疗情况\n\n全年接诊4,120人次，进口耗材以美元付款。\n",
    compared: {
      sentence: "启明玩具订单SO8171的销售额高于订单SO8003。",
      codes: ["SO8003", "SO8171"],
    },
    fx: ["美元", "7.20"],
  },
] as const;

type Shown = { document: string; text: string };

async function givenFor(sentence: string, files: Record<string, string | Uint8Array>) {
  const { pages } = await checkOnOwnAi(
    sentence,
    async (_agent, given) =>
      (given.sentences ?? []).map(({ n }) => ({ n, verdict: "nothing to check" })),
    files,
  );
  return (pages[0]?.passages ?? []) as unknown as Shown[];
}

describe.each(SETS)("a sentence about a long sheet ($language)", (set) => {
  const texts = {
    [`${set.rate}.md`]: set.rateWords,
    [`${set.other}.md`]: set.otherWords,
    [`${set.noise}.md`]: set.noiseWords,
  };
  const files = { [`${set.sheet}.csv`]: set.rows, ...texts };

  test("is given the company's own rate, not a second piece of the sheet", async () => {
    const given = await givenFor(set.sentence, files);
    expect(given.map(({ document }) => document).sort()).toEqual(
      [set.sheet, set.other, set.rate].sort(),
    );
  });

  test("is given both the rows it compares, however far apart", async () => {
    const given = await givenFor(set.compared.sentence, files);
    for (const code of set.compared.codes) {
      expect(given.some(({ text }) => text.includes(code))).toBe(true);
    }
  });

  test("is still given another sheet of the workbook that holds the rate", async () => {
    const workbook = new WorkbookBuilder();
    const sales = workbook.sheet("Sales");
    set.rows.split("\n").forEach((row, at) => {
      const [code = "", amount = ""] = row.split(",");
      sales.text(`A${at + 1}`, code);
      if (at === 0) sales.text("B1", amount);
      else sales.number(`B${at + 1}`, Number(amount));
    });
    workbook.sheet("FX").text("A1", set.fx[0]).text("B1", set.fx[1]);
    const given = await givenFor(set.sentence, {
      [`${set.other}.md`]: set.otherWords,
      [`${set.noise}.md`]: set.noiseWords,
      [`${set.sheet}.xlsx`]: workbook.xlsx(),
    });
    expect(given.some(({ text }) => text.includes(set.fx[1]) && !text.includes("#"))).toBe(true);
  });
});

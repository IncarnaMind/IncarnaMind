/**
 * "3,200万" beside "3.2 million units" was marked supported once the AI was asked to say what a
 * right sentence's quote states (#5125): it wrote the right figure and didn't look back at its
 * verdict. The AI decides; code sends the two amounts back, and takes no verdict that can't be.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { scaleSlipOf } from "../../src/core/answers/checks/scaleSlips";
import { buildAgentShim } from "../helpers/agents";
import { checkOnOwnAi } from "../helpers/ownCheckAnswers";
import { called, citeOf } from "../helpers/ownRunShared";

const SHIPPED = "The group shipped 3.2 million units, against 2.9 million a year earlier.";
const CELL = "Marine pumps\t398200\t412600";
const UNIT_LINE = "Segment ($ thousand)\tRevenue FY2025\tRevenue FY2026";
const settled = true;

describe("an amount that is its quote's but for its zeros", () => {
  test.each([
    ["全年出货量为3,200万台。", SHIPPED, ["3,200万台", 32_000_000, 3_200_000, settled]],
    [
      "Net debt was $1.24 billion.",
      "净负债为1.24亿美元。",
      ["$1.24 billion", 1.24e9, 1.24e8, settled],
    ],
    [
      "范围一的排放量为84万吨。",
      "Emissions fell 12% to 84,000 tonnes.",
      ["84万吨", 840_000, 84_000, settled],
    ],
    [
      "养老金缺口为1.26亿英镑。",
      "The deficit narrowed to GBP 12.6 million.",
      ["1.26亿英镑", 1.26e8, 1.26e7, settled],
    ],
    [
      "收入为12.4亿美元，订单为35.6亿美元。",
      "Revenue was $1.24 billion and orders $356 million.",
      ["35.6亿美元", 3.56e9, 3.56e8, settled],
    ],
    ["员工约3.2万名。", "It employs 3,200 people.", ["3.2万名", 32_000, 3_200, false]],
    // Electricity meters, not a length.
    [
      "全年售出5,600万只电表。",
      "The group sold 5.6 million meters.",
      ["5,600万只", 5.6e7, 5.6e6, false],
    ],
    // The scale may be stated beside the table, not in the quote.
    ["船用泵收入为4.126亿美元。", CELL, ["4.126亿美元", 4.126e8, 412_600, false]],
  ])("%s beside “%s”", (sentence, quote, [said, saidValue, statedValue, stays]) => {
    expect(scaleSlipOf(sentence, [{ quote }], null)).toMatchObject({
      said,
      saidValue,
      statedValue,
      settled: stays,
    });
  });

  test.each([
    ["订单额为356百万美元。", "订单 orders: Orders peaked at $356 million in the third quarter."],
    ["集团收入为12.4亿美元，同比增长8%。", "Group revenue rose 8% to $1.24 billion."],
    ["The cap is EUR 2.5 million.", "赔偿责任总额以250万欧元为上限。"],
    ["收入约为12亿美元。", "Group revenue rose 8% to $1.24 billion."],
    ["2026年有320名员工，占10%。", "It employed 32 people in 2026, 100% of them full time."],
    ["厂区占地12.5万平方米。", "The site covers 12.5 hectares."],
    ["装机容量为120万千瓦。", "Installed capacity is 1.2 GW."],
    ["排放量为8.4万吨。", "Emissions fell to 84,000,000 kg."],
    ["销售额为3,200万美元。", "The group shipped 3.2 million units."],
    ["共有100万用户。", "One million users live in 100 cities, 1,000,000 in all."],
    ["The group shipped 32 million units.", SHIPPED],
  ])("%s isn't one beside “%s”", (sentence, quote) => {
    expect(scaleSlipOf(sentence, [{ quote }], null)).toBeNull();
  });

  test("a table's own unit line settles its cell, and shows a slip in it", () => {
    const quotes = [{ quote: CELL, around: () => `${UNIT_LINE}\n${CELL}` }];
    expect(scaleSlipOf("船用泵收入为4.126亿美元。", quotes, null)).toBeNull();
    expect(scaleSlipOf("船用泵收入为41.26亿美元。", quotes, null)).toMatchObject({
      statedValue: 412_600_000,
    });
    expect(scaleSlipOf("船用泵收入为41.26万美元。", quotes, null)).toMatchObject({
      saidValue: 412_600,
      statedValue: 412_600_000,
    });
  });

  test("the AI's own words on a quote in words show one, which it alone settles", () => {
    const quotes = [{ quote: "The group shipped some three million units." }];
    expect(scaleSlipOf("出货量为3,200万台。", quotes, "报告写的是320万台。")).toMatchObject({
      stated: "320万台",
      settled: false,
    });
    expect(scaleSlipOf("出货量为320万台。", [{ quote: SHIPPED }], "即32万台。")).toBeNull();
  });
});

describe("a “supported” on such a quote", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  const answering = async (
    sentence: string,
    file: string,
    quote: string,
    verdicts: readonly string[],
  ) => {
    const told: string[] = [];
    let at = 0;
    const checked = await checkOnOwnAi(
      sentence,
      async (agent, given) => {
        told.push(JSON.stringify(given));
        const found = await called(agent, "search", { query: quote, cited: true });
        const cite = (found.given.passages ?? [])
          .map(({ text }) => citeOf(text, quote))
          .find(Boolean);
        const verdict = verdicts[Math.min(at, verdicts.length - 1)];
        at += 1;
        return (given.sentences ?? []).map(({ n }) => ({
          n,
          verdict,
          cites: [cite],
          explanation: "报告写明，集团出货320万台。",
        }));
      },
      { "Report.md": file },
    );
    return { ...checked, told };
  };

  test("is asked for again with both amounts in full, and the AI's second look stands", async () => {
    const { told, states } = await answering("全年出货量为3,200万台。", SHIPPED, SHIPPED, [
      "supported",
      "contradicted",
    ]);
    expect(told).toHaveLength(2);
    expect(told[1]).toContain("3,200万台 in the sentence is 32,000,000");
    expect(told[1]).toContain(
      "3.2 million units in its quote, or in your explanation, is 3,200,000",
    );
    expect(states).toEqual(["contradicted"]);
  });

  test("never lands however often it is given, and ends Not checked", async () => {
    const { told, states, claims } = await answering("全年出货量为3,200万台。", SHIPPED, SHIPPED, [
      "supported",
    ]);
    expect(told[2]).toContain("so the quote can’t support it");
    expect(told).toHaveLength(3);
    expect(states).toEqual(["not-checked"]);
    expect(claims[0]?.check.reason).toBe("number-not-worked-out");
  });

  test("lands the second time from a table whose scale its lines don't state", async () => {
    const row = "| Marine pumps | 398,200 | 412,600 |";
    const table = `| Segment | FY2025 | FY2026 |\n|---|---|---|\n${row}`;
    const sentence = "船用泵收入为4.126亿美元。";
    const unstated = await answering(sentence, table, row, ["supported"]);
    expect(unstated.told).toHaveLength(2);
    expect(unstated.states).toEqual(["supported"]);
    const stated = await answering(
      sentence,
      `Amounts are in thousands of dollars.\n\n${table}`,
      row,
      ["supported"],
    );
    expect(stated.told).toHaveLength(1);
    expect(stated.states).toEqual(["supported"]);
  });
});

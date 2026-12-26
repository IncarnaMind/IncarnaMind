/**
 * "3,200万" beside "3.2 million units" was marked supported once the AI was asked to say what a
 * right sentence's quote states (#5125): it wrote the right figure and didn't look back at its
 * verdict. The AI decides; code sends the two amounts back, and takes no verdict that can't be.
 */
import type { JSONContent } from "@tiptap/core";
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
  test("keeps a full sentence's own amount under a table scale", () => {
    expect(
      scaleSlipOf("Revenue was $1,200,000.", [{ quote: "收入为12万美元。" }], null, [
        "USD thousand",
      ]),
    ).toMatchObject({ saidValue: 1_200_000, statedValue: 120_000, settled: true });
  });

  test.each(["USD 412.6", "US$ 412.6", "US $ 412.6"])(
    "reads the table's language for %s",
    (cell) => {
      expect(
        scaleSlipOf(cell, [{ quote: "Revenue was $412.6 million." }], null, ["单位：亿美元"]),
      ).toMatchObject({ saidValue: 41_260_000_000, statedValue: 412_600_000, settled: false });
    },
  );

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

  test.each([
    ["收入为4.13亿美元。", "Revenue was $412.6 million."],
    ["Revenue was $413 million.", "收入为4.126亿美元。"],
    ["收入为41.5亿美元。", "Revenue was $412.6 million."],
    ["Revenue was $4.15 billion.", "收入为4.126亿美元。"],
    ["收入为41.26万元。", "Revenue was 412.6 thousand yuan."],
    ["Revenue was 412.6 thousand yuan.", "收入为41.26万元。"],
    [
      "收入为4.13亿美元，2026年共320人。",
      "In 2026 revenue was $412.6 million and staff numbered 320.",
    ],
    [
      "In 2026 revenue was $413 million and staff numbered 320.",
      "2026年收入为4.126亿美元，员工320人。",
    ],
    ["收入为4.13亿欧元。", "Revenue was EUR 412.6 million, and expenses EUR 41.3 million."],
    ["Revenue was EUR 413 million.", "收入为4.126亿欧元，支出为4,130万欧元。"],
    ["收入为4.13亿欧元。", "Revenue was $412.6 million."],
    ["Revenue was EUR 413 million.", "收入为4.126亿美元。"],
    ["总额为4.13亿美元。", "The total was $412.6 million, including $41.26 million in fees."],
    ["The total was $413 million.", "总额为4.126亿美元，其中费用为4,126万美元。"],
    ["收入约为4.13亿美元。", "Revenue was $412.6 million."],
    ["Revenue was about $413 million.", "收入为4.126亿美元。"],
    ["收入近4.13亿美元。", "Revenue was $412.6 million."],
    ["Revenue was almost $413 million.", "收入为4.126亿美元。"],
    ["收入超过4.1亿美元。", "Revenue was $412.6 million."],
    ["Revenue was over $410 million.", "收入为4.126亿美元。"],
  ])("does not ask again for %s beside %s", (sentence, quote) => {
    expect(scaleSlipOf(sentence, [{ quote }], null)).toBeNull();
  });

  test.each([
    ["41.26", "收入为41.26万元。", "Revenue was 412.6 thousand yuan.", "单位：万元"],
    ["412.6", "Revenue was 412.6 thousand yuan.", "收入为41.26万元。", "CNY thousand"],
    ["4.13", "收入为4.13亿美元。", "Revenue was $412.6 million.", "单位：亿美元"],
    ["413", "Revenue was $413 million.", "收入为4.126亿美元。", "USD million"],
    ["41.5", "收入为41.5亿美元。", "Revenue was $412.6 million.", "单位：亿美元"],
    ["4150", "Revenue was $4.15 billion.", "收入为4.126亿美元。", "USD million"],
    [
      "4.13",
      "收入为4.13亿欧元。",
      "Revenue was EUR 412.6 million and costs EUR 41.3 million.",
      "单位：亿欧元",
    ],
    [
      "413",
      "Revenue was EUR 413 million.",
      "收入为4.126亿欧元，支出为4,130万欧元。",
      "EUR million",
    ],
    ["4.13", "收入为4.13亿欧元。", "Revenue was $412.6 million.", "单位：亿欧元"],
    ["413", "Revenue was EUR 413 million.", "收入为4.126亿美元。", "EUR million"],
  ])("keeps right table %s beside %s", (cell, _sentence, quote, heading) => {
    expect(scaleSlipOf(cell, [{ quote }], null, [heading])).toBeNull();
  });

  test("a report table's scale is asked about, but cannot settle the result by itself", () => {
    const slip = scaleSlipOf("41.3", [{ quote: "Revenue was $412.6 million." }], null, [
      "单位：亿美元",
    ]);
    expect(slip?.saidValue).toBeCloseTo(4.13e9, 4);
    expect(slip).toMatchObject({ statedValue: 412.6e6, settled: false });
  });

  test("does not apply a currency caption to a headcount in the next column", () => {
    expect(
      scaleSlipOf("3200", [{ quote: "员工人数为3,200。" }], null, ["Employees", "USD thousand"]),
    ).toBeNull();
  });

  test("does not apply a Chinese currency caption to an English headcount", () => {
    expect(
      scaleSlipOf("3200", [{ quote: "The company has 3,200 employees." }], null, [
        "员工人数",
        "单位：千美元",
      ]),
    ).toBeNull();
  });

  test("a caption and column can state the same scale", () => {
    expect(
      scaleSlipOf("4130", [{ quote: "收入为4.13亿美元。" }], null, [
        "USD million",
        "Amounts in millions",
      ]),
    ).toMatchObject({ saidValue: 4.13e9, statedValue: 4.13e8, settled: false });
  });

  test("does not pick a scale from an unrelated table column", () => {
    expect(
      scaleSlipOf("41.3", [{ quote: "Revenue was $412.6 million." }], null, ["FY2026"]),
    ).toBeNull();
    expect(
      scaleSlipOf("41.3", [{ quote: "Revenue was $412.6 million." }], null, [
        "USD million / CNY thousand",
      ]),
    ).toBeNull();
  });

  test.each([
    ["收入为41.26万元。", "Revenue\t412.6", "CNY thousand"],
    ["Revenue was 412.6 thousand yuan.", "收入\t41.26", "单位：万元"],
  ])(
    "does not ask again when the source table supplies its scale: %s",
    (sentence, quote, heading) => {
      expect(
        scaleSlipOf(sentence, [{ quote, around: () => `${heading}\n${quote}` }], null),
      ).toBeNull();
    },
  );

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

  test("asks again when the amount is rounded and ten times the source", async () => {
    const sentence = "收入为41.3亿美元。";
    const source = "Revenue was $412.6 million.";
    const { told, states } = await answering(sentence, source, source, [
      "supported",
      "contradicted",
    ]);
    expect(told).toHaveLength(2);
    expect(told[1]).toContain("4,130,000,000");
    expect(told[1]).toContain("412,600,000");
    expect(states).toEqual(["contradicted"]);
  });

  test.each([
    ["收入为9800万美元。", "Revenue was $97.9 million, and capital spending was $1 million."],
    ["Revenue was $98 million.", "收入为9790万美元，资本支出为100万美元。"],
  ])(
    "keeps the supported verdict for %s with a separate one-digit amount",
    async (sentence, source) => {
      const { told, states } = await answering(sentence, source, source, ["supported"]);
      expect(told).toHaveLength(1);
      expect(states).toEqual(["supported"]);
    },
  );

  test.each([
    ["a Chinese column", "单位：亿美元", "41.3", "Revenue was $412.6 million.", true, false],
    ["a punctuated cell", "单位：亿美元", "41.3.", "Revenue was $412.6 million.", true, false],
    ["an English column", "USD million", "4130", "收入为4.13亿美元。", true, false],
    [
      "a rounded Chinese amount",
      "单位：亿美元",
      "4.13",
      "Revenue was $412.6 million.",
      false,
      false,
    ],
    ["a rounded English amount", "USD million", "413", "收入为4.126亿美元。", false, false],
    ["a Chinese caption", "单位：亿美元", "41.3", "Revenue was $412.6 million.", true, true],
    [
      "a model that repeats supported for a caption",
      "单位：亿美元",
      "41.3",
      "Revenue was $412.6 million.",
      true,
      true,
      true,
    ],
    ["an English caption", "USD million", "4130", "收入为4.13亿美元。", true, true],
    [
      "a complete sentence",
      "USD thousand",
      "Revenue was $1,200,000.",
      "收入为12万美元。",
      true,
      true,
      true,
    ],
    ["a currency code", "单位：亿美元", "USD 412.6", "Revenue was $412.6 million.", true, true],
    ["an English headcount", "USD thousand", "3200", "员工人数为3,200。", false, true],
    [
      "a Chinese headcount",
      "单位：千美元",
      "3200",
      "The company has 3,200 employees.",
      false,
      true,
    ],
  ])(
    "reads %s for its bare amount",
    async (_title, unit, amount, source, retry, caption, repeatSupported = false) => {
      const paragraph = (text: string): JSONContent => ({
        type: "paragraph",
        attrs: { id: crypto.randomUUID() },
        content: [{ type: "text", text }],
      });
      const row = (type: "tableHeader" | "tableCell", ...texts: string[]): JSONContent => ({
        type: "tableRow",
        content: texts.map((text) => ({
          type,
          attrs: { colspan: 1, rowspan: 1 },
          content: [paragraph(text)],
        })),
      });
      const label =
        amount === "3200" ? (unit.startsWith("单位") ? "员工人数" : "Employees") : "Revenue";
      const table: JSONContent = {
        type: "table",
        attrs: { id: crypto.randomUUID() },
        content: [
          row("tableHeader", "Item", caption ? label : unit),
          row("tableCell", label, amount),
        ],
      };
      const told: string[] = [];
      let reports = 0;
      const checked = await checkOnOwnAi(
        caption ? [paragraph(unit), table] : table,
        async (agent, given) => {
          told.push(JSON.stringify(given));
          const found = await called(agent, "search", { query: source, cited: true });
          const cite = (found.given.passages ?? [])
            .map(({ text }) => citeOf(text, source))
            .find(Boolean);
          reports++;
          return (given.sentences ?? []).map(({ n, text }) =>
            text.includes(amount)
              ? {
                  n,
                  verdict: reports === 1 || repeatSupported ? "supported" : "contradicted",
                  cites: [cite],
                  explanation: source,
                }
              : { n, verdict: "nothing to check" },
          );
        },
        { "Report.md": source },
      );
      const settledSentence = amount === "Revenue was $1,200,000.";
      expect(told).toHaveLength(settledSentence ? 3 : retry ? 2 : 1);
      if (retry) {
        const expected =
          amount === "Revenue was $1,200,000."
            ? "1,200,000"
            : amount === "USD 412.6"
              ? "41,260,000,000"
              : "4,130,000,000";
        expect(told[1]).toContain(expected);
        if (settledSentence) expect(told[2]).toContain("can’t support");
      }
      expect(checked.states).toContain(
        settledSentence ? "not-checked" : retry && !repeatSupported ? "contradicted" : "supported",
      );
    },
    60_000,
  );

  test.each([
    [
      "the sentence language beside an English caption",
      "收入41.26亿美元。",
      "Revenue was $412.6 million.",
      "Revenue of the company from the sale of marine pumps and related services across the worldwide distribution network (USD million)",
    ],
    [
      "a headcount beside a scaled amount",
      "Revenue was $41.3 and headcount was 32,000 employees.",
      "收入为4,130万美元，员工为3,200人。",
      "USD million",
    ],
  ])(
    "keeps checking %s",
    async (_label, sentence, source, caption) => {
      const paragraph = (text: string): JSONContent => ({
        type: "paragraph",
        attrs: { id: crypto.randomUUID() },
        content: [{ type: "text", text }],
      });
      const cell = (text: string): JSONContent => ({
        type: "tableCell",
        attrs: { colspan: 1, rowspan: 1 },
        content: [paragraph(text)],
      });
      const table: JSONContent = {
        type: "table",
        attrs: { id: crypto.randomUUID() },
        content: [{ type: "tableRow", content: [cell(sentence)] }],
      };
      let reports = 0;
      const checked = await checkOnOwnAi(
        [paragraph(caption), table],
        async (agent, given) => {
          const found = await called(agent, "search", { query: source, cited: true });
          const cite = (found.given.passages ?? [])
            .map(({ text }) => citeOf(text, source))
            .find(Boolean);
          reports++;
          return (given.sentences ?? []).map(({ n, text }) =>
            text.includes(sentence)
              ? {
                  n,
                  verdict: reports === 1 ? "supported" : "contradicted",
                  cites: [cite],
                  explanation: source,
                }
              : { n, verdict: "nothing to check" },
          );
        },
        { "Report.md": source },
      );
      expect(reports).toBe(2);
      expect(checked.states).toContain("contradicted");
    },
    60_000,
  );

  test("never lands however often it is given, and ends Not checked", async () => {
    const { told, states, claims } = await answering("全年出货量为3,200万台。", SHIPPED, SHIPPED, [
      "supported",
    ]);
    expect(told[2]).toContain("so the quote can’t support it");
    expect(told).toHaveLength(3);
    expect(states).toEqual(["not-checked"]);
    expect(claims[0]?.check.reason).toBe("number-not-worked-out");
  });

  test("repeated results in one report do not use up the later chances", async () => {
    let reports = 0;
    const checked = await checkOnOwnAi(
      "全年出货量为3,200万台。",
      async (agent, given) => {
        const found = await called(agent, "search", { query: SHIPPED, cited: true });
        const cite = (found.given.passages ?? [])
          .map(({ text }) => citeOf(text, SHIPPED))
          .find(Boolean);
        reports++;
        const n = given.sentences?.[0]?.n;
        if (n === undefined) return [];
        const result = {
          n,
          verdict: reports === 1 ? "supported" : "contradicted",
          cites: [cite],
          explanation: SHIPPED,
        };
        return reports === 1 ? [result, result, result] : [result];
      },
      { "Report.md": SHIPPED },
    );
    expect(reports).toBe(2);
    expect(checked.states).toEqual(["contradicted"]);
  });

  test("a supported result that says its quote is otherwise needs a look", async () => {
    let reports = 0;
    const checked = await checkOnOwnAi(
      "全年出货量为3,200万台。",
      async (agent, given) => {
        const found = await called(agent, "search", { query: SHIPPED, cited: true });
        const cite = (found.given.passages ?? [])
          .map(({ text }) => citeOf(text, SHIPPED))
          .find(Boolean);
        reports++;
        return (given.sentences ?? []).map(({ n }) => ({
          n,
          verdict: "supported",
          cites: [cite],
          otherwise: [cite],
          explanation: SHIPPED,
        }));
      },
      { "Report.md": SHIPPED },
    );
    expect(reports).toBe(1);
    expect(checked.states).toEqual(["contradicted"]);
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

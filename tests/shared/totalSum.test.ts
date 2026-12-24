import { describe, expect, test } from "vitest";
import { type TotalRow, type TotalSum, totalSums } from "../../src/shared/totalSum";

/** A table from its cells' words, its first row marked as a heading only where `marked`. */
const tableOf = (rows: readonly (readonly string[])[], marked: boolean): TotalRow[] =>
  rows.map((cells, row) => ({
    slots: cells.map((text) => ({
      text,
      header: marked && row === 0,
      across: false,
      down: false,
      span: 1,
    })),
  }));

const said = (sums: readonly TotalSum[]) =>
  sums.map(({ says, adds, agrees }) => `${adds} ${agrees ? "=" : "≠"} ${says}`);

const EN = ["Region", "Sales"];
const ZH = ["地区", "销售额"];

type Case = [name: string, rows: string[][], said: string[]];

describe("what the rows above a total add to", () => {
  const added: Case[] = [
    ["a right total", [EN, ["North", "120"], ["South", "280"], ["Total", "400"]], ["400 = 400"]],
    ["a wrong total", [EN, ["North", "120"], ["South", "280"], ["Total", "410"]], ["400 ≠ 410"]],
    ["一个对的合计", [ZH, ["华北", "120"], ["华南", "280"], ["合计", "400"]], ["400 = 400"]],
    ["一个错的合计", [ZH, ["华北", "120"], ["华南", "280"], ["合计", "410"]], ["400 ≠ 410"]],
    [
      "thousands separators",
      [EN, ["North", "3,334"], ["South", "3,333"], ["Total", "6,667"]],
      ["6,667 = 6,667"],
    ],
    [
      "thousands separators, wrong",
      [EN, ["North", "3,334"], ["South", "3,333"], ["Total", "6,767"]],
      ["6,667 ≠ 6,767"],
    ],
    [
      "thousands with decimals",
      [EN, ["North", "1,200.50"], ["South", "800.25"], ["Total", "2,100.75"]],
      ["2,000.75 ≠ 2,100.75"],
    ],
    ["decimal commas", [EN, ["Nord", "1,25"], ["Süd", "2,50"], ["Total", "3,75"]], ["3,75 = 3,75"]],
    [
      "a cost in brackets",
      [EN, ["Revenue", "500"], ["Costs", "(100)"], ["Total", "400"]],
      ["400 = 400"],
    ],
    [
      "a cost in brackets, wrong",
      [EN, ["Revenue", "500"], ["Costs", "(100)"], ["Total", "450"]],
      ["400 ≠ 450"],
    ],
    [
      "full-width brackets",
      [ZH, ["收入", "500"], ["成本", "（100）"], ["合计", "450"]],
      ["400 ≠ 450"],
    ],
    [
      "money",
      [EN, ["North", "£1,200"], ["South", "£800"], ["Total", "£2,100"]],
      ["£2,000 ≠ £2,100"],
    ],
    [
      "a currency only on the first and last rows",
      [EN, ["North", "$150"], ["South", "250"], ["Total", "$400"]],
      ["$400 = $400"],
    ],
    [
      "yen or yuan",
      [ZH, ["华北", "¥1,200"], ["华南", "¥800"], ["合计", "¥2,100"]],
      ["¥2,000 ≠ ¥2,100"],
    ],
    [
      "a scale word",
      [ZH, ["华北", "1.2万"], ["华南", "0.8万"], ["合计", "3.0万"]],
      ["2.0万 ≠ 3.0万"],
    ],
    [
      "scales on every figure",
      [EN, ["North", "£1.2bn"], ["South", "£300m"], ["Total", "£1.9bn"]],
      ["£1.5bn ≠ £1.9bn"],
    ],
    [
      "a dash for nothing",
      [EN, ["North", "120"], ["East", "–"], ["South", "280"], ["Total", "420"]],
      ["400 ≠ 420"],
    ],
    [
      "a total named for what it adds",
      [EN, ["North", "120"], ["South", "280"], ["Total sales", "430"]],
      ["400 ≠ 430"],
    ],
    ["总额", [ZH, ["华北", "120"], ["华南", "280"], ["总额", "430"]], ["400 ≠ 430"]],
    [
      "subtotals under a grand total",
      [
        EN,
        ["North", "120"],
        ["South", "280"],
        ["Subtotal", "400"],
        ["East", "50"],
        ["West", "70"],
        ["Subtotal", "120"],
        ["Grand total", "620"],
      ],
      ["400 = 400", "120 = 120", "520 ≠ 620"],
    ],
    [
      "小计和总计",
      [
        ZH,
        ["华北", "120"],
        ["华南", "280"],
        ["小计", "430"],
        ["华东", "50"],
        ["华西", "70"],
        ["小计", "120"],
        ["总计", "550"],
      ],
      ["400 ≠ 430", "120 = 120", "550 = 550"],
    ],
    [
      "a unit row under the heading",
      [EN, ["", "£m"], ["North", "120"], ["South", "280"], ["Total", "430"]],
      ["400 ≠ 430"],
    ],
    [
      "a number for each row",
      [
        ["No.", "Region", "Sales"],
        ["1", "North", "120"],
        ["2", "South", "280"],
        ["", "Total", "430"],
      ],
      ["400 ≠ 430"],
    ],
  ];
  test.each(added)("%s", (_, rows, expected) => {
    expect(said(totalSums(tableOf(rows, true)))).toEqual(expected);
    expect(said(totalSums(tableOf(rows, false)))).toEqual(expected);
  });

  const silent: [name: string, rows: string[][]][] = [
    ["growth rates", [EN, ["North", "12%"], ["South", "8%"], ["Total", "10%"]]],
    [
      "rates under a percent heading",
      [
        ["Region", "Growth (%)"],
        ["North", "12"],
        ["South", "8"],
        ["Total", "31"],
      ],
    ],
    ["average prices", [EN, ["North", "120"], ["South", "280"], ["Total", "200"]]],
    [
      "均价",
      [
        ["地区", "均价"],
        ["华北", "120"],
        ["华南", "280"],
        ["合计", "200"],
      ],
    ],
    [
      "a region above its countries",
      [
        EN,
        ["Europe", "300"],
        ["UK", "100"],
        ["France", "200"],
        ["Asia", "500"],
        ["China", "350"],
        ["Japan", "150"],
        ["Total", "800"],
      ],
    ],
    [
      "a region above its one country",
      [EN, ["Europe", "300"], ["UK", "300"], ["Asia", "500"], ["China", "500"], ["Total", "800"]],
    ],
    [
      "a region below its countries",
      [EN, ["UK", "100"], ["France", "200"], ["Europe", "300"], ["Asia", "510"], ["Total", "810"]],
    ],
    [
      "of which",
      [EN, ["North", "120"], ["of which online", "30"], ["South", "280"], ["Total", "430"]],
    ],
    ["其中", [ZH, ["华北", "120"], ["其中：线上", "30"], ["华南", "280"], ["合计", "430"]]],
    ["rounding", [EN, ["North", "33"], ["South", "33"], ["East", "33"], ["Total", "100"]]],
    ["rounded decimals", [ZH, ["华北", "1.3"], ["华南", "1.3"], ["华东", "1.3"], ["合计", "4.0"]]],
    ["two currencies", [EN, ["North", "£120"], ["South", "€280"], ["Total", "£430"]]],
    ["a scale on some figures", [EN, ["North", "1.2m"], ["South", "300"], ["Total", "2.5m"]]],
    ["a cost without its sign", [EN, ["Revenue", "500"], ["Discount", "100"], ["Total", "450"]]],
    ["a total above its rows", [EN, ["Total", "430"], ["North", "120"], ["South", "280"]]],
    [
      "a total above its rows and one below",
      [EN, ["Total", "430"], ["North", "120"], ["South", "280"], ["Grand total", "430"]],
    ],
    ["a figure missing", [EN, ["North", "120"], ["South", ""], ["Total", "430"]]],
    ["a figure not given", [EN, ["North", "120"], ["South", "n/a"], ["Total", "430"]]],
    ["about", [ZH, ["华北", "约120"], ["华南", "280"], ["合计", "430"]]],
    ["a range", [EN, ["North", "100–120"], ["South", "280"], ["Total", "430"]]],
    ["one row", [EN, ["North", "120"], ["Total", "430"]]],
    ["words beside a figure", [EN, ["North", "120 of 200"], ["South", "280"], ["Total", "430"]]],
    [
      "a running balance",
      [
        ["Month", "Balance"],
        ["January", "100"],
        ["February", "150"],
        ["Total", "150"],
      ],
    ],
    [
      "years",
      [
        ["Office", "Opened"],
        ["Leeds", "1998"],
        ["York", "2004"],
        ["Total", "4500"],
      ],
    ],
    ["no total", [EN, ["North", "120"], ["South", "280"]]],
  ];
  test.each(silent)("says nothing for %s", (_, rows) => {
    expect(said(totalSums(tableOf(rows, true)))).toEqual([]);
    expect(said(totalSums(tableOf(rows, false)))).toEqual([]);
  });
});

// protects=a figure in brackets with its unit inside, or an approximate one, is a part of its total (#2994); fails_when=its row is left out of the sum, so the AI is asked about a gap that isn't there; no_claim=a figure beside other words ("2000 pa")
describe("a figure in brackets, and one that is about", () => {
  const read: Case[] = [
    [
      "(2km)",
      [
        ["Detour", "(2km)"],
        ["North", "5km"],
        ["South", "6km"],
        ["Total", "9km"],
      ],
      ["9km = 9km"],
    ],
    [
      "(¥9)",
      [
        ["退款", "(¥9)"],
        ["甲", "¥50"],
        ["乙", "¥60"],
        ["合计", "¥101"],
      ],
      ["¥101 = ¥101"],
    ],
    [
      "（78650万元）",
      [
        ["减值", "（78650万元）"],
        ["甲", "100000万元"],
        ["乙", "50000万元"],
        ["合计", "81350万元"],
      ],
      ["71,350万元 ≠ 81350万元"],
    ],
    [
      "(2000)",
      [
        ["Refund", "(2000)"],
        ["North", "5000"],
        ["South", "6000"],
        ["Total", "9000"],
      ],
      ["9,000 = 9000"],
    ],
    [
      "about 2000",
      [
        ["Rent", "about 2000"],
        ["Food", "500"],
        ["Fun", "300"],
        ["Total", "2800"],
      ],
      ["2,800 = 2800"],
    ],
    [
      "约2000",
      [
        ["房租", "约2000"],
        ["伙食", "500"],
        ["娱乐", "300"],
        ["合计", "2800"],
      ],
      ["2,800 = 2800"],
    ],
    [
      "2000左右",
      [
        ["房租", "2000左右"],
        ["伙食", "500"],
        ["娱乐", "300"],
        ["合计", "2800"],
      ],
      ["2,800 = 2800"],
    ],
    [
      "about 2000, wrong",
      [
        ["Rent", "about 2000"],
        ["Food", "500"],
        ["Fun", "300"],
        ["Total", "2900"],
      ],
      [],
    ],
    [
      "约2000，错的",
      [
        ["房租", "约2000"],
        ["伙食", "500"],
        ["娱乐", "300"],
        ["合计", "2900"],
      ],
      [],
    ],
  ];
  test.each(read)("%s", (_, rows, expected) => {
    expect(said(totalSums(tableOf(rows, false)))).toEqual(expected);
    const [first = []] = rows;
    const heading = first.map((_cell, column) => (column === 0 ? "Item" : "Amount"));
    expect(said(totalSums(tableOf([heading, ...rows], true)))).toEqual(expected);
  });
});

describe("a first row nothing marks as a heading", () => {
  test("agrees where it does as a row, and says nothing where only leaving it out agrees", () => {
    const year = [
      ["Region", "2024"],
      ["North", "1,200"],
      ["South", "800"],
      ["Total", "2,000"],
    ];
    const data = [
      ["North", "120"],
      ["South", "280"],
      ["East", "100"],
      ["Total", "500"],
    ];
    expect(totalSums(tableOf(year, false))).toEqual([]);
    expect(said(totalSums(tableOf(data, false)))).toEqual(["500 = 500"]);
  });

  test("says otherwise only where it does neither way, by the nearer sum", () => {
    const year = [
      ["Region", "2024"],
      ["North", "1,200"],
      ["South", "800"],
      ["Total", "2,100"],
    ];
    const data = [
      ["North", "120"],
      ["South", "280"],
      ["East", "100"],
      ["Total", "520"],
    ];
    const [asYear] = totalSums(tableOf(year, false));
    expect(asYear).toMatchObject({ adds: "2,000", agrees: false, heading: "2024" });
    expect(asYear?.rows).toEqual([
      { row: 1, label: "North", figure: "1,200", value: 1200 },
      { row: 2, label: "South", figure: "800", value: 800 },
    ]);
    const [asRow] = totalSums(tableOf(data, false));
    expect(asRow).toMatchObject({ adds: "500", agrees: false });
    expect(asRow?.rows).toHaveLength(3);
  });
});

describe("cells that aren't one row and one column", () => {
  const slot = (text: string, more: object = {}) => ({
    text,
    header: false,
    across: false,
    down: false,
    span: 1,
    ...more,
  });
  const plain = (...cells: string[]): TotalRow => ({ slots: cells.map((text) => slot(text)) });
  const head = plain("Region", "Sales");

  test("reads a total written across its row", () => {
    const text = "Total — 430";
    const across: TotalRow = {
      slots: [slot(text, { span: 2 }), slot(text, { across: true, span: 2 })],
    };
    const rows = [head, plain("North", "120"), plain("South", "280"), across];
    expect(said(totalSums(rows))).toEqual(["400 ≠ 430"]);
  });

  test("says nothing where a figure covers two rows", () => {
    const merged: TotalRow = { slots: [slot("South"), slot("120", { down: true })] };
    expect(totalSums([head, plain("North", "120"), merged, plain("Total", "430")])).toEqual([]);
  });

  test("passes over a heading across the table", () => {
    const text = "Europe";
    const across: TotalRow = {
      slots: [slot(text, { span: 2 }), slot(text, { across: true, span: 2 })],
    };
    const rows = [head, across, plain("UK", "120"), plain("France", "280"), plain("Total", "430")];
    expect(said(totalSums(rows))).toEqual(["400 ≠ 430"]);
  });

  test("takes the User's word for what a row is", () => {
    const rows = [head, plain("North", "120"), plain("South", "280")];
    expect(said(totalSums([...rows, { ...plain("All regions", "430"), role: "total" }]))).toEqual([
      "400 ≠ 430",
    ]);
    expect(totalSums([...rows, { ...plain("Total", "430"), role: "detail" }])).toEqual([]);
  });

  test("adds each column by itself", () => {
    const rows = [
      plain("Region", "Sales", "Costs", "Growth"),
      plain("North", "120", "(20)", "4%"),
      plain("South", "280", "(30)", "6%"),
      plain("Total", "430", "(50)", "5%"),
    ];
    expect(said(totalSums(rows))).toEqual(["400 ≠ 430", "(50) = (50)"]);
  });
});

// protects=a cell of any shape is read in the time its length takes; fails_when=an open bracket before a long run of spaces holds the check for minutes
test("a bracket left open before a long run of spaces is read at once", () => {
  const blank = `(${" ".repeat(50_000)}x`;
  const rows = [EN, ["North", "120"], ["South", "280"], [blank, "( 0 )"], ["Total", "400"]];
  expect(said(totalSums(tableOf(rows, true)))).toEqual(["400 = 400"]);
});

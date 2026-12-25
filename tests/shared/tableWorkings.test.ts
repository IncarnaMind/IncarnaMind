import { describe, expect, test } from "vitest";
import { lastTotalOf } from "../../src/shared/lastTotal";
import { tableWorkings } from "../../src/shared/tableWorkings";
import type { TotalRow } from "../../src/shared/totalSum";

const tableOf = (rows: readonly (readonly string[])[]): TotalRow[] =>
  rows.map((cells) => ({
    slots: cells.map((text) => ({ text, header: false, across: false, down: false, span: 1 })),
  }));

/** Each figure from row `from` on that others work out: "says = how", or "says ≠ how (what it gives)". */
const said = (rows: readonly (readonly string[])[], from = 0) =>
  tableWorkings(tableOf(rows))
    .workings.filter(({ row }) => row >= from)
    .sort((one, other) => one.row - other.row)
    .map(({ says, of = "sum", gives, agrees }) =>
      agrees ? `${says} = ${of}` : `${says} ≠ ${of} (${gives})`,
    );

const EN = ["Item", "Qty", "Unit price", "Amount"];
const ZH = ["名称", "数量", "单价", "金额"];
const LINES = [
  ["Shelf", "24", "38.50", "924.00"],
  ["Locker", "30", "58.00", "1,740.00"],
  ["Chair", "90", "19.80", "1,782.00"],
];
const RIGHT = ["924.00 = 24 × 38.50", "1,740.00 = 30 × 58.00", "1,782.00 = 90 × 19.80"];

type Case = [name: string, rows: string[][], said: string[]];

describe("a line's total from its quantity and price", () => {
  test.each<Case>([
    ["every line right", [EN, ...LINES], RIGHT],
    [
      "one line wrong",
      [EN, ...LINES, ["Desk", "30", "58.00", "1,728.00"]],
      [...RIGHT, "1,728.00 ≠ 30 × 58.00 (1,740.00)"],
    ],
    [
      "数量带单位",
      [ZH, ["墙架", "24个", "38.50", "924.00"], ["椅子", "90把", "19.80", "1,782.00"]],
      ["924.00 = 24个 × 38.50", "1,782.00 = 90把 × 19.80"],
    ],
    ["a one-line invoice", [EN, ["Design", "12", "85.00", "1,020.00"]], ["1,020.00 = 12 × 85.00"]],
    ["一行的发票", [ZH, ["设计", "12", "85.00", "1,020.00"]], ["1,020.00 = 12 × 85.00"]],
    ["one line that doesn't come out", [EN, ["Design", "12", "85.00", "1,120.00"]], []],
    [
      "two lines, one of them wrong",
      [EN, ["Design", "12", "85.00", "1,020.00"], ["Travel", "3", "40.00", "140.00"]],
      ["1,020.00 = 12 × 85.00"],
    ],
    ["a quantity of one", [EN, ["Delivery", "1", "260.00", "260.00"]], []],
    [
      "small numbers that multiply by chance",
      [
        ["Team", "A", "B", "C"],
        ["Red", "2", "3", "6"],
      ],
      [],
    ],
    [
      "a yuan rounded off",
      [ZH, ...LINES, ["木料", "7", "33.33", "233"]],
      [...RIGHT, "233 = 7 × 33.33"],
    ],
    ["a price shown rounded", [EN, ...LINES, ["Rope", "3", "3.33", "10.00"]], RIGHT],
    [
      "columns that don't multiply",
      [
        ["Region", "2024", "2025", "2026"],
        ["North", "120", "135", "150"],
        ["South", "80", "95", "110"],
        ["East", "60", "72", "81"],
      ],
      [],
    ],
  ])("%s", (_, rows, expected) => {
    expect(said(rows)).toEqual(expected);
  });
});

const under = (...rows: string[][]): string[][] => [
  EN,
  ...LINES,
  ["Subtotal", "", "", "4,446.00"],
  ...rows,
];
const below = (rows: string[][]) => said(rows, 5);

describe("what is taken on a total, and the total under it", () => {
  test.each<Case>([
    [
      "a discount, tax on what is left, and the totals",
      under(
        ["Discount 5%", "", "", "-222.30"],
        ["Total excluding VAT", "", "", "4,223.70"],
        ["VAT at 20%", "", "", "844.74"],
        ["Total including VAT", "", "", "5,068.44"],
      ),
      [
        "-222.30 = −5% × 4,446.00",
        "4,223.70 = sum",
        "844.74 = 20% × 4,223.70",
        "5,068.44 = 4,223.70 + 844.74",
      ],
    ],
    [
      "增值税和价税合计",
      under(["增值税（13%）", "", "", "577.98"], ["价税合计", "", "", "5,023.98"]),
      ["577.98 = 13% × 4,446.00", "5,023.98 = sum"],
    ],
    [
      "tax worked out on the total before the discount, which is named",
      under(
        ["Discount 5%", "", "", "-222.30"],
        ["Total excluding VAT", "", "", "4,223.70"],
        ["VAT at 20%", "", "", "889.20"],
      ),
      ["-222.30 = −5% × 4,446.00", "4,223.70 = sum", "889.20 = 20% × 4,446.00 (Subtotal)"],
    ],
    [
      "tax that is no percentage of any total",
      under(["VAT at 20%", "", "", "800.00"]),
      ["800.00 ≠ 20% × 4,446.00 (889.20)"],
    ],
    [
      "a total with the tax already in it, which isn't said to be wrong",
      under(["VAT at 20%", "", "", "889.20"], ["Total including VAT", "", "", "4,446.00"]),
      ["889.20 = 20% × 4,446.00"],
    ],
    ["tax with no rate", under(["VAT", "", "", "889.20"]), []],
  ])("%s", (_, rows, expected) => {
    expect(below(rows)).toEqual(expected);
  });

  test("tax rounded on each line is right too", () => {
    const lines = [
      ["Pen", "3.33"],
      ["Pad", "3.33"],
      ["Cup", "3.33"],
    ];
    const rows = [["Item", "Amount"], ...lines, ["Subtotal", "9.99"], ["VAT at 20%", "2.01"]];
    expect(said(rows)).toContain("2.01 = 20% × 9.99");
  });
});

describe("a sheet that starts as a letter", () => {
  const bill = [...LINES, ["Subtotal", "", "", "4,446.00"], ["VAT at 20%", "", "", "889.20"]];
  const comesTo = [...RIGHT, "4,446.00 = sum", "889.20 = 20% × 4,446.00"];
  test.each<Case>([
    ["its lines, then the headings", [["Quotation"], ["Date: 22 December 2026"], [], EN], comesTo],
    ["抬头在表头上面", [["报价单"], ["日期：2026年12月22日"], ZH], comesTo],
    ["a number above the amounts", [["Invoice no.", "", "", "4711"], EN], comesTo],
    ["no letter", [EN], comesTo],
    [
      "a row under the headings with no amount yet, which its total may count",
      [["Quotation"], ["For the school"], EN, ["Desk", "2", "", ""]],
      [...RIGHT, "889.20 = 20% × 4,446.00"],
    ],
  ])("%s", (_, above, expected) => {
    expect(said([...above, ...bill])).toEqual(expected);
  });

  test("the sums a stored result rests on are read as before", () => {
    expect(tableWorkings(tableOf([["Quotation"], ["For the school"], EN, ...bill])).sums).toEqual(
      [],
    );
  });
});

test("the last total is the one an amount in words is of", () => {
  expect(
    lastTotalOf(tableOf(under(["VAT", "", "", "889.20"], ["Total", "", "", "5,335.20"]))),
  ).toMatchObject({ label: "Total", figure: { value: 5335.2 } });
  expect(lastTotalOf(tableOf([EN, ...LINES]))).toBeNull();
});

// protects=a sheet of 80 columns is checked as readily as one of 10 with as many cells; fails_when=each column reads every cell to its left again, which held the app up for minutes
test("a wide table's cells are read no more often than a narrow one's", () => {
  const readsPerCell = (columns: number, rows: number) => {
    let reads = 0;
    const table = Array.from(
      { length: rows },
      (_, r): TotalRow => ({
        slots: Array.from({ length: columns }, (_, c) => ({
          get text() {
            reads++;
            return r === 0 ? `Q${c}` : c === 0 ? `Answer ${r}` : String((r * 7 + c * 13) % 5);
          },
          header: r === 0,
          across: false,
          down: false,
          span: 1,
        })),
      }),
    );
    tableWorkings(table);
    return reads / (columns * rows);
  };
  expect(readsPerCell(80, 40)).toBeLessThan(readsPerCell(10, 320) * 1.5);
});

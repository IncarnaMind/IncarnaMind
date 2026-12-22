/**
 * Sums that stop short of a figure beside their range (#4972): which are named, and which aren't
 * because the workbook accounts for the figure or it is no figure of the list.
 */
import { describe, expect, test } from "vitest";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { leftOutOfTotals } from "../../src/core/workbooks/leftOut";
import { workbookModel } from "../../src/core/workbooks/model";
import { WorkbookEngine } from "../../src/core/workbooks/recalculate";
import { refOf, WorkbookBuilder } from "../helpers/financeWorkbooks";
import { filtered, rowsHidden, withParts } from "../helpers/workbookParts";

type Value = string | number | null;
type Rows = readonly (readonly Value[])[];

/** Rows from A1: "=" starts a formula, whose saved result doesn't matter here. */
function fill(book: WorkbookBuilder, name: string, rows: Rows): void {
  const sheet = book.sheet(name);
  rows.forEach((cells, row) => {
    cells.forEach((value, column) => {
      const ref = refOf(column, row + 1);
      if (typeof value === "number") sheet.number(ref, value);
      else if (value?.startsWith("=")) sheet.formula(ref, value.slice(1), 1);
      else if (value?.endsWith("%")) sheet.number(ref, Number(value.slice(0, -1)) / 100, "percent");
      else if (value !== null) sheet.text(ref, value);
    });
  });
}

/** "Sheet!B6: Railway Station (52000)" for each total named. */
async function named(
  sheets: Record<string, Rows>,
  names: Record<string, string> = {},
  first: (xml: string) => string | null = (xml) => xml,
) {
  const book = new WorkbookBuilder();
  for (const [name, rows] of Object.entries(sheets)) fill(book, name, rows);
  for (const [name, refersTo] of Object.entries(names)) book.name(name, refersTo);
  const bytes = withParts(book.xlsx(), { "xl/worksheets/sheet1.xml": first });
  const { units } = await extractXlsx(new Uint8Array(bytes));
  const model = workbookModel("d", "v", units);
  if (!model) throw new Error("No model.");
  return leftOutOfTotals(new WorkbookEngine(model)).map(
    ({ sheet, row, column, figures, more }) =>
      `${sheet.name}!${refOf(column, row)}: ${figures.map((each) => `${each.heading} (${each.shown})`).join(", ")}${more > 0 ? ` +${more}` : ""}`,
  );
}

const STATIONS = {
  en: ["Airport", "Harbour", "Old Town", "Railway Station", "All stations", "Costs"],
  zh: ["机场", "港口", "老城", "火车站", "全部站点", "费用"],
} as const;

const list = (language: keyof typeof STATIONS, formula: string): Rows => {
  const [a, b, c, d, all, costs] = STATIONS[language];
  return [
    ["", costs],
    [a, 41000],
    [b, 38000],
    [c, 29500],
    [d, 52000],
    [all, formula],
  ];
};

describe("a figure right beside a total's range", () => {
  test.each(["en", "zh"] as const)("is named for each function (%s)", async (language) => {
    const left = `Costs!B6: ${STATIONS[language][3]} (52000)`;
    for (const formula of [
      "=SUM(B2:B4)",
      "=AVERAGE(B2:B4)",
      "=COUNT(B2:B4)",
      "=MIN(B2:B4)",
      "=MAX(B2:B4)",
      "=SUBTOTAL(9,B2:B4)",
      "=ROUND(SUM($B$2:$B$4),0)",
      "=SUM(B2:B4)/1000",
    ])
      expect(await named({ Costs: list(language, formula) }), formula).toEqual([left]);
    expect(await named({ Costs: list(language, "=SUM(B2:B5)") })).toEqual([]);
  });

  test.each<[string, Record<string, Rows>, string[]]>([
    [
      "an amount with decimals",
      {
        Costs: [
          ["", "Costs"],
          ["Airport", 41000.25],
          ["Harbour", 38000.5],
          ["Railway Station", 52000.75],
          ["All stations", "=SUM(B2:B3)"],
        ],
      },
      ["Costs!B5: Railway Station (52000.75)"],
    ],
    [
      "a total across, by its column's heading",
      {
        Trips: [
          ["", "Q1", "Q2", "Q3", "Q4", "Year"],
          ["Airport", 10, 11, 12, 13, "=SUM(B2:D2)"],
        ],
      },
      ["Trips!F2: Q4 (13)"],
    ],
    [
      "two rows added under the list",
      {
        Costs: [
          ["", "Costs"],
          ["Airport", 41000],
          ["Harbour", 38000],
          ["Old Town", 29500],
          ["Railway Station", 52000],
          ["Bus Station", 8000],
          ["All stations", "=SUM(B2:B4)"],
        ],
      },
      ["Costs!B7: Railway Station (52000), Bus Station (8000)"],
    ],
    [
      "an empty row above the total",
      { Costs: [...list("en", "=1").slice(0, 5), [], ["All stations", "=SUM(B2:B4)"]] },
      ["Costs!B7: Railway Station (52000)"],
    ],
    [
      "a total that heads its list, with the figure under it left out",
      {
        Costs: [
          ["", "Costs"],
          ["All stations", "=SUM(B4:B6)"],
          ["Railway Station", 52000],
          ["Airport", 41000],
          ["Harbour", 38000],
          ["Old Town", 29500],
        ],
      },
      ["Costs!B2: Railway Station (52000)"],
    ],
    [
      "a total that heads its list, with the last figure left out",
      {
        Costs: [
          ["", "Costs"],
          ["All stations", "=SUM(B3:B5)"],
          ["Airport", 41000],
          ["Harbour", 38000],
          ["Old Town", 29500],
          ["Railway Station", 52000],
        ],
      },
      ["Costs!B2: Railway Station (52000)"],
    ],
    [
      "a sum on another sheet",
      {
        Summary: [["All stations", "=SUM(Costs!B2:B4)"]],
        Costs: list("en", "=1").slice(0, 5),
      },
      ["Summary!B1: Costs · Railway Station (52000)"],
    ],
    [
      "a figure that is itself worked out",
      {
        Costs: [
          ["", "Costs"],
          ["Airport", 41000],
          ["Harbour", 38000],
          ["Old Town", 29500],
          ["Railway Station", "=26000*2"],
          ["All stations", "=SUM(B2:B4)"],
        ],
      },
      ["Costs!B6: Railway Station (1)"],
    ],
    [
      "an average that takes the row in, beside a total that doesn't",
      { Costs: [...list("en", "=SUM(B2:B4)"), ["Average", "=AVERAGE(B2:B5)"]] },
      ["Costs!B6: Railway Station (52000)"],
    ],
    [
      "one total row over three columns, once",
      {
        Costs: [
          ["", "2024", "2025", "2026"],
          ["Airport", 1, 2, 3],
          ["Harbour", 4, 5, 6],
          ["Old Town", 7, 8, 9],
          ["Railway Station", 10, 11, 12],
          ["All stations", "=SUM(B2:B4)", "=SUM(C2:C4)", "=SUM(D2:D4)"],
        ],
      },
      ["Costs!B6: Railway Station (10) +2"],
    ],
  ])("is named: %s", async (_, sheets, expected) => {
    expect(await named(sheets)).toEqual(expected);
  });

  test("is named for a range the workbook gives a name", async () => {
    expect(
      await named({ Costs: list("en", "=SUM(StationCosts)") }, { StationCosts: "Costs!$B$2:$B$4" }),
    ).toEqual(["Costs!B6: Railway Station (52000)"]);
  });
});

describe("a right total", () => {
  test.each<[string, Record<string, Rows>]>([
    ["right under its range", { Costs: list("en", "=SUM(B2:B5)") }],
    [
      "under a year, or a heading that is a number",
      {
        Costs: [
          ["", 2025],
          ["Airport", 1],
          ["Harbour", 2],
          ["Total", "=SUM(B2:B3)"],
        ],
        Months: [
          ["Month", 1],
          ["Airport", 11],
          ["Harbour", 12],
          ["Total", "=SUM(B2:B3)"],
        ],
      },
    ],
    [
      "with another figure above its range, as revenue over costs",
      {
        Plan: [
          ["", "2026 plan"],
          ["Revenue", 900],
          ["Rent", 100],
          ["Pay", 300],
          ["Costs", "=SUM(B3:B4)"],
        ],
      },
    ],
    [
      "with an empty row before the next figure",
      {
        Costs: [
          ["", "Costs"],
          ["Airport", 1],
          ["Harbour", 2],
          [],
          ["Loan", 40],
          ["Total", "=SUM(B2:B3)"],
        ],
      },
    ],
    [
      "over subtotals, each of its own part",
      {
        Costs: [
          ["", "Costs"],
          ["Airport", 1],
          ["Harbour", 2],
          ["Subtotal", "=SUM(B2:B3)"],
          ["Old Town", 3],
          ["Market", 4],
          ["Subtotal", "=SUM(B5:B6)"],
          ["All", "=B4+B7"],
        ],
      },
    ],
    [
      "of parts that follow each other without a gap",
      {
        Summary: [
          ["January", "=SUM(Data!B2:B4)"],
          ["February", "=SUM(Data!B5:B6)"],
        ],
        Data: [
          ["", "Costs"],
          ["1", 5],
          ["2", 6],
          ["3", 7],
          ["4", 8],
          ["5", 9],
        ],
      },
    ],
    [
      "running, or over a moving window",
      {
        Running: [
          ["Day", "Trips", "So far", "Average"],
          ["Mon", 5, "=SUM(B$2:B2)", null],
          ["Tue", 6, "=SUM(B$2:B3)", "=AVERAGE(B2:B3)"],
          ["Wed", 7, "=SUM(B$2:B4)", "=AVERAGE(B3:B4)"],
          ["Thu", 8, "=SUM(B$2:B5)", "=AVERAGE(B4:B5)"],
        ],
      },
    ],
    [
      "whose next figure is added or shown on its own",
      {
        Added: [
          ["", "Costs"],
          ["Airport", 1],
          ["Harbour", 2],
          ["Grant", 5],
          ["Stations", "=SUM(B2:B3)"],
          ["All", "=B5+B4"],
        ],
        Shown: [
          ["Stations", "=SUM(Added!B2:B3)"],
          ["Grant", "=Added!B4"],
        ],
      },
    ],
    [
      "beside a rate, a typed total, an average or an 'of which' row",
      {
        Rate: [
          ["", "Costs"],
          ["Airport", 1],
          ["Harbour", 2],
          ["Growth", "12%"],
          ["All", "=SUM(B2:B3)"],
        ],
        Typed: [
          ["", "Costs"],
          ["Airport", 1],
          ["Harbour", 2],
          ["Total", 4],
          ["Check", "=SUM(B2:B3)"],
        ],
        Average: [
          ["", "Costs"],
          ["Airport", 1],
          ["Harbour", 2],
          ["平均", 4],
          ["All", "=SUM(B2:B3)"],
        ],
        Part: [
          ["", "Costs"],
          ["Airport", 1],
          ["Harbour", 2],
          ["Of which rail", 2],
          ["All", "=SUM(B2:B3)"],
        ],
      },
    ],
    [
      "over a whole column",
      { Costs: [...list("en", "=1").slice(0, 5)], All: [["All", "=SUM(Costs!B:B)"]] },
    ],
    [
      "of a year to date, with as many months to come",
      {
        Trips: [
          ["", "Jan", "Feb", "Mar", "Apr", "So far"],
          ["Airport", 1, 2, 3, 4, "=SUM(B2:C2)"],
        ],
      },
    ],
  ])("isn't named: %s", async (_, sheets) => {
    expect(await named(sheets)).toEqual([]);
  });

  test("isn't named for a row hidden by hand, and is for one a filter leaves out", async () => {
    const costs = { Costs: list("en", "=SUM(B2:B4)") };
    expect(await named(costs, {}, rowsHidden([5]))).toEqual([]);
    const stations = ["Airport", "Harbour", "Old Town"];
    expect(await named(costs, {}, filtered("A1:B5", stations, [5]))).toEqual([
      "Costs!B6: Railway Station (52000)",
    ]);
  });
});

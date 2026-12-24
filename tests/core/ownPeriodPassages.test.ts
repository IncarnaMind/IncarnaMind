/**
 * What a check of a report that comes back every month hands the User's AI: each month's workbook
 * holds the same rows, so only the file's name or its folder tells one month's from another's.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { areMonthsOfOne, periodsAsked } from "../../src/core/agents/ownPeriodPassages";
import { buildAgentShim } from "../helpers/agents";
import { grouped, monthFile, wordOf } from "../helpers/annualReports";
import { type Given, givenFor } from "../helpers/givenPassages";
import {
  figuresOf,
  type MonthlyLanguage,
  monthlyReport,
  monthlyWord,
  monthlyWorkbook,
  monthName,
} from "../helpers/monthlyReports";
import { xlsxOf } from "../helpers/office";
import { paragraph, wordFile } from "../helpers/word";

const names = {
  en: { sales: (m: number) => `Sales ${monthName("en", m)}.xlsx`, report: "Report November.docx" },
  "zh-CN": {
    sales: (m: number) => `销售数据 ${monthName("zh-CN", m)}.xlsx`,
    report: "月报 11月.docx",
  },
};
const books = (language: MonthlyLanguage, months: readonly number[]) =>
  Object.fromEntries(
    months.map((month) => [names[language].sales(month), monthlyWorkbook(language, month)]),
  );
const figure = (value: unknown) => String(value);
const documentsOf = (passages: readonly Given[] | undefined) =>
  passages?.map(({ document }) => document) ?? [];

describe("whether workbooks are the months of one", () => {
  const areMonths = (...files: string[]) => {
    const parts = files.map((file) => file.split("/"));
    const foldersOf = (id: string) => parts[Number(id)]?.slice(0, -1).reverse() ?? [];
    return areMonthsOfOne(
      {
        documentsNamed: (ids: readonly string[]) =>
          ids.map((id: string) => ({ id, name: parts[Number(id)]?.at(-1) ?? "", kind: "xlsx" })),
        placed: { foldersOf, foldersOfAlike: () => [] },
      } as unknown as Parameters<typeof areMonthsOfOne>[0],
      files.map((_, at) => String(at)),
    );
  };

  // protects=sentences share a run only over one workbook's months; fails_when=two clients' or two cities' workbooks pass for months, so a sentence about one shows the other's sheet
  it.each([
    [true, ["Sales Jan 2026", "Sales February 2026", "Sales Mar 2026"]],
    [true, ["销售数据 2026年1月", "销售数据 2026年2月"]],
    [true, ["2026-01/Sales", "2026-02/Sales"]],
    [true, ["Sales December 2025", "Sales December 2026"]],
    [false, ["Larkspur summary", "Bramble summary"]],
    [false, ["Berlin January 2026", "Paris February 2026"]],
    [false, ["Berlin/2026-01/Sales", "Paris/2026-01/Sales"]],
    [false, ["Berlin/2026-01/Sales", "Paris/2026-02/Sales"]],
    [true, ["Berlin/2026/01/Sales", "Berlin/2026/02/Sales"]],
    [true, ["Berlin/Q1/Sales March 2026", "Berlin/Q2/Sales April 2026"]],
    [false, ["Sales Jan 2026", "Sales 2025"]],
  ])("%s: %s", (are, files) => {
    expect(areMonths(...files)).toBe(are);
  });
});

describe("the sources of the period a report is for", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a figure left from last month comes with this month's row, among as many Passages as before; fails_when=a folder of monthly workbooks gives the row of other months alone, or one more Passage goes out
  it.each(["en", "zh-CN"] as const)(
    "gives a left figure this month's row among many months' (%s)",
    async (language) => {
      const [october, november] = [figuresOf(language, 10), figuresOf(language, 11)];
      const old = Number(october.regions[0]?.[1]).toLocaleString("en-US");
      const now = Number(november.regions[0]?.[1]).toLocaleString("en-US");
      const line = (value: string) =>
        language === "en" ? `Revenue in the North was ${value} euros.` : `华北区收入为${value}元。`;
      const report = monthlyWord(language, monthlyReport(language, 11), { [line(now)]: line(old) });
      const given = await givenFor(
        {
          ...books(language, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
          [names[language].report]: report,
        },
        names[language].report,
      );
      const passages = given.get(line(old));
      expect(passages).toHaveLength(3);
      const own = passages?.find(
        ({ document }) => `${document}.xlsx` === names[language].sales(11),
      );
      expect(own?.text).toContain(figure(november.regions[0]?.[1]));
      // The month the figure is from stays beside it.
      expect(
        documentsOf(passages).some((name) => `${name}.xlsx` !== names[language].sales(11)),
      ).toBe(true);
    },
    120_000,
  );

  // protects=a comparison comes with both its months, and a contract or a year's report keeps its place; fails_when=the month a sentence names is left out, or a source of no month gives way to one that shares fewer of its words
  it("gives a comparison both months and leaves a contract where it was", async () => {
    const agreement = wordFile({
      body: ["Supply agreement", "The buyer pays each invoice within 45 days of its date."]
        .map((line) => paragraph(line))
        .join(""),
    });
    const lines = [
      "Monthly report, November 2026",
      "Revenue in the North was 454,293 euros, up from 429,583 in March.",
      "We pay each invoice within 60 days of its date.",
    ];
    const given = await givenFor(
      {
        ...books("en", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
        "Supply agreement.docx": agreement,
        "Report.docx": wordFile({ body: lines.map((line) => paragraph(line)).join("") }),
      },
      "Report.docx",
    );
    expect(documentsOf(given.get(lines[1] ?? ""))).toEqual(
      expect.arrayContaining(["Sales November", "Sales March"]),
    );
    expect(documentsOf(given.get(lines[2] ?? ""))).toContain("Supply agreement");
  }, 120_000);

  // protects=a workbook of the report is judged against its own month, cell by cell; fails_when=a cell's Passages leave its month out, or name one month twice instead
  it("gives a cell of a monthly workbook its own month's row", async () => {
    const report = xlsxOf([
      {
        name: "Summary",
        rows: [
          ["Cost", "Amount (EUR)"],
          ["Freight", 66379],
          ["Rent", 69315],
        ],
      },
    ]);
    const given = await givenFor(
      { ...books("en", [6, 7, 8, 9, 10, 11]), "Report November.xlsx": report },
      "Report November.xlsx",
    );
    expect(documentsOf(given.get("Freight: 66379"))).toContain("Sales November");
    expect(documentsOf(given.get("Rent: 69315"))).toContain("Sales November");
  }, 120_000);

  // protects=a January report's December is last December, in a sentence and in a table's column; fails_when=the row of the December before that comes along instead, which a figure left standing agrees with
  it.each(["en", "zh-CN"] as const)(
    "gives January's report last December's row (%s)",
    async (language) => {
      const en = language === "en";
      const months = [0, 1, 9, 10, 11, 12, 13];
      const regions = figuresOf(language, 1).regions.map(([name]) => String(name));
      const [north, , east] = regions;
      const of = (month: number, row: number) =>
        grouped(Number(figuresOf(language, month).regions[row]?.[1]));
      const line = en
        ? `Revenue in the ${north} was ${of(13, 0)} euros, up from ${of(12, 0)} in Dec.`
        : `${north}收入为${of(13, 0)}元，12月为${of(12, 0)}元。`;
      const given = await givenFor(
        {
          ...Object.fromEntries(
            months.map((month) => [monthFile(language, month), monthlyWorkbook(language, month)]),
          ),
          "Report.docx": wordOf([
            en ? "Monthly report, January 2027" : "2027年1月月报",
            line,
            [
              en ? ["Region", "January", "December"] : ["区域", "1月", "12月"],
              ...regions.map((name, row) => [name, of(13, row), of(12, row)]),
            ],
          ]),
        },
        "Report.docx",
      );
      const inTable = [...given.keys()].find((text) => text.startsWith(`${east} — `));
      for (const text of [line, inTable ?? ""]) {
        expect(
          documentsOf(given.get(text)).map((name) => `${name}.xlsx`),
          text,
        ).toEqual(expect.arrayContaining([monthFile(language, 13), monthFile(language, 12)]));
        expect(given.get(text), text).toHaveLength(3);
        expect(documentsOf(given.get(text))).not.toContain(
          monthFile(language, 0).replace(".xlsx", ""),
        );
      }
    },
    120_000,
  );

  // protects=a year's column is asked for its own year, whatever year the report is; fails_when=2025's cell of a 2026 report is judged against 2026's figures alone, or a month's row takes the report's year
  it("asks a cell under a year's heading for that year", () => {
    const own = [{ year: 2026 }];
    const cell = (column: string, row: string) =>
      periodsAsked({ n: 1, text: `${row}: 4,539,455`, column, row }, own, undefined);
    expect(cell("2025", "North")).toEqual([{ year: 2025 }]);
    expect(cell("2025年", "华北")).toEqual([{ year: 2025 }]);
    expect(cell("2025", "March")).toEqual([{ year: 2025, part: "m3" }]);
    expect(cell("March", "North")).toEqual([{ year: 2026, part: "m3" }]);
    expect(cell("2025 orders", "North")).toEqual(own);
    const row = { n: 1, text: "North — 2025: 4,539,455; 2026: 4,934,190" };
    const frame = { id: 1, headers: "Region | 2025 | 2026" };
    expect(periodsAsked(row, own, frame)).toEqual(
      expect.arrayContaining([{ year: 2025 }, { year: 2026 }]),
    );
  });

  // protects=a cell that compares with another year is given that year's figures too; fails_when="up 5% on the year before" under 2026 is judged on 2026's figures alone
  it("asks a cell for the period it compares with as well as its heading's", () => {
    const own = [{ year: 2026 }];
    const cell = (column: string, row: string, says: string) =>
      periodsAsked({ n: 1, text: `${row} — ${column}: ${says}`, column, row }, own, undefined);
    const years = [{ year: 2026 }, { year: 2025 }];
    expect(cell("2026", "North", "up 5% on the year before")).toEqual(years);
    expect(cell("2026年", "华北", "比上年增长5%")).toEqual(years);
    expect(cell("2025", "North", "up 5% on the year before")).toEqual([
      { year: 2025 },
      { year: 2024 },
    ]);
    expect(cell("2026", "March", "up 5% on the month before")).toEqual([
      { year: 2026, part: "m3" },
      { year: 2026, part: "m2" },
    ]);
    expect(cell("2026", "March", "4,539")).toEqual([{ year: 2026, part: "m3" }]);
  });

  // protects=two files of one name reach the AI told apart by their folder's name, never the path; fails_when=both are only "Sales", the path goes along, or a file whose name is its own carries its folder
  it("tells files of one name apart by their folder", async () => {
    const given = await givenFor(
      {
        "2026-10/Sales.xlsx": monthlyWorkbook("en", 10),
        "2026-11/Sales.xlsx": monthlyWorkbook("en", 11),
        "2026-11/Price list.xlsx": xlsxOf([
          {
            name: "Prices",
            rows: [
              ["Item", "Price (EUR)"],
              ["Freight per parcel", 7],
            ],
          },
        ]),
        "2026-11/Report.docx": wordFile({
          body: [
            "Freight cost 43,330 euros, down from 66,379 in October.",
            "Freight costs 7 euros per parcel.",
          ]
            .map((line) => paragraph(line))
            .join(""),
        }),
      },
      "2026-11/Report.docx",
    );
    const places = [...given.values()]
      .flat()
      .map(({ document, folder }) => `${document}|${folder ?? ""}`);
    expect([...new Set(places)].sort()).toEqual(["Price list|", "Sales|2026-10", "Sales|2026-11"]);
  }, 120_000);
});

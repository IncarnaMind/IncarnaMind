/**
 * What an office has in January: twelve months' workbooks with the same sheets and row names, last
 * year's annual report, the year's budget and a few decks, in English and Chinese. Invented data.
 */
import { figuresOf, type MonthlyLanguage, monthlyWorkbook, monthName } from "./monthlyReports";
import { xlsxOf } from "./office";
import { plainDeck } from "./pptx";
import { paragraph, table, wordFile } from "./word";

export type AnnualKind = "regions" | "products" | "costs" | "service";

export const grouped = (value: number) => value.toLocaleString("en-US");

const at = (language: MonthlyLanguage, month: number, kind: AnnualKind, row: number, column = 1) =>
  Number(figuresOf(language, month)[kind][row]?.[column]);

/** What the months `from` to `to` add to. */
export const sumOf = (
  language: MonthlyLanguage,
  kind: AnnualKind,
  row: number,
  column = 1,
  [from, to] = [1, 12],
): number => {
  let sum = 0;
  for (let month = from; month <= to; month += 1) sum += at(language, month, kind, row, column);
  return sum;
};

const BEFORE = { regions: [92, 105, 97, 90, 80], costs: [95, 98, 91, 108] };

/** Last year's figure of a region or a cost: none of the year's files but last year's report holds it. */
export const lastYearOf = (language: MonthlyLanguage, kind: "regions" | "costs", row: number) =>
  Math.round((sumOf(language, kind, row) * (BEFORE[kind][row] ?? 100)) / 100 / 1000) * 1000;

export const lastYearTotal = (language: MonthlyLanguage) =>
  [0, 1, 2, 3, 4].reduce((sum, row) => sum + lastYearOf(language, "regions", row), 0);
export const yearTotal = (language: MonthlyLanguage) =>
  [0, 1, 2, 3, 4].reduce((sum, row) => sum + sumOf(language, "regions", row), 0);

export const budgetOf = (language: MonthlyLanguage, row: number) =>
  Math.round((sumOf(language, "costs", row) * ([101, 100, 103, 94][row] ?? 100)) / 100 / 10_000) *
  10_000;

/** The workbook of a month of `year`, 0 being the December before it and 13 the January after. */
export const monthFile = (language: MonthlyLanguage, month: number, year = 2026) => {
  const own = year + Math.floor((month - 1) / 12);
  return language === "en"
    ? `Sales ${monthName("en", month)} ${own}.xlsx`
    : `销售数据 ${own}年${monthName("zh-CN", month)}.xlsx`;
};

type Lines = readonly (string | readonly (readonly string[])[])[];

/** A Word file of a title, then paragraphs and tables; "# " starts a heading. */
export const wordOf = (lines: Lines): Buffer =>
  wordFile({
    body: lines
      .map((line, index) => {
        if (typeof line !== "string") return table(line);
        if (line.startsWith("# ")) return paragraph(line.slice(2), { style: "Heading1" });
        return paragraph(line, index === 0 ? { style: "Title" } : {});
      })
      .join(""),
  });

const names = (language: MonthlyLanguage, kind: AnnualKind) =>
  figuresOf(language, 1)[kind].map(([name]) => name);

export function lastYearReport(language: MonthlyLanguage, year = "2025"): Buffer {
  const en = language === "en";
  const of = (kind: "regions" | "costs") =>
    names(language, kind).map((name, row) => [name, grouped(lastYearOf(language, kind, row))]);
  const total = lastYearTotal(language);
  return wordOf([
    en ? `Annual report ${year}` : `${year}年年度报告`,
    en ? "# Revenue by region" : "# 各区域收入",
    en
      ? `Revenue was ${grouped(total)} euros in ${year}.`
      : `${year}年公司总收入为${grouped(total)}元。`,
    [
      [en ? "Region" : "区域", en ? `Revenue ${year} (EUR)` : `${year}年收入（元）`],
      ...of("regions"),
    ],
    en ? "# Costs" : "# 费用",
    [[en ? "Cost" : "费用", en ? `Amount ${year} (EUR)` : `${year}年金额（元）`], ...of("costs")],
    en ? "# Stores" : "# 门店",
    en ? `The company opened two new stores in ${year}.` : `${year}年公司新开门店2家。`,
  ]);
}

export const budgetBook = (language: MonthlyLanguage): Buffer =>
  xlsxOf([
    {
      name: language === "en" ? "Budget" : "预算",
      rows: [
        language === "en" ? ["Cost", "Budget 2026 (EUR)"] : ["费用", "2026年预算（元）"],
        ...names(language, "costs").map((name, row) => [name, budgetOf(language, row)]),
      ],
    },
  ]);

export const kickOffDeck = (language: MonthlyLanguage): Buffer =>
  plainDeck(
    language === "en"
      ? [
          { title: "Kick-off 2026" },
          { title: "Goals for the year", lines: ["Open three new stores.", "Grow online sales."] },
        ]
      : [
          { title: "2026年启动会" },
          { title: "全年目标", lines: ["新开门店3家。", "提高线上销售。"] },
        ],
  );

export const yearEndDeck = (language: MonthlyLanguage): Buffer =>
  plainDeck(
    language === "en"
      ? [
          { title: "Board meeting, December 2026" },
          { title: "Stores", lines: ["Four new stores opened in 2026.", "31 stores in all."] },
        ]
      : [
          { title: "2026年12月董事会" },
          { title: "门店", lines: ["2026年新开门店4家。", "目前共有门店31家。"] },
        ],
  );

export const yearNames = {
  en: {
    last: "Annual report 2025.docx",
    now: "Annual report 2026.docx",
    budget: "Budget 2026.xlsx",
    kickOff: "Kick-off 2026.pptx",
    board: "Board meeting December 2026.pptx",
  },
  "zh-CN": {
    last: "2025年年度报告.docx",
    now: "2026年年度报告.docx",
    budget: "2026年预算.xlsx",
    kickOff: "2026年启动会.pptx",
    board: "2026年12月董事会.pptx",
  },
} as const;

/** The year's files: sixteen in all, twelve of them alike. */
export const yearFiles = (language: MonthlyLanguage): Record<string, Buffer> => {
  const n = yearNames[language];
  return {
    ...Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [
        monthFile(language, index + 1),
        monthlyWorkbook(language, index + 1),
      ]),
    ),
    [n.last]: lastYearReport(language),
    [n.budget]: budgetBook(language),
    [n.kickOff]: kickOffDeck(language),
    [n.board]: yearEndDeck(language),
  };
};

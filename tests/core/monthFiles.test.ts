/**
 * What a check of a year's report hands the User's AI: no file states the year's figure, and the
 * twelve workbooks it is the sum of are named alike.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { yearOfText } from "../../src/core/agents/textYear";
import { buildAgentShim } from "../helpers/agents";
import { grouped, monthFile, sumOf, wordOf, yearFiles, yearNames } from "../helpers/annualReports";
import { type GivenPage, givenFor } from "../helpers/givenPassages";
import { type MonthlyLanguage, monthlyWorkbook, monthName } from "../helpers/monthlyReports";

const LISTED = /^(\d{4}-\d\d): "(.+)" \(documentId [\w-]+\)$/gmu;
const listedOn = (page: GivenPage | undefined) =>
  [...(page?.how ?? "").matchAll(LISTED)].map(([, month, name]) => `${month} ${name}`);
const fileName = (language: MonthlyLanguage, month: number, year = 2026) =>
  monthFile(language, month, year).replace(".xlsx", "");

describe("the months of a longer period", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a year's total is worked out from its twelve files, not judged by the budget and last year's report alone; fails_when=no month's sheet comes with it, a month's file isn't named, or January's folder makes it January's report
  it.each(["en", "zh-CN"] as const)(
    "names the twelve files of a year's total (%s)",
    async (language) => {
      const en = language === "en";
      const total = grouped(sumOf(language, "regions", 0));
      const line = en
        ? `Revenue in the North was ${total} euros in 2026.`
        : `2026年华北区全年收入为${total}元。`;
      const pages: GivenPage[] = [];
      const files = {
        ...yearFiles(language),
        [yearNames[language].now]: wordOf([en ? "Annual report 2026" : "2026年年度报告", line]),
      };
      // The report is written in January, in January's folder.
      const written = en ? "January" : "1月";
      const given = await givenFor(
        Object.fromEntries(
          Object.entries(files).map(([name, content]) => [`${written}/${name}`, content]),
        ),
        `${written}/${yearNames[language].now}`,
        (page) => pages.push(page),
      );
      // The twelve are as near as each other, so the first by name comes with the sentence.
      const first = fileName(language, en ? 4 : 1);
      const month = given.get(line)?.find(({ document }) => document === first);
      expect(given.get(line)).toHaveLength(3);
      expect(month?.text).toContain(en ? "North" : "华北");
      expect(listedOn(pages.find(({ sentences }) => sentences.includes(line)))).toEqual(
        Array.from(
          { length: 12 },
          (_, at) => `2026-${String(at + 1).padStart(2, "0")} ${fileName(language, at + 1)}`,
        ),
      );
    },
    120_000,
  );

  // protects=a page about one month, or about a fact no month's sheet holds, says what it said before; fails_when=the year's files are named on it
  it("names none beside a month's figure or a count no sheet holds", async () => {
    const pages: GivenPage[] = [];
    await givenFor(
      {
        ...yearFiles("en"),
        "Report.docx": wordOf([
          "Annual report 2026",
          "Revenue in the North was 454,293 euros in November.",
          "The company opened 4 new stores in 2026.",
        ]),
      },
      "Report.docx",
      (page) => pages.push(page),
    );
    expect(pages.flatMap(listedOn)).toEqual([]);
    expect(pages.some(({ how }) => how.includes("each hold one month"))).toBe(false);
  }, 120_000);

  // protects=workbooks named by the month alone, or kept in a folder a month, are found for the year's report too; fails_when=only a name that gives the year counts, or files of one name can't be told apart
  it("finds months whose files leave the year out or share one name", async () => {
    const listed = async (nameOf: (month: number) => string) => {
      const pages: GivenPage[] = [];
      await givenFor(
        {
          ...Object.fromEntries([1, 2, 3].map((m) => [nameOf(m), monthlyWorkbook("en", m)])),
          "Annual report 2026.docx": wordOf([
            "Annual report 2026",
            "Revenue in the North was 1,130,004 euros.",
          ]),
        },
        "Annual report 2026.docx",
        (page) => pages.push(page),
      );
      return pages.map(({ how }) => how).find((how) => how.includes("each hold one month")) ?? "";
    };
    expect(await listed((month) => `Sales ${monthName("en", month)}.xlsx`)).toContain(
      '2026-03: "Sales March" (',
    );
    expect(await listed((month) => `2026-0${month}/Sales.xlsx`)).toContain(
      '2026-03: "Sales" in "2026-03" (',
    );
  }, 120_000);

  // protects=a half of a financial year is added up from its own months; fails_when=the calendar year's files are named for it, or the page doesn't say when the year begins
  it("counts a financial year from the month the text says", async () => {
    const months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
    const pages: GivenPage[] = [];
    await givenFor(
      {
        ...Object.fromEntries(
          months.map((month) => [monthFile("en", month, 2025), monthlyWorkbook("en", month)]),
        ),
        "Report.docx": wordOf([
          "Annual report FY26",
          "Our financial year FY26 runs from April 2025 to March 2026.",
          "In H2 the North brought in 2,400,825 euros.",
        ]),
      },
      "Report.docx",
      (page) => pages.push(page),
    );
    const page = pages.find(({ how }) => how.includes("each hold one month"));
    expect(listedOn(page)).toEqual(
      [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map(
        (month) =>
          `${month > 12 ? 2026 : 2025}-${String(((month - 1) % 12) + 1).padStart(2, "0")} ${fileName("en", month, 2025)}`,
      ),
    );
    expect(page?.how).toContain("begins in month 4");
  }, 120_000);
});

describe("the year a text counts by", () => {
  // protects=a financial year's halves are taken from the months it says; fails_when=its first month or the year it is named for is misread, or one that isn't explained is taken for the calendar year
  it.each([
    ["Annual report 2026", { starts: 1, before: 0 }],
    ["Our financial year FY26 runs from April 2025 to March 2026.", { starts: 4, before: 1 }],
    ["Our financial year 2025 runs from 1 April 2025 to 31 March 2026.", { starts: 4, before: 0 }],
    ["The fiscal year runs from July through June.", { starts: 7, before: 1 }],
    ["2026财年为2025年4月至2026年3月。", { starts: 4, before: 1 }],
    ["财年为每年10月1日至次年9月30日。", { starts: 10, before: 1 }],
    ["Annual report FY26", null],
    ["2026财年年度报告", null],
  ])("reads %s", (begins, year) => {
    expect(yearOfText(begins)).toEqual(year);
  });
});

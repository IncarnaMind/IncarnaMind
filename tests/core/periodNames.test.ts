import { describe, expect, it } from "vitest";
import {
  answers,
  periodOfFile,
  periodsNamed,
  periodsOfText,
} from "../../src/core/agents/periodNames";

describe("the period a file is for", () => {
  // protects=a month's workbook is known by its name or its folder, however either writes the month; fails_when=a usual way to name a monthly file isn't read, or a year standing in a folder is lost
  it.each([
    ["Sales Nov 2026", [], { year: 2026, part: "m11" }],
    ["Sales_November", [], { part: "m11" }],
    ["Sales-Oct", ["2026"], { year: 2026, part: "m10" }],
    ["sales_202611", [], { year: 2026, part: "m11" }],
    ["2026-11-30 Sales", [], { year: 2026, part: "m11", day: 30 }],
    ["2026 Sales Nov", [], { year: 2026, part: "m11" }],
    ["Sales Q4 2026", [], { year: 2026, part: "q4" }],
    ["销售数据 11月", [], { part: "m11" }],
    ["销售数据 11月", ["2026年"], { year: 2026, part: "m11" }],
    ["2026年十一月销售", [], { year: 2026, part: "m11" }],
    ["第四季度销售", ["2026"], { year: 2026, part: "q4" }],
    ["Sales", ["2026-11"], { year: 2026, part: "m11" }],
    ["Sales", ["11", "2026"], { year: 2026, part: "m11" }],
    ["Sales", ["11月", "2026年"], { year: 2026, part: "m11" }],
    ["Sales", ["sources", "2026-11"], { year: 2026, part: "m11" }],
    ["Sales", ["final", "exports", "2026-11"], { year: 2026, part: "m11" }],
    ["销售数据", ["定稿", "导出", "11月", "财务", "2026年"], { year: 2026, part: "m11" }],
    ["Budget 2026", ["Plans"], { year: 2026 }],
    ["Sales", ["en", "2026-11", "January"], { year: 2026, part: "m11" }],
  ])("reads %s in %j", (name, folders, period) => {
    expect(periodOfFile(name, folders)).toEqual(period);
  });

  // protects=an annual report written in January is the year's, whatever folder it is in; fails_when=the folder's month takes the place of the name's year, or a month someone worked in, far up, is read as a file's
  it.each([
    ["Annual report 2026", ["year", "en", "january"], { year: 2026 }],
    ["Annual report 2026", ["01", "2026"], { year: 2026 }],
    ["2026年年度报告", ["1月"], { year: 2026 }],
    ["Full year 2026", ["2026-01"], { year: 2026 }],
    ["Revenue overview 2026", ["January"], { year: 2026 }],
    ["销售全年", ["1月"], null],
    ["Sales", ["final", "exports", "January"], null],
    ["Sales", ["final", "exports", "January", "2026"], { year: 2026, part: "m1" }],
  ])("reads %s in %j as no month's", (name, folders, period) => {
    expect(periodOfFile(name, folders)).toEqual(period);
  });

  // protects=one file name kept for every month, with only the year in it, is still each month's own; fails_when=the folder no longer tells "Sales 2026" in November from October's, or tells a budget copied each month from itself
  it("reads the month's folder of a name with only a year where another month has that name", () => {
    const november = { year: 2026, part: "m11" };
    expect(periodOfFile("Sales 2026", ["November"], () => [["October"]])).toEqual(november);
    expect(periodOfFile("Sales 2026", ["2026-11"], () => [["2026-10"]])).toEqual(november);
    expect(periodOfFile("Sales 2026", ["2026-11"], () => [["Archive"]])).toEqual({ year: 2026 });
    expect(periodOfFile("Budget 2026", ["2026-11"], () => [["2026-10"]])).toEqual({ year: 2026 });
  });

  // protects=a file that names no period is never taken for one; fails_when=a word that holds a month's letters, or a span of months, is read as a month
  it.each([
    ["Supply agreement", []],
    ["Marketing plan", ["Decoration"]],
    ["Summary", ["Octagon"]],
    ["Sales Jan-Nov 2026", []],
    ["销售 1-11月", []],
    ["Invoice 11", ["Clients"]],
  ])("reads no month in %s", (name, folders) => {
    expect(periodOfFile(name, folders)?.part).toBeUndefined();
  });
});

describe("the periods a text and its sentences are for", () => {
  const own = { year: 2026, part: "m11" };

  // protects=a report still named or titled as last month's is asked about both months; fails_when=its name alone decides, or its title doesn't give the name its year
  it("reads the name and the first line that states a period", () => {
    const read = (name: string, begins: string) => periodsOfText(name, [], begins);
    expect(read("Report November", "Monthly sales report, November 2026\nMore")).toEqual([own]);
    expect(read("Report November", "Sales report 2026\nMore")).toEqual([own]);
    expect(read("2026-11 月报", "2026年10月销售月报")).toEqual([own, { year: 2026, part: "m10" }]);
    expect(read("Report", "To the team\nReport for Q4 2026")).toEqual([{ year: 2026, part: "q4" }]);
    expect(read("2026-11 Report", "Monthly report\nThe West was up on October.")).toEqual([own]);
    expect(read("Report", "Annual report 2026\nMore")).toEqual([{ year: 2026 }]);
    expect(read("Report", "Supply agreement\nSigned on 3 March 2026")).toEqual([]);
  });

  // protects=what a text says it is for goes before the folder it lies in; fails_when=an annual report in January's folder is January's, or a copy whose title still says October is no longer asked about November
  it("takes the text's own period before its folder's", () => {
    const annual = [{ year: 2026 }];
    expect(periodsOfText("Report", ["January"], "Annual report 2026")).toEqual(annual);
    expect(periodsOfText("报告", ["2027-01"], "2026年年度报告")).toEqual(annual);
    expect(periodsOfText("Annual report 2026", ["January"], "Annual report 2026")).toEqual(annual);
    expect(periodsOfText("Report", ["2026-11"], "Sales report, October 2026")).toEqual([
      { year: 2026, part: "m10" },
      own,
    ]);
  });

  // protects=a comparison is given the month it names, in the year that month was in; fails_when=the month is missed, a month after the report's own is put in its year, or an ordinary word is taken for a month
  it.each([
    ["Revenue was 454,293, up from 429,583 in October.", [{ year: 2026, part: "m10" }]],
    ["Revenue was up on December.", [{ year: 2025, part: "m12" }]],
    ["收入高于10月的429,583元。", [{ year: 2026, part: "m10" }]],
    ["Sales fell by 4% on last month.", [{ year: 2026, part: "m10" }]],
    ["收入环比上升4%。", [{ year: 2026, part: "m10" }]],
    ["收入同比上升4%。", [{ year: 2025, part: "m11" }]],
    ["In Oct. the West brought in 326,799 euros.", [{ year: 2026, part: "m10" }]],
    ["The West lost ground in Dec.", [{ year: 2025, part: "m12" }]],
    ["Orders rose in May.", [{ year: 2026, part: "m5" }]],
    ["May we remind you that March on is planned.", []],
    ["Since January the North has brought in 4,224,079 euros.", []],
    ["1月以来累计收入4,224,079元。", []],
  ])("reads %s", (line, periods) => {
    expect(periodsNamed(line, own)).toEqual(periods);
  });

  // protects=a report written in January or February means last year's months and quarters, unless the sentence gives the year; fails_when=December, Q4 or 11月 is put in the year that has just begun
  it.each([
    ["The North was up on December.", [{ year: 2026, part: "m12" }]],
    ["In Q4 the North brought in 1,209,066 euros.", [{ year: 2026, part: "q4" }]],
    ["H2 closed at 5,400,000 euros.", [{ year: 2026, part: "h2" }]],
    ["Q1 has started well.", [{ year: 2027, part: "q1" }]],
    ["11月收入为454,293元。", [{ year: 2026, part: "m11" }]],
    ["第四季度收入为1,209,066元。", [{ year: 2026, part: "q4" }]],
    ["下半年收入为5,400,000元。", [{ year: 2026, part: "h2" }]],
    ["In 2025 the North did best in December.", [{ year: 2025, part: "m12" }]],
    ["2025年的冠军月是12月。", [{ year: 2025, part: "m12" }]],
    ["Since Q3 the North has grown.", []],
    ["第四季度以来收入上升。", []],
  ])("reads %s in January", (line, periods) => {
    expect(periodsNamed(line, { year: 2027, part: "m1" })).toEqual(periods);
  });

  // protects=a month's growth in a year's report comes with the month it grew from; fails_when=only a text for one month can say "the month before", or one of several months is guessed at
  it.each([
    ["In December the South was up 5% on the month before.", ["m12", "m11"]],
    ["1月华南区收入环比增长5%。", ["m1", "m12"]],
    ["In October and in December the North beat the previous month.", ["m10", "m12"]],
    ["Revenue rose by 5% month on month.", []],
  ])("reads %s in a year's report", (line, parts) => {
    expect(periodsNamed(line, { year: 2026 }).map(({ part }) => part)).toEqual(parts);
  });

  // protects=a quarter's or a year's source still answers for its month, after the month's own; fails_when=another year's or quarter's does, or a wider source counts as much as the month's
  it("tells the month's source from one that holds the month and from another's", () => {
    expect(answers({ part: "m11" }, own)).toBe(2);
    expect(answers({ year: 2026, part: "q4" }, own)).toBe(1);
    expect(answers({ year: 2026, part: "h2" }, own)).toBe(1);
    expect(answers({ year: 2026 }, own)).toBe(1);
    expect(answers({ year: 2026, part: "q3" }, own)).toBe(0);
    expect(answers({ year: 2025, part: "m11" }, own)).toBe(0);
    expect(answers({ year: 2026, part: "m10" }, own)).toBe(0);
  });
});

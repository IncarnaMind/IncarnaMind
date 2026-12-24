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
    ["Sales 2026", ["2026-11"], { year: 2026, part: "m11" }],
    ["Budget 2026", ["Plans"], { year: 2026 }],
  ])("reads %s in %j", (name, folders, period) => {
    expect(periodOfFile(name, folders)).toEqual(period);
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
    expect(periodsOfText({ part: "m11" }, "Monthly sales report, November 2026\nMore")).toEqual([
      own,
    ]);
    expect(periodsOfText(own, "2026年10月销售月报")).toEqual([own, { year: 2026, part: "m10" }]);
    expect(periodsOfText(null, "To the team\nReport for Q4 2026")).toEqual([
      { year: 2026, part: "q4" },
    ]);
    expect(periodsOfText(own, "Monthly report\nThe West was up on October.")).toEqual([own]);
    expect(periodsOfText(null, "Supply agreement\nSigned on 3 March 2026")).toEqual([]);
  });

  // protects=a comparison is given the month it names, in the year that month was in; fails_when=the month is missed, a month after the report's own is put in its year, or an ordinary word is taken for a month
  it.each([
    ["Revenue was 454,293, up from 429,583 in October.", [{ year: 2026, part: "m10" }]],
    ["Revenue was up on December.", [{ year: 2025, part: "m12" }]],
    ["收入高于10月的429,583元。", [{ year: 2026, part: "m10" }]],
    ["Sales fell by 4% on last month.", [{ year: 2026, part: "m10" }]],
    ["收入环比上升4%。", [{ year: 2026, part: "m10" }]],
    ["收入同比上升4%。", [{ year: 2025, part: "m11" }]],
    ["Orders rose in May.", [{ year: 2026, part: "m5" }]],
    ["May we remind you that March on is planned.", []],
    ["Since January the North has brought in 4,224,079 euros.", []],
    ["1月以来累计收入4,224,079元。", []],
  ])("reads %s", (line, periods) => {
    expect(periodsNamed(line, own)).toEqual(periods);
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

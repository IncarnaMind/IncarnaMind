import { expect, test } from "vitest";
import { namesPeriod, periodOfCell, periodsIn } from "../../src/core/agents/statedPeriods";

const MARCH = { year: 2026, part: "m3" };
const FIRST_QUARTER = { year: 2026, part: "q1" };

// protects=a month, quarter or year is read as the same period whichever way a sentence or a sheet writes it, in English and Chinese; fails_when=one of the ways people write a period stops being read, or is read as another period
test.each([
  ["Fernway employed 146 people in March 2026.", [MARCH]],
  ["At 31 March 2026 it employed 146 people.", [{ ...MARCH, day: 31 }]],
  ["On March 31, 2026 it employed 146 people.", [{ ...MARCH, day: 31 }]],
  ["2026年3月，芬威有146名员工。", [MARCH]],
  ["截至2026年3月31日，芬威有146名员工。", [{ ...MARCH, day: 31 }]],
  ["Revenue was £2.1m in the first quarter of 2026.", [FIRST_QUARTER]],
  ["Q1 2026 revenue was £2.1m.", [FIRST_QUARTER]],
  ["2026年第一季度营收210万元。", [FIRST_QUARTER]],
  ["2026年上半年营收210万元。", [{ year: 2026, part: "h1" }]],
  ["Revenue was £8m in 2025, up from £7m in FY24.", [{ year: 2024 }, { year: 2025 }]],
  ["2025年营收800万元。", [{ year: 2025 }]],
  ["It rose from January to March 2026.", []],
  ["2026年1-3月营收210万元。", []],
  ["It sold 2,026 lamps at £2026 each, 2026% more.", []],
  ["Order 12-2026-7 arrived.", []],
  ["It may fall by 26 units.", []],
])("%s", (text, periods) => {
  expect(periodsIn(text).periods).toEqual(periods);
});

test.each([
  ...["Mar 2026", "March 2026", "Mar-26", "Mar '26", "03/2026", "3/2026", "2026-03"],
  ...["2026/03", "2026.03", "2026 Mar", "2026年3月", "2026年三月", "2026年3月份"],
  ...["2026-03-01", "2026-03-31", "Employees, Mar 2026"],
])("a sheet's cell %s names March 2026", (cell) => {
  const read = periodOfCell(cell);
  expect(read && namesPeriod(read, MARCH, undefined)).toBe(true);
});

test.each([
  "Q1 2026",
  "Q1-26",
  "1Q26",
  "2026Q1",
  "26Q1",
  "FY26 Q1",
  "2026年一季度",
  "2026年第1季度",
])("a sheet's cell %s names the first quarter of 2026", (cell) => {
  const read = periodOfCell(cell);
  expect(read && namesPeriod(read, FIRST_QUARTER, undefined)).toBe(true);
});

test.each([
  "Apr 2026",
  "Mar 2025",
  "2026",
  "Q1 2026",
  "2026-03-14",
  "Jan–Mar 2026",
  "151",
  "Market",
])("a sheet's cell %s doesn't name March 2026", (cell) => {
  const read = periodOfCell(cell);
  expect(read !== null && namesPeriod(read, MARCH, undefined)).toBe(false);
});

test("a month without its year takes the one given beside it, and is no period without one", () => {
  for (const cell of ["Mar", "March", "3月", "三月"]) {
    const read = periodOfCell(cell);
    expect(read && namesPeriod(read, MARCH, 2026), cell).toBe(true);
    expect(read && namesPeriod(read, MARCH, 2025), cell).toBe(false);
    expect(read && namesPeriod(read, MARCH, undefined), cell).toBe(false);
  }
});

const YEAR_2026 = { year: 2026 };
const MAYBE_2026 = { year: 2026, unsure: true };

// protects=a count from 1900 to 2099 isn't taken for a year, and one that can't be told is kept as either (#5038); fails_when=a unit or counted noun after the number is passed over, or a plain year stops being one
test.each([
  ["芬威有2026名员工。", []],
  ["芬威售出2026台，重2026吨。", []],
  ["营收为2026万元。", []],
  ["The bridge is 2026 metres long.", []],
  ["It carried 2026 tonnes in 2025.", [{ year: 2025 }]],
  ["Fernway employed 2026 people in March 2026.", [MARCH, MAYBE_2026]],
  ["Headcount came to 2026.", [MAYBE_2026]],
  ["In 2026 orders rose by 14%.", [MAYBE_2026]],
  ["Orders rose by 14% in 2026.", [YEAR_2026]],
  ["In 2026, orders rose by 14%.", [YEAR_2026]],
  ["Since 2026 the fee has been £40.", [YEAR_2026]],
  ["2026年订单增长14%。", [YEAR_2026]],
])("%s keeps its counts apart from its years", (text, periods) => {
  expect(periodsIn(text).periods).toEqual(periods);
});

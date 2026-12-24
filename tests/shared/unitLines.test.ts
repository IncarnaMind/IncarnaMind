import { expect, test } from "vitest";
import { isClaim } from "../../src/shared/sentences";
import { isUnitLine } from "../../src/shared/unitLines";

test.each([
  "单位：万元",
  "（单位：亿吨）",
  "单位: 万吨。",
  "金额单位：人民币元",
  "金额单位：人民币万元",
  "单位：万元 币种：人民币",
  "单位：万元、%",
  "单位：元/吨",
  "单位：%",
  "(million tonnes)",
  "in thousands",
  "(in thousands, except per share data)",
  "(In millions of U.S. dollars, unless otherwise stated)",
  "CNY '000",
  "(£m)",
  "Units: CNY '000",
  "Amounts in thousands of euros",
])("%s only gives a unit", (line) => expect(isUnitLine(line)).toBe(true));

test.each([
  "All amounts are in thousands of euros and exclude VAT.",
  "All amounts are in thousands of euros.",
  "(in thousands, except Q3, which is in millions)",
  "下列金额以千日元计，不含增值税",
  "本期煤炭 1.185 亿吨",
  "单位：临江港务集团",
  "编制单位：临江港务集团",
  "表1 主要货类吞吐量（单位：亿吨）",
  "Revenue (£m)",
  "£3 million",
  "2.1亿吨",
  "Units sold in thousands",
  "in 2026",
  "",
])("%s is asked", (line) => expect(isUnitLine(line)).toBe(false));

test("a unit alone in a table's cell may label its row", () => {
  expect(isUnitLine("USD million", true)).toBe(false);
  expect(isUnitLine("万元", true)).toBe(false);
  expect(isUnitLine("单位：万元", true)).toBe(true);
  expect(isUnitLine("(£m)", true)).toBe(true);
  // Kept as a cell's words, it is still no sentence a Note counts.
  expect(["USD million", "万元", "million tonnes"].filter((words) => isClaim(words))).toEqual([]);
});

import { expect, test } from "vitest";
import { amountInWords } from "../../src/shared/amountInWords";

// protects=a total in words is read to the penny in both languages; fails_when=a right total is said to differ from its words, or a wrong one isn't seen
test.each([
  ["金额大写：人民币壹拾贰万玖仟伍佰贰拾捌元伍角壹分。", 129_528.51],
  ["合计（大写）：壹佰贰拾圆整（¥120.00）", 120],
  ["人民币（大写）壹万零伍佰元整", 10_500],
  ["Total in words: Thirteen thousand, six hundred and eleven pounds and sixty pence.", 13_611.6],
  ["Amount in words: one thousand two hundred and twenty-four pounds only", 1224],
  ["Two hundred US dollars and five cents only", 200.05],
  ["Say in words: EUR nine hundred euros", 900],
])("%s", (text, amount) => {
  expect(amountInWords(text)).toBe(amount);
});

// protects=words that can't be read for sure say nothing; fails_when=a total is called wrong because its words were misread
test.each([
  "金额大写：玖佰元零伍分",
  "一共一万元整",
  "The two pounds of flour cost more this year.",
  "Total in words: about two thousand pounds",
  "Total in words: two thousand, three thousand pounds",
  "Total in words: two and a half thousand pounds",
  "Total in words: 13,611.60",
  "Total in words: one hundred and first pounds",
  "Total in words: nine hundred pounds, of which ten pounds are for delivery",
  "Total in words: nine hundred pounds and sixty",
])("%s says nothing", (text) => {
  expect(amountInWords(text)).toBeNull();
});

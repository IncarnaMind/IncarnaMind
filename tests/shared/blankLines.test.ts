import { expect, test } from "vitest";
import { isLeftBlank } from "../../src/shared/blankLines";

test.each([
  "签订日期：    年  月  日",
  "签订日期： 年 月 日",
  "日期：____年__月__日",
  "甲方（盖章）：",
  "乙方(签章)",
  "法定代表人或授权代表（签字）：",
  "法定代表人（签字）：________ 日期： 年 月 日",
  "（盖章）",
  "联系电话：＿＿＿＿＿＿",
  "（以下无正文）",
  "Signature: ____________",
  "By: ______ Name: ______ Title: ______",
  "Date:",
  "Signed by: ",
  "(Seal)",
  "Purchase order number: ________",
  "This page intentionally left blank.",
])("%s says nothing", (line) => expect(isLeftBlank(line)).toBe(true));

test.each([
  "签订日期：2026年8月17日",
  "签订日期：2026年  月  日",
  "甲方（盖章）：临江港务集团有限公司",
  "双方已签字（盖章）",
  "本合同经双方代表签字并盖章后生效",
  "本合同自    年  月  日起生效",
  "合同已终止：",
  "交付日期顺延至：",
  "验收",
  "Date: 17 August 2026",
  "Name: Ada Reyes",
  "Terminated:",
  "Signed",
  "Title",
  "This agreement was signed on ____.",
  "The deposit of £4,000 is due on: ____",
  "Penalty: none",
  "",
])("%s is asked", (line) => expect(isLeftBlank(line)).toBe(false));

test("a long line is told in time", () => {
  const long = `${"甲方、乙方（".repeat(30)}：____`;
  const from = performance.now();
  for (let at = 0; at < 200; at++) isLeftBlank(long.slice(0, 200));
  expect(performance.now() - from).toBeLessThan(500);
});

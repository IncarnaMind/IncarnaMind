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
  "甲方签字：____",
  "姓名：____",
  "甲方代表签名：____",
  "项目负责人签字：____",
  "签字人姓名：____",
  "乙方姓名：____",
  "授权代表盖章：____",
  "甲方签署日期：____",
  "Name of authorised signatory: ____",
  "Tenant signature: ____",
  "Landlord's signature: ____",
  "Project manager's signature: ____",
  "Full name: ____",
  "Company seal: ____",
  "Supplier name: ____",
  "Authorised representative date: ____",
  "Witness seal: ____",
  "By: ______ Name: ______ Title: ______",
  "Date:",
  "Signed by: ",
  "(Seal)",
  "Purchase order number: ________",
  "Name: ____ ____ ____",
  "Name: _ _ _ _",
  "甲方（盖章） 乙方（盖章）",
  "甲方（盖章）：________ 乙方（盖章）：________",
  "Tenant: ______________________________",
  "______________________________",
  "This page intentionally left blank.",
])("%s says nothing", (line) => expect(isLeftBlank(line)).toBe(true));

test.each([
  "签订日期：2026年8月17日",
  "签订日期：2026年  月  日",
  "甲方（盖章）：临江港务集团有限公司",
  "双方已签字（盖章）",
  "双方已签字：____",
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
  "This agreement was signed: ____",
  "The deposit of £4,000 is due on: ____",
  "Penalty: none",
  "The rent has been paid: ____",
  "The total due is ____",
  "No injuries were reported: ____",
  "本次检查未发现安全隐患：____",
  "租金已付清：____",
  "Tenant: ______________________________ Ltd",
  "____ 5",
  "Name: _",
  ": ____",
  ",",
  "",
])("%s is asked", (line) => expect(isLeftBlank(line)).toBe(false));

const upTo200 = (start: string, piece: string, end: string) =>
  start + piece.repeat(Math.floor((200 - start.length - end.length) / piece.length)) + end;

test.each([
  ["one run of underscores", upTo200("Name: ", "_", " 5")],
  ["one run with nothing before it", upTo200("", "_", "x")],
  ["runs with single spaces between them", upTo200("Name: ", "____ ", "5")],
  ["runs with a full stop after them", upTo200("", "__________ ", "。")],
  ["full-width runs", upTo200("姓名：", "＿＿　", "5")],
  ["runs and spaces of every kind", upTo200("姓名：", "_ ＿　", "5")],
  ["runs in empty dates", upTo200("日期：", "__ 年 __ 月 __ 日 ", "5")],
  ["empty dates cut short", upTo200("日期：", "  年  月 ", "5")],
  ["labels between the runs", upTo200("", "Name: ____ ", "5")],
  ["labels and seals between the runs", upTo200("", "甲方（盖章）：__ 日期： 年 月 日 ", "5")],
  ["seals with spaces between them", upTo200("", "（盖章） ", "5")],
  ["labels never closed", upTo200("", "甲方、乙方（", "：____")],
  ["spaces", upTo200("Name:", " ", "5")],
])("a line of 200 characters that fails at its end is told at once: %s", (_name, line) => {
  expect(line.length).toBeGreaterThan(170);
  expect(isLeftBlank(line)).toBe(false);
  const times = Array.from({ length: 20 }, () => {
    const from = performance.now();
    isLeftBlank(line);
    return performance.now() - from;
  });
  expect(Math.min(...times)).toBeLessThan(5);
});

import { expect, test } from "vitest";
import {
  answerKeysIn,
  askedBefore,
  asks,
  type FormLine,
  isShortAnswer,
  standingAnswers,
} from "../../src/shared/formAnswers";

test.each([
  ["Do you hold ISO 27001?", true],
  ["是否持有认证？", true],
  ["Expiry date (month and year):", true],
  ["Is lone working permitted? (Yes or No)", true],
  ["是否允许？（是或否）", true],
  ["3. Sum insured", true],
  ["2.1 Sum insured", true],
  ["2.1 保额", true],
  ["75.0%的航次准点离港", false],
  ["3.5 亿元营收", false],
  ["12:30 Lunch", false],
  ["Q4: insurer", true],
  ["（三）保险金额", true],
  ["四、保险金额", true],
  ["24 hours", false],
  ["2.5 million pounds", false],
  ["The ferry runs daily.", false],
  ["Yes (see Attachment 3)", false],
])("%j asks: %s", (line, expected) => {
  expect(asks(line)).toBe(expected);
});

test.each([
  ["Yes, see Attachment 3", true],
  ["不适用", true],
  ["£10m", true],
  ["", false],
  ["\uFFFC", false],
  ["We hold the certificate named in the attachment to this form", false],
  ["本公司已按照要求为所有客户现场投保公众责任险", false],
  ["Which one?", false],
])("%j is a short answer: %s", (line, expected) => {
  expect(isShortAnswer(line)).toBe(expected);
});

const line = (id: string, text: string, more: Partial<FormLine> = {}): FormLine => ({
  id,
  text,
  apart: false,
  ...more,
});

test("an answer's question is the line before it that says something", () => {
  const lines = [line("a", "1. Insured?"), line("b", ""), line("c", "Yes"), line("d", "£5m")];
  expect(lines.map((_, at) => askedBefore(lines, at))).toEqual(["", "", "1. Insured?", ""]);
  expect(askedBefore([line("a", "Insured?", { apart: true }), line("b", "Yes")], 1)).toBe("");
  expect(askedBefore([line("a", "Insurer", { numbered: true }), line("b", "None")], 1)).toBe(
    "Insurer",
  );
  expect(askedBefore([line("a", "Is it?"), line("b", "Rope", { numbered: true })], 1)).toBe("");
});

test("an answer left out stands while it and its question read as they did", () => {
  const lines = [line("a", "Insured?"), line("b", "Yes")];
  const keys = answerKeysIn(lines);
  const standing = (now: FormLine[]) => [...standingAnswers(() => now, keys)];
  expect(standing(lines)).toContain("b");
  expect(standing([line("a", "Certified?"), line("b", "Yes")])).toEqual([]);
  expect(standing([line("a", "Insured?"), line("b", "No")])).toEqual([]);
  // A line that answers nothing has no key here: a reference list's would leave it out (#4244).
  expect(answerKeysIn([line("a", "The ferry runs daily."), line("b", "Yes")])).toEqual([]);
  expect(answerKeysIn([line("a", "75.0%的航次准点"), line("b", "共10起事件")])).toEqual([]);
  expect(answerKeysIn([line("a", "Insured? Yes"), line("b", "☒ Yes ☐ No")])).toHaveLength(2);
});

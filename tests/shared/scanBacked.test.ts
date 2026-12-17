import { describe, expect, test } from "vitest";
import { verdictBackedBy } from "../../src/shared/scanBacked";

const supported = {
  verdict: "supported",
  says: null,
  unsupported: null,
  calculation: null,
} as const;

/** Whether `found` alone backs a Supported verdict on `sentence` beside a quote its scan was unsure of. */
const backs = (sentence: string, found: string) => verdictBackedBy(sentence, supported, [found]);

describe("which found quotes back a verdict beside a scan's unsure quote (#4346)", () => {
  // protects=a sign or a percent is part of a figure: a found quote with "5" or "20" doesn't back a sentence's "-5" or "20%", and one with the same figure does, in English and Chinese (#4346); fails_when=the verdict stands on a figure whose sign or percent the found quote doesn't give
  test.each([
    ["Operating profit moved by -5 in May.", "Operating profit moved by 5 in May.", false],
    ["Operating profit moved by −5 in May.", "Operating profit moved by -5 in May.", true],
    ["The margin was 20% in May.", "The margin was 20 points above plan in May.", false],
    ["The margin was 20% in May.", "The margin stood at 20 percent in May.", true],
    ["The 2019-20 season had 12 sailings.", "In 2019-20 there were 12 sailings.", true],
    ["五月营业利润变动 -5 万元。", "五月营业利润变动 5 万元。", false],
    ["五月利润率为 20%。", "五月利润率为 20 个点。", false],
    ["五月利润率为 20%。", "五月利润率为 20％。", true],
  ])("%s, with %s: %s", (sentence, found, backed) => {
    expect(backs(sentence, found)).toBe(backed);
  });

  // protects=a figure written in words or Chinese numerals is read: backed only by a found quote that gives the same value, and never when it can't be read for certain, in English and Chinese (#4346); fails_when=a sentence whose figure has no digits stands on a found quote that doesn't hold it
  test.each([
    ["Water charges came to two point four million pounds.", "Charges were £2.4 million.", false],
    [
      "Water charges came to two million four hundred thousand pounds.",
      "Charges were £2.4 million.",
      true,
    ],
    [
      "Water charges came to two million four hundred thousand pounds.",
      "The audit closed on 14 October.",
      false,
    ],
    ["Twenty-four depots were audited.", "24 depots were audited.", true],
    ["Twenty-four depots were audited.", "14 depots were audited.", false],
    ["One of the depots was audited twice.", "The depot audit closed on 14 October.", true],
    ["第三季度水费为六万一千二百元。", "第三季度水费总额为 61,200 元。", true],
    ["第三季度水费为六万一千二百元。", "库区审计于十月十四日结束。", false],
    ["利润率为百分之二十。", "利润率为 20%。", true],
  ])("%s, with %s: %s", (sentence, found, backed) => {
    expect(backs(sentence, found)).toBe(backed);
  });
});

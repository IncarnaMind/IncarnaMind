import { describe, expect, test } from "vitest";
import { numbersBacked } from "../../src/shared/numbersBacked";

const CLEAN = "The depot audit closed on 14 October.";

describe("whether a sentence's numbers are in its quotes (#4346)", () => {
  // protects=a figure written in words or Chinese numerals, a minus sign and a percent sign count when a found quote is asked to hold a sentence's numbers, so a verdict beside a scan's unsure quote doesn't stand on a figure only that quote holds; fails_when=a figure in words is taken as backed by any quote, "-5" by "5" or "20%" by "20"
  test.each([
    ["Water charges came to two point four million pounds.", CLEAN],
    ["水费为二百四十万元。", CLEAN],
    ["The margin was -5%.", "The margin was 5%."],
    ["Growth was 20%.", "20 staff joined in the year."],
    ["增长了百分之二十。", "共有20名员工加入。"],
    ["Margins rose 2 percentage points.", "Margins rose 2%."],
    ["The grant was £5,000.", "Rooms\t5"],
  ])("%s is not backed by %s", (sentence, quote) => {
    expect(numbersBacked(sentence, quote)).toBe(false);
  });

  // protects=the same figure written another way still backs a right sentence: words against digits, a scale against a long number, Chinese against digits, a sign in brackets, a table's number whose scale is in its header, a percent written out, and numbers that are no figure (a fraction in words, ordinals, dates, years, "one of", a range); fails_when=a right sentence loses Supported because its figure is written differently from the quote's
  test.each([
    ["Water charges came to two point four million pounds.", "totalled £2.4 million"],
    ["Water charges came to two point four million pounds.", "Charges\t2,400,000"],
    ["The charges were 2,400,000 pounds.", "totalled £2.4 million"],
    ["水费为二百四十万元。", "水费合计 240万元"],
    ["The margin was -5%.", "The margin was −5%."],
    ["Operating profit was -1,250.", "Operating profit\t(1,250)\t3,400"],
    ["The adjustment was -5.", "Adjustment\t(5)"],
    ["The loss was 250.", "Net loss (250)"],
    ["Seventeen deals worth £830k were at the proposal stage.", "Proposal\t17\t830"],
    ["8月充电量为126万千瓦时。", "8月: 126"],
    ["Growth was 20 percent.", "growth of 20%"],
    ["Growth was 20%.", "growth of 20 percent"],
    ["增长了百分之二十。", "同比增长20%"],
    ["A third of the depots were audited.", CLEAN],
    ["The third depot was audited first.", CLEAN],
    ["The 3rd depot was audited first.", "the 3rd depot"],
    ["The audit closed on 14 October 2025.", "closed on 14 October 2025"],
    ["In 2024 the depot closed.", "In 2024, the depot"],
    ["One of the parties signed.", CLEAN],
    ["Delays ran to 5-10 days.", "delays of 5-10 days"],
    ["Delays ran to 5–10%.", "delays of 5–10%"],
  ])("%s is backed by %s", (sentence, quote) => {
    expect(numbersBacked(sentence, quote)).toBe(true);
  });
});

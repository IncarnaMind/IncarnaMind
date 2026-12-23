import { describe, expect, it } from "vitest";
import { standsIn } from "../../src/shared/sourceWords";

const QUOTE = "Gross margin was 38.6% in 2025, on sales of $57,000 within 30 days (−5% a year).";

describe("words that stand in a quote", () => {
  it.each(["38.6%", "$57,000", "30 days", "2025", "gross  margin", "−5%"])("%s does", (words) => {
    expect(standsIn(QUOTE, words)).toBe(true);
  });

  it.each(["8.6%", "38", "6%", "57", "000", "5%", "25", "0 days", "marg", "39%", "", " "])(
    "“%s” does not",
    (words) => {
      expect(standsIn(QUOTE, words)).toBe(false);
    },
  );

  it("keeps a figure's minus sign before its currency", () => {
    expect(standsIn("The balance is −$57,000.", "$57,000")).toBe(false);
    expect(standsIn("The balance is −$57,000.", "−$57,000")).toBe(true);
  });

  it("reads Chinese, which has no spaces between words", () => {
    expect(standsIn("押金应在三十日内退还，共 57,000 元。", "三十日内")).toBe(true);
    expect(standsIn("押金应在三十日内退还，共 57,000 元。", "7,000 元")).toBe(false);
    expect(standsIn("押金应在三十日内退还，共 57,000 元。", "六十日内")).toBe(false);
  });
});

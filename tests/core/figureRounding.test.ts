import { expect, test } from "vitest";
import { figureFooting } from "../../src/shared/figureFooting";
import type { Figure } from "../../src/shared/figures";
import { readFigures } from "../../src/shared/figures";

function reading(shown: string): Figure {
  const figure = readFigures(shown, {
    language: shown === "三分之一" ? "zh-CN" : "en",
    midLine: true,
  })[0];
  if (!figure) throw new Error(`No figure in ${shown}.`);
  return figure;
}

test("footing uses decimal rounding at a half place", () => {
  expect(
    figureFooting([
      { id: "detail", label: "Revenue", figure: reading("1.005") },
      { id: "total", label: "Total", figure: reading("1.01") },
    ])[0]?.agrees,
  ).toBe(true);
});

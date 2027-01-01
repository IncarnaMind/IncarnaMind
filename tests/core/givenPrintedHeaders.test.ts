import { expect, test } from "vitest";
import { printedFigureOccurrences } from "../helpers/givenPrint";

test("a repeated running header counts once alongside the same figure in a table", () => {
  const pages = Array.from({ length: 7 }, (_, index) => [
    "58,448",
    "",
    "Heading",
    "A paragraph",
    "More text",
    "Another paragraph",
    index === 4 ? "Fund 107 $(58,448)" : "A table row",
    "32,492",
  ]);
  expect(printedFigureOccurrences(pages, "58,448")).toHaveLength(2);
});

test("a repeated figure in table rows is counted on every page", () => {
  const pages = Array.from({ length: 4 }, () => [
    "Heading",
    "A",
    "B",
    "C",
    "D",
    "Fund 58,448",
    "E",
    "F",
    "G",
    "H",
    "Footer",
  ]);
  expect(printedFigureOccurrences(pages, "58,448")).toHaveLength(4);
});

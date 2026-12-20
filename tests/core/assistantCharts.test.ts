import { describe, expect, test, vi } from "vitest";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import { calculatedCells, chartOfTable } from "../../src/core/tools/minds/charts";
import type { PlacedFigure } from "../../src/shared/figureMarkers";

// Armed, the next chart drawn throws once, as a chart step that breaks after its write's Citations
// went in does.
const chartBreaks = vi.hoisted(() => ({ armed: false }));
vi.mock(import("../../src/core/tools/minds/charts"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    chartOfTable: (...args: Parameters<typeof actual.chartOfTable>) => {
      if (chartBreaks.armed) {
        chartBreaks.armed = false;
        throw new Error("The chart broke.");
      }
      return actual.chartOfTable(...args);
    },
  };
});

/**
 * "Make a bar chart of revenue by quarter" (#1091), through the core's public
 * interface as the assistant asks: the model is told to write the cited table
 * and give chart, and the Mind gets the table and a chart drawn from it, each
 * value with its cell's Citation, as one change. A scatter chart of one
 * column of numbers keeps the table, and the model is told why in the chart's
 * own words. The model's choices are scripted; real models' are checked by hand.
 */

















describe("A figure from calculate backs a chart value", () => {
  const figure = (value: number, shown: string): PlacedFigure => ({
    value,
    shown,
    show: { language: "en", as: null, decimals: null, scale: null },
  });
  const recorded = new Map([
    [1, figure(0.125, "12.5%")],
    [2, figure(0.111, "11.1%")],
  ]);
  const figureOf = (marker: number) => recorded.get(marker) ?? null;

  // protects=a cell holding a figure calculate recorded counts as backed, so a computed series charts, while a figure typed with a marker calculate never recorded, or with another number beside its marker, draws nothing; fails_when=a checked calculation is refused, or a typed one drawn; no_claim=how calculate checks its figures (#439).
  test("recorded calculations chart, typed ones don't", () => {
    const written = [
      "| Quarter | Growth |",
      "|---|---|",
      "| Q2 | [=1] |",
      "| Q3 | 11.1% [=2] |",
      "| Q4 | 20.4% [=9] |",
      "| Q5 | 15% [=1] |",
    ].join("\n");
    const calculated = calculatedCells(written, figureOf);
    expect([1, 2, 3, 4].map((row) => calculated(row, 1))).toEqual([true, true, false, false]);
    expect([calculated(0, 1), calculated(1, 0)]).toEqual([false, false]);

    const tableOf = (cells: readonly string[]) => {
      const [table] = markdownToBlocks(
        [
          "| Quarter | Growth |",
          "|---|---|",
          ...cells.map((cell, at) => `| Q${at + 2} | ${cell} |`),
        ].join("\n"),
      );
      if (!table) throw new Error("No table.");
      return table;
    };
    const asked = { kind: null, title: "Growth" };
    expect(
      chartOfTable(
        tableOf(["12.5%", "11.1%"]),
        "table",
        asked,
        "en",
        calculatedCells(
          ["| Quarter | Growth |", "|---|---|", "| Q2 | [=1] |", "| Q3 | [=2] |"].join("\n"),
          figureOf,
        ),
      ),
    ).toHaveProperty("chart");
    expect(
      chartOfTable(
        tableOf(["20.4%"]),
        "table",
        asked,
        "en",
        calculatedCells(
          ["| Quarter | Growth |", "|---|---|", "| Q2 | 20.4% [=9] |"].join("\n"),
          figureOf,
        ),
      ),
    ).toMatchObject({ problem: "uncited" });
  });

  // protects="chart this table" charts a table already in the Mind as "Chart from table" does, cited or not; fails_when=the User's own uncited table is refused; no_claim=the assistant's own tables, which stay held to their Citations.
  test("a table already in the Mind charts uncited", () => {
    const [table] = markdownToBlocks(
      ["| Quarter | Revenue |", "|---|---|", "| Q1 | 10 |", "| Q2 | 12 |"].join("\n"),
    );
    if (!table) throw new Error("No table.");
    const asked = { kind: null, title: "Revenue" };
    expect(chartOfTable(table, "table", asked, "en", null)).toHaveProperty("chart");
    expect(chartOfTable(table, "table", asked, "en", () => false)).toMatchObject({
      problem: "uncited",
    });
  });
});


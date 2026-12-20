import { describe, expect, test } from "vitest";
import { chartOfTable } from "../../src/core/agents/tableCharts";
import { markdownToBlocks } from "../../src/core/answers/markdown";

describe("Drawing a chart from a table", () => {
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

/**
 * What `result()` takes in the Python the app bundles (#5127): the names of the inputs a figure of
 * several sheets was worked out from, and a name such as the best month, which ends no run.
 *
 * Needs resources/python, which the app's build writes, as ./analysisPandasMissing.test.ts does.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import type { AnalysisRuntime } from "../../src/core/adapters";
import type { AnalysisInput } from "../../src/shared/analysis";
import { pyodideAnalysisRuntime } from "../helpers/pyodideAnalysis";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const built = existsSync(join(ROOT, "resources", "python", "pyodide.mjs"));

const month = (name: string, north: number): AnalysisInput => ({
  kind: "table",
  name,
  columns: ["Region", "Revenue"],
  firstRow: 2,
  rows: [
    ["North", north],
    ["South", 10],
  ],
});

describe.skipIf(!built)("a figure of several inputs (#5127)", () => {
  let runtime: AnalysisRuntime;
  beforeAll(async () => {
    runtime = await pyodideAnalysisRuntime();
  }, 180_000);

  const run = (...lines: string[]) =>
    runtime.run(
      {
        language: "python",
        code: lines.join("\n"),
        inputs: [month("jan", 100), month("feb", 120), month("mar", 130)],
      },
      new AbortController().signal,
    );

  // protects=a card shows the sheets a figure of several was worked out from; fails_when=the inputs a figure names, by name or by the rows read from them, aren't given back with it
  test.each([
    ['of=["jan", "feb"]', { inputs: ["jan", "feb"] }],
    ['of=[inputs["feb"], inputs["feb"], inputs["jan"]]', { inputs: ["feb", "jan"] }],
    ['of={"January": inputs["jan"], "March": inputs["mar"]}', { inputs: ["jan", "mar"] }],
    ['of="mar"', { inputs: ["mar"] }],
    ["of=inputs", { inputs: ["jan", "feb", "mar"] }],
    ['of=inputs["jan"]', { of: expect.objectContaining({ input: "jan", rows: [[2, 3]] }) }],
  ])("names them: %s", async (of, named) => {
    const { end, output } = await run(`result("north", 220, "North", ${of})`);
    expect(end).toEqual({ kind: "done" });
    expect(output.results).toEqual([
      { kind: "figure", name: "north", label: "North", unit: null, value: 220, ...named },
    ]);
  });

  test.each(['["apr"]', "[]", 'pd.concat([inputs["jan"], inputs["feb"]])'])(
    "says what to give instead of %s",
    async (of) => {
      const { end } = await run(`result("north", 220, "North", of=${of})`);
      expect(end).toMatchObject({ kind: "error" });
      expect(JSON.stringify(end)).toMatch(/names no input|names of the inputs|of several inputs/);
    },
  );

  // protects=a table given with the inputs it was made from is shown; fails_when=naming them ends the run
  test("shows a table whose inputs are named", async () => {
    const { end, output } = await run('result("rows", inputs["jan"], "Rows", of=["jan"])');
    expect(end).toEqual({ kind: "done" });
    expect(output.results).toMatchObject([{ kind: "table", name: "rows" }]);
  });

  // protects=a run whose code also names the best month still gives its figures; fails_when=a text given to result() ends the run
  test("prints a name given as a result, and keeps the figures", async () => {
    const { end, output } = await run(
      'result("total", 350, "Total", of=["jan", "feb", "mar"])',
      'result("best", "March", "Best month")',
    );
    expect(end).toEqual({ kind: "done" });
    expect(output.results.map((each) => each.name)).toEqual(["total"]);
    expect(output.printed).toContain("Best month: March");
  });
});

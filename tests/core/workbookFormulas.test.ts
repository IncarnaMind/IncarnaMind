import { describe, expect, test } from "vitest";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { cellIndex, type WorkbookModel, workbookModel } from "../../src/core/workbooks/model";
import { moveFormula, parseFormula } from "../../src/core/workbooks/parse";
import {
  placeKey,
  placeOf,
  recalculate,
  WorkbookEngine,
} from "../../src/core/workbooks/recalculate";
import { traceChain, whatIf } from "../../src/core/workbooks/trace";
import {
  dcfWorkbook,
  iterativeWorkbook,
  largeWorkbook,
  unsupportedWorkbook,
  WorkbookBuilder,
} from "../helpers/financeWorkbooks";
import { libreOfficeFixture } from "../helpers/workbookFixtures";
import { brokenRow, withoutResults, withParts } from "../helpers/workbookParts";

async function modelOf(
  book: WorkbookBuilder | Uint8Array,
  options: Parameters<WorkbookBuilder["xlsx"]>[0] = {},
  readHidden = false,
) {
  const bytes = book instanceof Uint8Array ? book : new Uint8Array(book.xlsx(options));
  const { units } = await extractXlsx(bytes, readHidden);
  const model = workbookModel("document", "version", units);
  if (!model) throw new Error("The workbook kept no formulas.");
  return { model, engine: new WorkbookEngine(model) };
}

const at = (model: WorkbookModel, sheet: string, row: number, column: number) => {
  const found = model.byName.get(sheet.toUpperCase());
  if (!found) throw new Error(`No sheet ${sheet}`);
  return placeKey(found, row, column);
};

/** One input changed, as `whatIf` takes it. */
const oneInput = (engine: WorkbookEngine, target: number, input: number, value: number) =>
  whatIf(engine, target, [{ input, value }]);

function formulaKeys(model: WorkbookModel): number[] {
  return model.sheets.flatMap((sheet) =>
    [...sheet.cells.values()]
      .filter((cell) => cell.formula !== null)
      .map((cell) => placeKey(sheet, cell.row, cell.column)),
  );
}

describe("a workbook's formulas, worked out again", () => {
  test.each([
    ["dcf", 70],
    ["lbo", 64],
    ["three-statements", 93],
  ] as const)("%s: every formula gives the value LibreOffice saved", async (name, formulas) => {
    const { model, engine } = await modelOf(libreOfficeFixture(name));
    expect(model.formulaCount).toBe(formulas);
    const run = await recalculate(engine, formulaKeys(model));
    const problems = [...run.results.values()].filter((result) => result.problem !== null);
    expect(problems).toEqual([]);
    expect(run.results.size).toBe(formulas);
  });

  test("a shared formula reads as each of its cells, its $ references fixed", () => {
    expect(moveFormula("B4*(1+Growth)", 0, 1)).toBe("C4*(1+Growth)");
    expect(moveFormula("C4*Assumptions!$B$7", 0, 3)).toBe("F4*Assumptions!$B$7");
    expect(moveFormula("SUM(B2:B101)", 0, 2)).toBe("SUM(D2:D101)");
    expect(moveFormula("'Q3 Plan'!A1+$A2", 2, 0)).toBe("'Q3 Plan'!A3+$A4");
    expect(moveFormula("A1", -1, 0)).toBe("#REF!");
  });

  test("what can't be worked out parses as such, named; a plain formula parses", () => {
    expect(parseFormula("[1]Prices!A1*B6")).toMatchObject({
      kind: "unsupported",
      part: "external",
    });
    expect(parseFormula("SUM(Table1[Revenue])")).toMatchObject({
      kind: "unsupported",
      part: "table",
    });
    expect(parseFormula("SUM(Jan:Dec!B2)")).toMatchObject({ kind: "unsupported", part: "three-d" });
    expect(parseFormula("A1:B2 B1:C2")).toMatchObject({
      kind: "unsupported",
      part: "intersection",
    });
    expect(parseFormula("SUM(A:A)+'Q3 Plan'!$B$2^-2")).toMatchObject({
      kind: "binary",
      operator: "+",
    });
  });

  test("2027 EBITDA's chain runs through its formulas to the assumptions that drive it", async () => {
    const { model, engine } = await modelOf(libreOfficeFixture("dcf"));
    const chain = await traceChain(engine, at(model, "DCF", 5, 4));
    expect(chain.target).toMatchObject({
      label: "EBITDA 2027",
      formula: "E4*Margin",
      value: 254.6775,
    });
    expect(chain.dependsOn).toEqual([]);
    expect(
      chain.steps.map((step) => `${step.sheet}!${step.ref} ${step.label} = ${step.formula}`),
    ).toEqual([
      "DCF!E4 Revenue 2027 = D4*(1+Growth)",
      "DCF!D4 Revenue 2026 = C4*(1+Growth)",
      "DCF!C4 Revenue 2025 = B4*(1+Growth)",
      "DCF!B4 Revenue 2024 = Assumptions!B3",
    ]);
    expect(
      chain.inputs.map((input) => [
        `${input.sheet}!${input.ref}`,
        input.label,
        input.names,
        input.shown,
      ]),
    ).toEqual([
      ["Assumptions!B5", "EBITDA margin", ["Margin"], "22.0%"],
      ["Assumptions!B4", "Revenue growth", ["Growth"], "5.0%"],
      ["Assumptions!B3", "Revenue 2024", [], "1,000.0"],
    ]);
  });

  test("an assumption alone in its row is named by its row; one that runs across the years keeps each year", async () => {
    const { model, engine } = await modelOf(libreOfficeFixture("three-statements"));
    const chain = await traceChain(engine, at(model, "IS", 13, 4));
    const labelOf = (ref: string) =>
      chain.inputs.find((input) => `${input.sheet}!${input.ref}` === ref)?.label;
    expect(chain.target.label).toBe("Net income 2027");
    expect(labelOf("Inputs!B8")).toBe("Tax rate");
    expect(labelOf("Inputs!B6")).toBe("Depreciation rate");
    expect(labelOf("Inputs!B2")).toBe("Revenue growth 2025");
    expect(labelOf("Inputs!D2")).toBe("Revenue growth 2027");
  });

  test("a what-if on growth works the figure out again, in memory, and leaves the model as it was", async () => {
    const { model, engine } = await modelOf(libreOfficeFixture("dcf"));
    const growth = at(model, "Assumptions", 4, 1);
    const outcome = await oneInput(engine, at(model, "DCF", 5, 4), growth, 0.03);
    expect(outcome).toMatchObject({ ok: true, before: 254.6775 });
    if (!outcome.ok) throw new Error("refused");
    expect(outcome.after).toBeCloseTo(240.39994, 9);
    const perShare = await oneInput(engine, at(model, "DCF", 21, 1), growth, 0.03);
    expect(perShare).toMatchObject({ ok: true, before: 18.93, after: 17.38 });
    // The model still holds the saved inputs: a second run starts from them.
    const again = await oneInput(engine, at(model, "DCF", 5, 4), growth, 0.05);
    expect(again).toMatchObject({ ok: true, before: 254.6775, after: 254.6775 });
  });

  test("a what-if that changes two inputs at once works them out together, and leaves the model as it was", async () => {
    const { model, engine } = await modelOf(libreOfficeFixture("dcf"));
    const valuePerShare = at(model, "DCF", 21, 1);
    const wacc = at(model, "Assumptions", 10, 1);
    const margin = at(model, "Assumptions", 5, 1);
    const outcome = await whatIf(engine, valuePerShare, [
      { input: wacc, value: 0.08 },
      { input: margin, value: 0.25 },
    ]);
    expect(outcome).toMatchObject({ ok: true, before: 18.93 });
    if (!outcome.ok) throw new Error("refused");
    expect(outcome.after).toBe(27.73);
    // The model still holds the saved inputs: a later run starts from them, not from these.
    const one = await oneInput(engine, valuePerShare, wacc, 0.08);
    expect(one).toMatchObject({ ok: true, before: 18.93 });
    if (!one.ok) throw new Error("refused");
    expect(one.after).not.toBe(27.73);
  });

  test("a two-input what-if names which input is a formula, and which doesn't drive the figure", async () => {
    const { model, engine } = await modelOf(libreOfficeFixture("dcf"));
    const valuePerShare = at(model, "DCF", 21, 1);
    const wacc = at(model, "Assumptions", 10, 1);
    const revenue = at(model, "DCF", 4, 3);
    const valuationDate = at(model, "Assumptions", 14, 1);
    expect(
      await whatIf(engine, valuePerShare, [
        { input: wacc, value: 0.08 },
        { input: revenue, value: 1200 },
      ]),
    ).toMatchObject({ ok: false, why: { kind: "input-is-formula", input: revenue } });
    expect(
      await whatIf(engine, valuePerShare, [
        { input: wacc, value: 0.08 },
        { input: valuationDate, value: 46022 },
      ]),
    ).toMatchObject({ ok: false, why: { kind: "unrelated", input: valuationDate } });
    expect(await whatIf(engine, valuePerShare, [{ input: wacc, value: 0.08 }])).toMatchObject({
      ok: true,
    });
  });

  test("an input the figure doesn't depend on, and one worked out by a formula, are refused, named", async () => {
    const { model, engine } = await modelOf(libreOfficeFixture("dcf"));
    const ebitda = at(model, "DCF", 5, 4);
    expect(await oneInput(engine, ebitda, at(model, "Assumptions", 12, 1), 400)).toMatchObject({
      ok: false,
      why: { kind: "unrelated" },
    });
    const viaFormula = await oneInput(engine, ebitda, at(model, "DCF", 4, 3), 1200);
    expect(viaFormula).toMatchObject({ ok: false, why: { kind: "input-is-formula" } });
    expect(await oneInput(engine, ebitda, at(model, "Assumptions", 5, 1), 0.2)).toMatchObject({
      ok: true,
    });
  });

  test.each([
    [2, { kind: "volatile", name: "RAND" }],
    [3, { kind: "volatile", name: "TODAY" }],
    [4, { kind: "finds-cells", name: "OFFSET" }],
    [5, { kind: "finds-cells", name: "INDIRECT" }],
    [6, { kind: "formula", part: "external" }],
    [7, { kind: "function", name: "FORECASTGROWTH" }],
    [8, { kind: "circular" }],
    [9, { kind: "no-saved-value" }],
    [10, { kind: "differs", saved: 21, worked: 24 }],
    [11, { kind: "not-read", sheet: "Calc" }],
  ])(
    "row %s of the unsupported cases keeps its saved value, named, and its what-if is refused",
    async (row, problem) => {
      const { model, engine } = await modelOf(unsupportedWorkbook());
      const figure = at(model, "Cases", row, 3);
      const chain = await traceChain(engine, figure);
      expect(chain.dependsOn.map((each) => each.problem)).toContainEqual(problem);
      expect(await oneInput(engine, figure, at(model, "Cases", row, 1), 99)).toMatchObject({
        ok: false,
        why: { kind: "depends" },
      });
      // In the same workbook, a figure with nothing to keep is worked out.
      expect(
        await oneInput(engine, at(model, "Cases", 13, 3), at(model, "Cases", 13, 1), 7),
      ).toMatchObject({
        ok: true,
        before: 18,
        after: 21,
      });
    },
  );

  test("OFFSET with every argument written in the formula is worked out", async () => {
    const { model, engine } = await modelOf(unsupportedWorkbook());
    expect(
      await oneInput(engine, at(model, "Cases", 12, 3), at(model, "Cases", 12, 1), 5),
    ).toMatchObject({
      ok: true,
      before: 9,
      after: 11,
    });
  });

  test("a hidden sheet read with the workbook is worked out; left out, it is named", async () => {
    const hidden = await modelOf(unsupportedWorkbook(), {}, true);
    expect(
      await oneInput(
        hidden.engine,
        at(hidden.model, "Cases", 11, 3),
        at(hidden.model, "Cases", 11, 1),
        3,
      ),
    ).toMatchObject({
      ok: true,
      before: 21,
      after: 31,
    });
    const left = await modelOf(unsupportedWorkbook());
    expect(left.model.unread.has("CALC")).toBe(true);
  });

  test("circular references Excel iterates are named as such", async () => {
    const { model, engine } = await modelOf(iterativeWorkbook());
    const chain = await traceChain(engine, at(model, "Interest", 3, 1));
    expect(chain.dependsOn.map((each) => each.problem.kind)).toContain("iterative");
  });

  test("a workbook saved with no results is refused; the same one with them works", async () => {
    const bare = await modelOf(dcfWorkbook(), { withoutResults: true });
    const growth = at(bare.model, "Assumptions", 4, 1);
    expect(await oneInput(bare.engine, at(bare.model, "DCF", 5, 4), growth, 0.03)).toMatchObject({
      ok: false,
      why: {
        kind: "depends",
        on: expect.arrayContaining([
          expect.objectContaining({ problem: { kind: "no-saved-value" } }),
        ]),
      },
    });
    const saved = await modelOf(libreOfficeFixture("dcf"));
    expect(
      await oneInput(
        saved.engine,
        at(saved.model, "DCF", 5, 4),
        at(saved.model, "Assumptions", 4, 1),
        0.03,
      ),
    ).toMatchObject({ ok: true });
  });

  test("a model of 12,120 formulas is worked out in slices that give way to other work", async () => {
    const { model, engine } = await modelOf(largeWorkbook());
    expect(model.formulaCount).toBe(12_120);
    let tickedDuring = false;
    let running = true;
    setTimeout(() => {
      tickedDuring = running;
    }, 0);
    const total = at(model, "Model", 102, 120);
    const outcome = await oneInput(engine, total, at(model, "Drivers", 2, 1), 0.002);
    running = false;
    expect(tickedDuring).toBe(true);
    expect(outcome).toMatchObject({ ok: true, formulaCells: 12_001 });
    const run = await recalculate(engine, formulaKeys(model));
    expect([...run.results.values()].filter((result) => result.problem !== null)).toEqual([]);
  });

  test("a range on a sheet that wasn't read names it, as a single cell there does; read, it is worked out", async () => {
    const book = new WorkbookBuilder();
    const totals = book.sheet("Totals");
    totals.text("A1", "Total").formula("B1", "SUM(Calc!A1:A3)", 6).formula("C1", "Calc!A1*2", 2);
    const calc = book.sheet("Calc");
    calc.number("A1", 1).number("A2", 2).number("A3", 3);
    calc.state = "hidden";
    const left = await modelOf(book);
    for (const column of [1, 2]) {
      const chain = await traceChain(left.engine, at(left.model, "Totals", 1, column));
      expect(chain.dependsOn.map((each) => each.problem)).toContainEqual({
        kind: "not-read",
        sheet: "Calc",
      });
    }
    const read = await modelOf(book, {}, true);
    expect((await traceChain(read.engine, at(read.model, "Totals", 1, 1))).dependsOn).toEqual([]);
  });

  test("a range past the damage in a sheet's part names that sheet as not read (#3963)", async () => {
    const book = new WorkbookBuilder();
    book.sheet("Totals").text("A1", "Total").formula("B1", "SUM(Calc!A1:A4)", 10);
    const calc = book.sheet("Calc");
    calc.number("A1", 1).number("A2", 2).number("A3", 3).number("A4", 4);
    const damaged = withParts(book.xlsx(), { "xl/worksheets/sheet2.xml": brokenRow(3) });
    const { engine, model } = await modelOf(new Uint8Array(damaged));
    const chain = await traceChain(engine, at(model, "Totals", 1, 1));
    expect(chain.dependsOn.map((each) => each.problem)).toContainEqual({
      kind: "not-read",
      sheet: "Calc",
    });
  });

  test("a formula with no saved value before the damage in a sheet's part is still read (#3963)", async () => {
    const book = new WorkbookBuilder();
    book.sheet("Totals").text("A1", "Total").formula("B1", "Calc!A2*10", 20);
    const calc = book.sheet("Calc");
    calc.number("A1", 1).formula("A2", "A1*2", 2).number("A3", 3).number("A4", 4);
    const damaged = withParts(book.xlsx(), {
      "xl/worksheets/sheet2.xml": (xml) => brokenRow(3)(withoutResults(xml)),
    });
    const { engine, model } = await modelOf(new Uint8Array(damaged));
    const chain = await traceChain(engine, at(model, "Totals", 1, 1));
    expect(chain.dependsOn.map((each) => each.problem)).not.toContainEqual({
      kind: "not-read",
      sheet: "Calc",
    });
  });

  test("a cell in Excel's last row and column keeps its own place on every sheet", async () => {
    const { model } = await modelOf(libreOfficeFixture("dcf"));
    const sheet = model.byName.get("DCF");
    if (!sheet) throw new Error("No DCF sheet");
    const place = placeOf(model, placeKey(sheet, 1_048_576, 16_383));
    expect([place.sheet.name, place.row, place.column]).toEqual(["DCF", 1_048_576, 16_383]);
  });

  test("an input General shows to 15 digits is worked from with every digit the file stores", async () => {
    const book = new WorkbookBuilder();
    book.sheet("Rates").number("A1", 1.0000000000000002).formula("B1", "A1*2", 2.0000000000000004);
    const { model, engine } = await modelOf(book);
    const cell = model.byName.get("RATES")?.cells.get(cellIndex(1, 0));
    expect(cell?.shown).toBe("1");
    expect(cell?.saved).toBe(1.0000000000000002);
    const outcome = await oneInput(engine, at(model, "Rates", 1, 1), at(model, "Rates", 1, 0), 0.5);
    expect(outcome).toMatchObject({ ok: true, before: 2.0000000000000004, after: 1 });
  });

  test("a workbook set to calculate by hand is worked out like any other once its saved values check out", async () => {
    const book = dcfWorkbook();
    book.calc.manual = true;
    const { model, engine } = await modelOf(book);
    expect(model.manual).toBe(true);
    const outcome = await oneInput(
      engine,
      at(model, "DCF", 5, 4),
      at(model, "Assumptions", 4, 1),
      0.03,
    );
    expect(outcome).toMatchObject({ ok: true });
    // Stale there, its saved values don't check out: refused, naming the cells that differ.
    const stale = dcfWorkbook();
    stale.calc.manual = true;
    stale.get("Assumptions").number("B4", 0.06, "percent");
    const kept = await modelOf(stale);
    expect(
      await oneInput(
        kept.engine,
        at(kept.model, "DCF", 5, 4),
        at(kept.model, "Assumptions", 4, 1),
        0.03,
      ),
    ).toMatchObject({
      ok: false,
      why: {
        kind: "depends",
        on: expect.arrayContaining([
          expect.objectContaining({ problem: expect.objectContaining({ kind: "differs" }) }),
        ]),
      },
    });
  });

  test("a figure that depends on more formulas than are worked out at once keeps its saved value, named", async () => {
    const book = new WorkbookBuilder();
    const chain = book.sheet("Chain");
    chain.number("A1", 1);
    let value = 1;
    const columns = ["A", "B", "C"];
    for (const [index, column] of columns.entries()) {
      const top = index === 0 ? 2 : 1;
      const previous = index === 0 ? "A1" : `${columns[index - 1]}13500`;
      chain.formula(`${column}${top}`, `${previous}+1`, ++value);
      chain.fill(
        `${column}${top + 1}:${column}13500`,
        `${column}${top}+1`,
        (offset) => value + offset + 1,
      );
      value += 13500 - top;
    }
    const { model, engine } = await modelOf(book);
    expect(model.formulaCount).toBe(40_499);
    const target = at(model, "Chain", 13500, 2);
    const chained = await traceChain(engine, target);
    expect(chained.dependsOn.map((each) => each.problem)).toEqual([
      { kind: "too-many", limit: 40_000 },
    ]);
    expect(await oneInput(engine, target, at(model, "Chain", 1, 0), 2)).toMatchObject({
      ok: false,
      why: { kind: "too-many" },
    });
    // A figure nearer the start depends on fewer, and is worked out.
    expect(
      await oneInput(engine, at(model, "Chain", 100, 0), at(model, "Chain", 1, 0), 2),
    ).toMatchObject({ ok: true, before: 100, after: 101 });
  });
});

/**
 * `npm run eval:excel` (#2347): IncarnaMind's formula engine against
 * LibreOffice headless. Each test model (a DCF, an LBO, three linked
 * statements and one of over 10,000 formulas) is saved with no results and
 * LibreOffice works every formula out: the engine must give each value
 * LibreOffice saved, and the unit tests' fixtures (tests/fixtures/workbooks)
 * must be the files LibreOffice makes (INCARNAMIND_WRITE_WORKBOOK_FIXTURES=1
 * writes them again). Then one or more inputs are changed in memory and the
 * figure worked out again; LibreOffice opens a copy with those cells changed,
 * works every formula out and saves it, and the figure there is compared. The
 * file IncarnaMind read stays byte for byte as it was. Without LibreOffice it
 * only works the what-ifs out, unless INCARNAMIND_EXCEL_REQUIRE_LIBREOFFICE=1
 * makes that a failure.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { expect, test } from "vitest";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { openPackage, writeZip, type ZipWriteEntry } from "../../src/core/documents/formats/zip";
import { cellIndex, workbookModel } from "../../src/core/workbooks/model";
import {
  placeKey,
  recalculate,
  sameValue,
  WorkbookEngine,
} from "../../src/core/workbooks/recalculate";
import {
  blankCellsWorkbook,
  dcfWorkbook,
  floatEqualityWorkbook,
  largeWorkbook,
  lboWorkbook,
  refParts,
  threeStatementWorkbook,
  type WorkbookBuilder,
} from "../../tests/helpers/financeWorkbooks";
import { whatIf } from "../../tests/helpers/workbookTrace";
import { convertFile, findLibreOffice } from "../word/libreoffice";

const REQUIRED = process.env.INCARNAMIND_EXCEL_REQUIRE_LIBREOFFICE === "1";

interface Case {
  name: string;
  book: () => WorkbookBuilder;
  figure: string;
  changes: { input: string; value: number }[];
}

const CASES: Case[] = [
  {
    name: "DCF: 2027 EBITDA, growth 3%",
    book: dcfWorkbook,
    figure: "DCF!E5",
    changes: [{ input: "Assumptions!B4", value: 0.03 }],
  },
  {
    name: "DCF: value per share, WACC 10%",
    book: dcfWorkbook,
    figure: "DCF!B21",
    changes: [{ input: "Assumptions!B10", value: 0.1 }],
  },
  {
    name: "DCF: value per share, WACC 8% and margin 25% at once",
    book: dcfWorkbook,
    figure: "DCF!B21",
    changes: [
      { input: "Assumptions!B10", value: 0.08 },
      { input: "Assumptions!B5", value: 0.25 },
    ],
  },
  {
    name: "DCF: NPV of free cash flow, margin 25%",
    book: dcfWorkbook,
    figure: "DCF!B22",
    changes: [{ input: "Assumptions!B5", value: 0.25 }],
  },
  {
    name: "DCF: 2027 EBITDA, growth 3% and margin 25% at once",
    book: dcfWorkbook,
    figure: "DCF!E5",
    changes: [
      { input: "Assumptions!B4", value: 0.03 },
      { input: "Assumptions!B5", value: 0.25 },
    ],
  },
  {
    name: "LBO: IRR, exit at 9.5x",
    book: lboWorkbook,
    figure: "LBO!B32",
    changes: [{ input: "LBO!B8", value: 9.5 }],
  },
  {
    name: "LBO: IRR, exit at 9.5x and EBITDA growth 4% at once",
    book: lboWorkbook,
    figure: "LBO!B32",
    changes: [
      { input: "LBO!B8", value: 9.5 },
      { input: "LBO!B7", value: 0.04 },
    ],
  },
  {
    name: "LBO: XIRR, EBITDA growth 4%",
    book: lboWorkbook,
    figure: "LBO!B33",
    changes: [{ input: "LBO!B7", value: 0.04 }],
  },
  {
    name: "LBO: term loan payment, rate 7%",
    book: lboWorkbook,
    figure: "LBO!B34",
    changes: [{ input: "LBO!B6", value: 0.07 }],
  },
  {
    name: "Three statements: 2027 cash, 2026 growth 10%",
    book: threeStatementWorkbook,
    figure: "BS!E3",
    changes: [{ input: "Inputs!C2", value: 0.1 }],
  },
  {
    name: "Three statements: 2027 cash, 2026 growth 10% and tax 25% at once",
    book: threeStatementWorkbook,
    figure: "BS!E3",
    changes: [
      { input: "Inputs!C2", value: 0.1 },
      { input: "Inputs!B8", value: 0.25 },
    ],
  },
  {
    name: "Three statements: 2027 net income, tax 25%",
    book: threeStatementWorkbook,
    figure: "IS!E13",
    changes: [{ input: "Inputs!B8", value: 0.25 }],
  },
  {
    name: "Three statements: balance check, capex 90",
    book: threeStatementWorkbook,
    figure: "BS!E10",
    changes: [{ input: "Inputs!B10", value: 90 }],
  },
  {
    name: "12,120 formulas: last month's total, product 1 growth 0.2%",
    book: () => largeWorkbook(),
    figure: "Model!DQ102",
    changes: [{ input: "Drivers!B2", value: 0.002 }],
  },
  {
    name: "12,120 formulas: last month's total, products 1 and 2 growth changed at once",
    book: () => largeWorkbook(),
    figure: "Model!DQ102",
    changes: [
      { input: "Drivers!B2", value: 0.002 },
      { input: "Drivers!B3", value: 0.0015 },
    ],
  },
  {
    name: "Blanks that count: SUMPRODUCT over a mostly blank range, B1 0 to 5",
    book: blankCellsWorkbook,
    figure: "F!A1",
    changes: [{ input: "S!B1", value: 5 }],
  },
  {
    name: "0.1 + 0.2 = 0.3 compared as Excel does, A2 0.25 to 0.2",
    book: floatEqualityWorkbook,
    figure: "Check!B1",
    changes: [{ input: "Check!A2", value: 0.2 }],
  },
];

function place(written: string): { sheet: string; row: number; column: number } {
  const [sheet, ref] = written.split("!") as [string, string];
  const { row, column } = refParts(ref);
  return { sheet, row, column };
}

/**
 * A copy of the workbook with the cells' values changed and every formula's saved result taken
 * out, so LibreOffice works each one out itself whatever its recalculation setting.
 */
async function changedCopy(
  bytes: Uint8Array,
  book: WorkbookBuilder,
  changes: readonly { input: string; value: number }[],
) {
  const partOf = (input: string) => {
    const { sheet } = place(input);
    return `xl/worksheets/sheet${book.sheets.findIndex((each) => each.name === sheet) + 1}.xml`;
  };
  const zip = openPackage(bytes);
  const changed = new Map<string, string>();
  for (const name of zip.names()) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
    let xml = (await zip.readText(name)) ?? "";
    for (const change of changes) {
      if (partOf(change.input) !== name) continue;
      const ref = change.input.split("!")[1] as string;
      const cell = new RegExp(`<c r="${ref}"([^>]*)><v>[^<]*</v></c>`);
      if (!cell.test(xml)) throw new Error(`No value in ${change.input}.`);
      xml = xml.replace(cell, `<c r="${ref}"$1><v>${change.value}</v></c>`);
    }
    changed.set(name, xml.replace(/(<f[^>]*\/>|<f[^>]*>[^<]*<\/f>)<v>[^<]*<\/v>/g, "$1"));
  }
  changed.set(
    "xl/workbook.xml",
    ((await zip.readText("xl/workbook.xml")) ?? "").replace(
      "<calcPr ",
      '<calcPr fullCalcOnLoad="1" ',
    ),
  );
  const entries: ZipWriteEntry[] = zip.names().flatMap((name): ZipWriteEntry[] => {
    const data = changed.get(name);
    const raw = zip.raw(name);
    if (data !== undefined) return [{ name, data }];
    return raw ? [{ name, raw }] : [];
  });
  const copy = join(await mkdtemp(join(tmpdir(), "incarnamind-what-if-")), "changed.xlsx");
  await writeFile(copy, writeZip(entries, deflateRawSync));
  return copy;
}

/** The value a workbook saved in a cell, as IncarnaMind reads it. */
async function savedValue(bytes: Uint8Array, written: string): Promise<unknown> {
  const { units } = await extractXlsx(bytes);
  const model = workbookModel("libreoffice", "copy", units);
  const { sheet, row, column } = place(written);
  return model?.byName.get(sheet.toUpperCase())?.cells.get(cellIndex(row, column))?.saved;
}

const close = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1);

/** The workbook saved with no results and worked out by LibreOffice, as it saves it. */
async function libreOfficeWorkbook(soffice: string, book: WorkbookBuilder): Promise<Uint8Array> {
  const file = join(await mkdtemp(join(tmpdir(), "incarnamind-lo-")), "model.xlsx");
  await writeFile(file, book.xlsx({ withoutResults: true, recalculateOnOpen: true }));
  const made = await convertFile(soffice, file, "xlsx", ".xlsx");
  if (!made.data) throw new Error(`LibreOffice saved nothing: ${made.problem}`);
  return new Uint8Array(made.data);
}

/** Each formula cell's saved value, by sheet and cell. */
async function formulaValues(bytes: Uint8Array): Promise<Map<string, unknown>> {
  const model = workbookModel("model", "version", (await extractXlsx(bytes)).units);
  if (!model) throw new Error("No formulas were kept.");
  const values = new Map<string, unknown>();
  for (const sheet of model.sheets)
    for (const cell of sheet.cells.values())
      if (cell.formula !== null) values.set(`${sheet.name}!${cell.row},${cell.column}`, cell.saved);
  return values;
}

const FIXTURES = join(import.meta.dirname, "../../tests/fixtures/workbooks");

test.each([
  ["dcf", dcfWorkbook],
  ["lbo", lboWorkbook],
  ["three-statements", threeStatementWorkbook],
  ["12,120 formulas", () => largeWorkbook()],
] as const)(
  "%s: every formula gives the value LibreOffice works out, and the fixture is LibreOffice's",
  async (name, build) => {
    const soffice = findLibreOffice();
    if (!soffice && REQUIRED) throw new Error("LibreOffice isn't installed (INCARNAMIND_SOFFICE).");
    if (!soffice) return;
    const bytes = await libreOfficeWorkbook(soffice, build());
    const model = workbookModel("model", "version", (await extractXlsx(bytes)).units);
    if (!model) throw new Error("No formulas were kept.");
    const engine = new WorkbookEngine(model);
    const keys = model.sheets.flatMap((sheet) =>
      [...sheet.cells.values()]
        .filter((cell) => cell.formula !== null)
        .map((cell) => placeKey(sheet, cell.row, cell.column)),
    );
    const run = await recalculate(engine, keys);
    const matched = [...run.results.values()].filter((result) => result.problem === null).length;
    console.log(`${name}: ${matched} of ${keys.length} formulas give the value LibreOffice saved`);
    expect(matched).toBe(keys.length);
    if (name.includes(",")) return;
    const fixture = join(FIXTURES, `${name}.xlsx`);
    if (process.env.INCARNAMIND_WRITE_WORKBOOK_FIXTURES === "1") {
      await mkdir(FIXTURES, { recursive: true });
      await writeFile(fixture, bytes);
    }
    const committed = await formulaValues(new Uint8Array(await readFile(fixture)));
    const fresh = await formulaValues(bytes);
    expect([...committed.keys()]).toEqual([...fresh.keys()]);
    for (const [cell, value] of fresh) {
      expect(sameValue(committed.get(cell) as never, value as never), cell).toBe(true);
    }
  },
);

test.each(CASES)(
  "$name: IncarnaMind's what-if equals LibreOffice recalculating it",
  async (each) => {
    const soffice = findLibreOffice();
    if (!soffice && REQUIRED) throw new Error("LibreOffice isn't installed (INCARNAMIND_SOFFICE).");
    const book = each.book();
    // With LibreOffice, the User's file is one LibreOffice worked out: no saved value comes from here.
    const bytes = soffice ? await libreOfficeWorkbook(soffice, book) : new Uint8Array(book.xlsx());
    const file = join(await mkdtemp(join(tmpdir(), "incarnamind-model-")), "model.xlsx");
    await writeFile(file, bytes);
    const before = createHash("sha256")
      .update(await readFile(file))
      .digest("hex");

    const { units } = await extractXlsx(new Uint8Array(await readFile(file)));
    const model = workbookModel("model", "version", units);
    if (!model) throw new Error("No formulas were kept.");
    const engine = new WorkbookEngine(model);
    const key = (written: string) => {
      const { sheet, row, column } = place(written);
      const found = model.byName.get(sheet.toUpperCase());
      if (!found) throw new Error(`No sheet ${sheet}`);
      return placeKey(found, row, column);
    };
    let longest = 0;
    let last = performance.now();
    const lag = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }, 1);
    const outcome = await whatIf(
      engine,
      key(each.figure),
      each.changes.map((change) => ({ input: key(change.input), value: change.value })),
    );
    clearInterval(lag);
    if (!outcome.ok) throw new Error(`Refused: ${JSON.stringify(outcome.why)}`);
    console.log(
      `${each.name}: ${outcome.before} → ${outcome.after}; ${outcome.formulaCells} formulas in ${outcome.ms.toFixed(1)} ms, the longest stretch without giving way ${longest.toFixed(1)} ms`,
    );
    expect(
      createHash("sha256")
        .update(await readFile(file))
        .digest("hex"),
    ).toBe(before);

    if (!soffice) return;
    const recalculated = await convertFile(
      soffice,
      await changedCopy(bytes, book, each.changes),
      "xlsx",
      ".xlsx",
    );
    expect(recalculated.opened, recalculated.problem).toBe(true);
    const libreOffice = await savedValue(
      new Uint8Array(recalculated.data ?? Buffer.alloc(0)),
      each.figure,
    );
    console.log(`  LibreOffice: ${String(libreOffice)}`);
    expect(typeof libreOffice).toBe("number");
    expect(close(outcome.after, libreOffice as number)).toBe(true);
    // Unchanged, LibreOffice works the figure out to what IncarnaMind worked it out to.
    const base = await savedValue(bytes, each.figure);
    console.log(`  LibreOffice unchanged: ${String(base)}`);
    expect(close(outcome.before, base as number)).toBe(true);
  },
);

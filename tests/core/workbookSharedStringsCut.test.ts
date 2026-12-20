/**
 * A workbook whose string table was cut short (#3963): every sheet is still read, each up to the
 * row with a cell whose words were lost, which is named as not read whole rather than read blank,
 * in English and Chinese; and no formula with no saved result is worked out.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { shownSheetRows } from "../../src/core/analysis/ranges";
import { cellIndex } from "../../src/core/documents/formats/sheetLayout";
import { extractXlsx, readWorkbook } from "../../src/core/documents/formats/xlsx";
import { unreadPartsOf, watchedChunks } from "../../src/core/documents/formats/xlsxRows";
import { xlsxPackage } from "../helpers/office";
import { withoutResults, withParts } from "../helpers/workbookParts";

const FIXTURES = join(import.meta.dirname, "../fixtures");

test.each([
  "formats/Regional Revenue.xlsx",
  "comparisons/Cedar Q3 2026 final.xlsx",
  "comparisons/雪松控股2026年三季度终稿.xlsx",
])("%s with its string table cut inside the last string reads every sheet", async (path) => {
  const bytes = readFileSync(join(FIXTURES, path));
  const whole = await extractXlsx(bytes);
  const cut = await extractXlsx(
    withParts(bytes, {
      "xl/sharedStrings.xml": (xml) => xml.slice(0, xml.lastIndexOf("</si>") - 1),
    }),
  );
  expect(cut.workbook.sheets.map((sheet) => sheet.name)).toEqual(
    whole.workbook.sheets.map((sheet) => sheet.name),
  );
  // The sheet whose cell lost its words is read up to that row and named as not read whole.
  expect(unreadPartsOf(cut.workbook)?.damagedSheets?.length).toBeGreaterThan(0);
  for (const sheet of cut.workbook.sheets) {
    const read = shownSheetRows(cut.units, sheet.name);
    const all = shownSheetRows(whole.units, sheet.name);
    for (const [row, { shown }] of read)
      expect(shown, `${sheet.name} row ${row}`).toEqual(all.get(row)?.shown);
  }
  const firstText = whole.units[0]?.text.split("\n")[0] ?? "";
  expect(firstText).not.toBe("");
  expect(cut.units[0]?.text).toContain(firstText.split("\t")[0]);
});

test.each([
  ["inside its last string", (xml: string) => xml.slice(0, xml.lastIndexOf("</si>") - 1)],
  ["between two strings", (xml: string) => xml.slice(0, xml.lastIndexOf("<si>"))],
])(
  "with its string table cut %s, no formula with no saved result is worked out",
  async (_, cut) => {
    const bytes = withParts(readFileSync(join(FIXTURES, "formats/Regional Revenue.xlsx")), {
      "xl/worksheets/sheet1.xml": withoutResults,
    });
    const whole = await extractXlsx(bytes);
    const unsaved = whole.units.flatMap((unit) => Object.keys(unit.label?.worked ?? {}));
    expect(unsaved.length).toBeGreaterThan(0);
    const read = await extractXlsx(withParts(bytes, { "xl/sharedStrings.xml": cut }));
    expect(read.units.flatMap((unit) => Object.keys(unit.label?.worked ?? {}))).toEqual([]);
    const notWorked = read.units.flatMap((unit) => unit.label?.notWorked ?? []);
    expect(notWorked.length).toBeGreaterThan(0);
    for (const ref of notWorked) expect(unsaved).toContain(ref);
  },
);

test("a self-closing empty string table or trailing comment still works out formulas", async () => {
  const base = xlsxPackage({
    sharedStrings: [],
    sheets: [
      {
        name: "Totals",
        xml: '<sheetData><row r="1"><c r="A1"><v>10</v></c><c r="B1"><f>A1*2</f></c></row></sheetData>',
      },
    ],
  });
  for (const xml of [
    '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="0" uniqueCount="0"/>',
    `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="0" uniqueCount="0"></sst><!-- end -->${" ".repeat(80)}`,
  ]) {
    const read = await extractXlsx(withParts(base, { "xl/sharedStrings.xml": () => xml }));
    expect(read.workbook.stringsCut).toBeUndefined();
    expect(read.units[0]?.label?.worked?.B1).toBe("20");
  }
});

test("a blank t='s' cell without a shared strings table does not mark the sheet damaged", async () => {
  const bytes = xlsxPackage({
    sheets: [
      {
        name: "Totals",
        xml: '<sheetData><row r="1"><c r="A1" t="s"/><c r="B1"><v>5</v></c><c r="C1"><f>B1+1</f></c></row></sheetData>',
      },
    ],
  });
  const read = await extractXlsx(bytes);
  expect(unreadPartsOf(read.workbook)?.damagedSheets).toBeUndefined();
  expect(read.units[0]?.label?.worked?.C1).toBe("6");
});

test("an unsaved t='s' formula or blank t='s' cell with shared strings is not damaged or mapped to shared[0]", async () => {
  const bytes = xlsxPackage({
    sharedStrings: ["<si><t>FirstString</t></si>"],
    sheets: [
      {
        name: "Totals",
        xml: '<sheetData><row r="1"><c r="A1" t="s"/><c r="B1"><v>5</v></c><c r="C1" t="s"><f>IF(B1&gt;0,"Yes","No")</f></c><c r="D1" t="s"><v>0</v></c></row></sheetData>',
      },
    ],
  });
  const read = await extractXlsx(bytes);
  expect(unreadPartsOf(read.workbook)?.damagedSheets).toBeUndefined();
  expect(read.units[0]?.text).toBe("5\t\tFirstString");
  expect(read.units[0]?.label?.worked?.C1).toBe("Yes");
  const laid = await readWorkbook(bytes, undefined, {});
  expect(laid.sheets[0]?.layout?.noValue.has(cellIndex(1, 2))).toBe(true);
});

async function drainWatched(chunks: readonly string[], root = "worksheet"): Promise<boolean> {
  const watched = watchedChunks(
    (async function* () {
      for (const chunk of chunks) yield chunk;
    })(),
    root,
  );
  for await (const _ of watched.chunks) {
    // consume
  }
  return watched.whole();
}

test("watchedChunks trims a large whitespace run before XML in linear time", async () => {
  const started = performance.now();
  const whole = await drainWatched([`${" ".repeat(100_000)}<worksheet></worksheet>`]);
  const crossChunk = await drainWatched(
    ['<sst count="0"/>', " ".repeat(50_000), " ".repeat(50_000)],
    "sst",
  );
  const elapsed = performance.now() - started;
  expect(whole).toBe(true);
  expect(crossChunk).toBe(true);
  expect(elapsed).toBeLessThan(1_000);
});

test("watchedChunks handles repeated trailing comments and an unfinished comment in linear time", async () => {
  const started = performance.now();
  const unfinishedSmall = await drainWatched([`</worksheet>${"<!--x-->".repeat(26)}<!--`]);
  const unfinishedLarge = await drainWatched([`</worksheet>${"<!--x-->".repeat(12_500)}<!--`]);
  const validComments = await drainWatched([`</worksheet>${"<!--x-->".repeat(10)}   `]);
  const elapsed = performance.now() - started;
  expect(unfinishedSmall).toBe(false);
  expect(unfinishedLarge).toBe(false);
  expect(validComments).toBe(true);
  expect(elapsed).toBeLessThan(1_000);
});

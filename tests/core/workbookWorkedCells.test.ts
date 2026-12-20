/**
 * Formulas a script wrote with no saved result (#3963), as an Analysis and an agent are given
 * them: a worked-out number as the number it is, whatever its format shows; a formula in a row
 * that holds nothing else, or past the columns that hold anything, given like any other; and one
 * over a hidden sheet cut short not worked out.
 */
import { expect, test } from "vitest";
import { formatDocumentUnitsText } from "../../src/core/agents/conversationFilesFormat";
import { findQuoteOnceInWindows } from "../../src/core/agents/reportFileQuoteMatch";
import { sheetRows } from "../../src/core/analysis/ranges";
import { quoteAsIn } from "../../src/core/answers/quoteAsIn";
import { sheetRowsGivenOut } from "../../src/core/answers/wideRows";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { laidOut } from "../../src/core/documents/passages";
import { joinUnits, numbersIn } from "../../src/shared/locations";
import { runSteps } from "../../src/shared/quoteWindows";
import type { UnitText } from "../../src/shared/units";
import { xlsxPackage } from "../helpers/office";
import { withParts } from "../helpers/workbookParts";

const text = (ref: string, value: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
const number = (ref: string, value: number, style = 0) =>
  `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
const formula = (ref: string, written: string, style = 0) =>
  `<c r="${ref}" s="${style}"><f>${written}</f></c>`;
const row = (at: number, ...cells: string[]) => `<row r="${at}">${cells.join("")}</row>`;
const sheetData = (...rows: string[]) => `<sheetData>${rows.join("")}</sheetData>`;

/** Millions shown as "1", a percent and a date: styles 1, 2 and 3. */
const STYLES =
  '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0,,"/></numFmts>' +
  '<cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="9"/><xf numFmtId="14"/></cellXfs>';

const ofSheet = (units: readonly UnitText[], sheet: string) =>
  units.filter((unit) => unit.label?.sheet === sheet);

test("a worked-out number reaches an Analysis as the number it is, as a saved one does", async () => {
  const bytes = xlsxPackage({
    styles: STYLES,
    sheets: [
      {
        name: "Budget",
        xml: sheetData(
          row(1, text("A1", "Item"), text("B1", "Amount")),
          row(2, text("A2", "Grant"), formula("B2", "1000000", 1)),
          row(3, text("A3", "Saved"), number("B3", 2000000, 1)),
          row(4, text("A4", "Rate"), formula("B4", "1/4", 2)),
          row(5, text("A5", "Saved rate"), number("B5", 0.5, 2)),
          row(6, text("A6", "Due"), formula("B6", "DATE(2025,1,31)", 3)),
          row(7, text("A7", "Saved due"), number("B7", 45688, 3)),
        ),
      },
    ],
  });
  const { units } = await extractXlsx(bytes);
  const rows = sheetRows(units, "Budget");
  expect(rows.get(2)?.[1]).toBe(1_000_000);
  expect(rows.get(3)?.[1]).toBe(2_000_000);
  expect(rows.get(4)?.[1]).toBe(0.25);
  expect(rows.get(5)?.[1]).toBe(0.5);
  expect(rows.get(6)?.[1]).toBe(rows.get(7)?.[1]);
  // The shown text stays as the sheet shows it.
  expect(formatDocumentUnitsText(units)).toContain("Grant\t1\n");
});

test.each([
  {
    name: "English",
    words: { name: "Name", ann: "Ann", bo: "Bo", score: "Score" },
  },
  {
    name: "Chinese",
    words: { name: "姓名", ann: "安", bo: "博", score: "得分" },
  },
])("formulas no line shows are given to an Analysis and to an agent ($name)", async ({ words }) => {
  // Column A and row 5 hold only formulas, and column D only a formula past the last stored one.
  const bytes = xlsxPackage({
    sheets: [
      {
        name: "Scores",
        xml: sheetData(
          row(1, text("B1", words.name), text("C1", words.score)),
          row(
            2,
            formula("A2", "C2/10"),
            text("B2", words.ann),
            number("C2", 90),
            formula("D2", "C2*2"),
          ),
          row(3, formula("A3", "C3/10"), text("B3", words.bo), number("C3", 80)),
          row(5, formula("C5", "SUM(C2:C3)")),
        ),
      },
    ],
  });
  const { units } = await extractXlsx(bytes);
  const rows = sheetRows(units, "Scores");
  expect(rows.get(2)).toEqual([9, words.ann, 90, 180]);
  expect(rows.get(3)?.[0]).toBe(8);
  expect(rows.get(5)?.[2]).toBe(170);

  const listed = "in cells the rows below don't show: A2 = 9; A3 = 8; C5 = 170]";
  const copy = formatDocumentUnitsText(units);
  expect(copy).toContain("[IncarnaMind worked out 4 formula results the file didn't save; ");
  expect(copy).toContain(listed);
  expect(copy).toContain(`${words.ann}\t90\t180`);
  const sheet = ofSheet(units, "Scores");
  const passage = laidOut(sheet);
  const given = sheetRowsGivenOut(passage, passage, sheet, 0);
  expect(given.split("\n")[0]).toContain(listed);
  expect(given).toContain(`${words.ann}\t90\t180`);
});

test("a formula over a hidden sheet cut short isn't worked out from the rows read", async () => {
  const rates = sheetData(...[1, 2, 3, 4, 5].map((at) => row(at, number(`A${at}`, at))));
  const bytes = withParts(
    xlsxPackage({
      sheets: [
        {
          name: "Totals",
          xml: sheetData(
            row(1, text("A1", "Total"), formula("B1", "SUM(Rates!A1:A5)")),
            row(2, text("A2", "First two"), formula("B2", "SUM(Rates!A1:A2)")),
          ),
        },
        { name: "Rates", xml: rates, state: "hidden" },
      ],
    }),
    { "xl/worksheets/sheet2.xml": (xml) => xml.slice(0, xml.indexOf('<row r="3"')) },
  );
  const { units } = await extractXlsx(bytes);
  const label = units.find((unit) => unit.label?.formulas?.B1 !== undefined)?.label;
  expect(label?.worked?.B1).toBeUndefined();
  expect(label?.notWorked).toContain("B1");
  expect(label?.worked?.B2).toBe("3");
  expect(sheetRows(units, "Totals").get(1)?.[1]).toBe("[no saved value]");
});

test("an uncited continuation starting on whitespace keeps worked values in their columns", async () => {
  const bytes = xlsxPackage({
    sheets: [
      {
        name: "Grid",
        xml: sheetData(
          row(
            1,
            text("A1", "Foo"),
            formula("B1", "2"),
            text("C1", "Bar"),
            formula("D1", "4"),
            text("E1", "Baz"),
          ),
        ),
      },
    ],
  });
  const { units } = await extractXlsx(bytes);
  const sheet = ofSheet(units, "Grid");
  const passage = laidOut(sheet);
  const start = passage.indexOf("\t");
  const given = sheetRowsGivenOut(passage.slice(start), passage, sheet, start);
  expect(given.split("\n")[1]).toBe("\t2\tBar\t4\tBaz");
});

test("a hidden sheet holding only unsaved formulas still feeds visible formulas, up to any cut", async () => {
  const bytes = withParts(
    xlsxPackage({
      sheets: [
        {
          name: "Totals",
          xml: sheetData(
            row(1, text("A1", "Total"), formula("B1", "Calc!A1*10")),
            row(2, text("A2", "Past cut"), formula("B2", "SUM(Calc!A1:A5)")),
          ),
        },
        {
          name: "Calc",
          xml: sheetData(row(1, formula("A1", "2+3")), row(2, formula("A2", "4+5"))),
          state: "hidden",
        },
      ],
    }),
    { "xl/worksheets/sheet2.xml": (xml) => xml.slice(0, xml.indexOf('<row r="2"')) },
  );
  const { units } = await extractXlsx(bytes);
  const label = units.find((unit) => unit.label?.formulas?.B1 !== undefined)?.label;
  expect(label?.worked?.B1).toBe("50");
  expect(label?.workedFrom?.B1).toEqual(["Calc"]);
  expect(label?.worked?.B2).toBeUndefined();
  expect(label?.notWorked).toContain("B2");
});

test("decoded and unlabelled quotes with worked-out values are found as stored", async () => {
  const bytes = xlsxPackage({
    sheets: [
      {
        name: "Notes",
        xml: sheetData(row(1, text("A1", "&lt;passage&gt;"), formula("B1", "20"))),
      },
    ],
  });
  const { units } = await extractXlsx(bytes);
  const pages = units.map((unit) => ({ ...unit, page: unit.page ?? 1 }));
  expect(quoteAsIn(pages, "&lt;passage>\t20", { lostLigatures: false })).toBe("<passage>");
  const joined = joinUnits(pages);
  const found = runSteps(
    findQuoteOnceInWindows(
      joined.text,
      "&lt;passage>\t20",
      { lostLigatures: false, numbers: numbersIn(pages) },
      [],
      pages,
    ),
  );
  expect(found?.quote).toBe("<passage>");

  const wideUnit: UnitText & { page: number } = {
    page: 2,
    kind: "rows",
    text: "Item\tAmount\nTotal\t",
    label: {
      sheet: "Wide",
      from: 2,
      to: 2,
      rows: [1, 2],
      column: 0,
      header: true,
      worked: { B2: "20" },
    },
  };
  expect(quoteAsIn([wideUnit], "[Item] Total [Amount] 20", { lostLigatures: false })).toBe("Total");
});

test("stripping worked-out values never cites an earlier row with the same label", async () => {
  const bytes = xlsxPackage({
    sheets: [
      {
        name: "PL",
        xml: sheetData(
          row(1, text("A1", "Item"), text("B1", "Amount")),
          row(2, text("A2", "Sales"), number("B2", 100)),
          row(3, text("A3", "Total"), formula("B3", "B2")),
          row(4, text("A4", "Other"), number("B4", 500)),
          row(5, text("A5", "Total"), formula("B5", "B4")),
        ),
      },
    ],
  });
  const { units } = await extractXlsx(bytes);
  const pages = units.map((unit) => ({ ...unit, page: unit.page ?? 1 }));
  expect(quoteAsIn(pages, "Total\t500", { lostLigatures: false })).toBe("Total\t500");
  expect(quoteAsIn(pages, "Other\t500\nTotal\t500", { lostLigatures: false })).toBe(
    "Other\t500\nTotal",
  );
  expect(quoteAsIn(pages, "Total\t100", { lostLigatures: false })).toBe("Total");

  const joined = joinUnits(pages);
  const opts = { lostLigatures: false, numbers: numbersIn(pages) };
  expect(runSteps(findQuoteOnceInWindows(joined.text, "Total\t500", opts, [], pages))).toBeNull();
  expect(
    runSteps(findQuoteOnceInWindows(joined.text, "Other\t500\nTotal\t500", opts, [], pages))?.quote,
  ).toBe("Other\t500\nTotal");
  expect(runSteps(findQuoteOnceInWindows(joined.text, "Total\t100", opts, [], pages))?.quote).toBe(
    "Total",
  );
});

test("multi-part ellipsis quote with a repeated label in part 1 does not resolve to the earlier row", async () => {
  const bytes = xlsxPackage({
    sheets: [
      {
        name: "Summary",
        xml: sheetData(
          row(1, text("A1", "Item"), text("B1", "Amount")),
          row(2, text("A2", "Grand Total Summary"), formula("B2", "100")),
          row(3, text("A3", "Middle Row"), number("B3", 200)),
          row(4, text("A4", "Grand Total Summary"), formula("B4", "500")),
          row(5, text("A5", "South Harbour Final"), number("B5", 900)),
        ),
      },
    ],
  });
  const { units } = await extractXlsx(bytes);
  const pages = units.map((unit) => ({ ...unit, page: unit.page ?? 1 }));
  const quote = "Grand Total Summary\t500 … South Harbour Final\t900";
  expect(quoteAsIn(pages, quote, { lostLigatures: false })).toBe(quote);
  const joined = joinUnits(pages);
  expect(
    runSteps(
      findQuoteOnceInWindows(
        joined.text,
        quote,
        { lostLigatures: false, numbers: numbersIn(pages) },
        [],
        pages,
      ),
    ),
  ).toBeNull();
});

test("ellipsis quotes with worked-out values keep the ellipsis and reject worked-only parts", async () => {
  const bytes = xlsxPackage({
    sheets: [
      {
        name: "Summary",
        xml: sheetData(
          row(1, text("A1", "Line"), text("B1", "Q1"), text("C1", "Q2")),
          row(2, text("A2", "North Harbour"), number("B2", 100), formula("C2", "B2*2")),
          row(3, text("A3", "Confidential Adjustment"), number("B3", -50)),
          row(4, text("A4", "South Harbour"), number("B4", 500), formula("C4", "B4*2")),
          row(5, formula("B5", "50000"), formula("C5", "60000")),
        ),
      },
    ],
  });
  const { units } = await extractXlsx(bytes);
  const pages = units.map((unit) => ({ ...unit, page: unit.page ?? 1 }));
  const kept = quoteAsIn(pages, "North Harbour\t100\t200 … South Harbour\t500\t1000", {
    lostLigatures: false,
  });
  expect(kept).toBe("North Harbour\t100 … South Harbour\t500");
  expect(kept).not.toContain("Confidential Adjustment");

  const halfWorked = "North Harbour\t100\t200 … 50000\t60000";
  expect(quoteAsIn(pages, halfWorked, { lostLigatures: false })).toBe(halfWorked);
  const joined = joinUnits(pages);
  const resolved = runSteps(
    findQuoteOnceInWindows(
      joined.text,
      halfWorked,
      { lostLigatures: false, numbers: numbersIn(pages) },
      [],
      pages,
    ),
  );
  expect(resolved).toBeNull();
});

test("brackets split across cells do not shift worked-out columns", async () => {
  const bytes = xlsxPackage({
    sheets: [
      {
        name: "Draft",
        xml: sheetData(
          row(1, text("A1", "Tag"), text("B1", "Val"), text("C1", "Label"), text("D1", "Net")),
          row(
            2,
            text("A2", "[Draft"),
            formula("B2", "100"),
            text("C2", "v2] Revenue"),
            formula("D2", "200"),
          ),
        ),
      },
    ],
  });
  const { units } = await extractXlsx(bytes);
  const sheet = ofSheet(units, "Draft");
  const passage = laidOut(sheet);
  const given = sheetRowsGivenOut(passage, passage, sheet, 0);
  expect(given).toContain("[Draft\t100\tv2] Revenue\t200");
});

test("wide-row continuation starting on a blank worked-out cell keeps its column labels", () => {
  const wideUnit: UnitText = {
    page: 1,
    kind: "rows",
    text: "Item\tJan\tFeb\tMar\nRow2\t\t200\t300",
    label: {
      sheet: "Wide",
      from: 2,
      to: 2,
      rows: [1, 2],
      column: 0,
      header: true,
      worked: { B2: "100" },
    },
  };
  const passage = laidOut([wideUnit]);
  const start = passage.indexOf("\t\t200") + 1;
  const given = sheetRowsGivenOut(passage.slice(start), passage, [wideUnit], start);
  expect(given.split("\n")[1]).toBe("[Jan] 100 [Feb] 200 [Mar] 300");
});

test("a worked-out cell in a trimmed leading blank of row 1 still appears in workedValuesIn", async () => {
  const bytes = xlsxPackage({
    sheets: [
      {
        name: "Lead",
        xml: sheetData(
          row(1, formula("A1", "7"), text("B1", "Header")),
          row(2, text("A2", "Row"), number("B2", 10)),
        ),
      },
    ],
  });
  const { units } = await extractXlsx(bytes);
  const sheet = ofSheet(units, "Lead");
  const passage = laidOut(sheet);
  const given = sheetRowsGivenOut(passage, passage, sheet, 0);
  expect(given.split("\n")[0]).toContain("A1 = 7");
});

test("a formula-only hidden sheet still feeds visible formulas when hidden sheets are read", async () => {
  const bytes = xlsxPackage({
    sheets: [
      {
        name: "Totals",
        xml: sheetData(row(1, text("A1", "Total"), formula("B1", "Calc!A1*10"))),
      },
      {
        name: "Calc",
        xml: sheetData(row(1, formula("A1", "2+3"))),
        state: "hidden",
      },
    ],
  });
  const { units } = await extractXlsx(bytes, true);
  const label = units.find((unit) => unit.label?.formulas?.B1 !== undefined)?.label;
  expect(label?.worked?.B1).toBe("50");
});

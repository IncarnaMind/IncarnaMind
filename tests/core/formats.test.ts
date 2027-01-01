/**
 * Reading Word, PowerPoint, Excel and CSV files, and Markdown and plain text,
 * into Units (ADR-0011).
 *
 * The files in tests/fixtures/formats/ were written once by the generator of
 * the office-formats spike (branch prototype/office-formats,
 * prototype/office-formats/scripts/generate.ts, with docx 9.9.0, pptxgenjs
 * 4.0.1 and exceljs 4.4.0), with a footnote added to the .docx, and a merged
 * group heading and an empty third sheet added to the .xlsx. They are
 * committed, so nothing here depends on those libraries. Files the cases need
 * beyond them (huge sheets, broken files) are built here (tests/helpers/office.ts).
 */
import { readFileSync } from "node:fs";
import { truncate } from "node:fs/promises";
import { deflateRawSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { createIgnore } from "../../src/core/documents/files";
import { extractUnits } from "../../src/core/documents/formats";
import { extractCsv, parseCsv } from "../../src/core/documents/formats/csv";
import { extractDocx, MAX_SECTION_CHARS } from "../../src/core/documents/formats/docx";
import { ExtractionError } from "../../src/core/documents/formats/errors";
import { BLOCK_CHARACTERS, holdsFigure, MAX_ROWS } from "../../src/core/documents/formats/grid";
import { formatNumber } from "../../src/core/documents/formats/numberText";
import { extractPptx, imageDataUrl } from "../../src/core/documents/formats/pptx";
import { lineUnits, markdownUnits } from "../../src/core/documents/formats/text";
import { extractXlsx, readWorkbook } from "../../src/core/documents/formats/xlsx";
import {
  crc32,
  MAX_PACKAGE_BYTES,
  type RawEntry,
  writeZip,
} from "../../src/core/documents/formats/zip";
import { translate } from "../../src/shared/i18n";
import { formatLocation, joinUnits, locationOf } from "../../src/shared/locations";
import { anchorsOf, type TextUnit } from "../../src/shared/units";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { docxOf, encryptedOfficeFile, legacyOfficeFile, xlsxOf } from "../helpers/office";
import { paragraph, table, wordFile } from "../helpers/word";
import { buildZip } from "../helpers/zip";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../fixtures/formats/${name}`, import.meta.url)));

const DOCX = fixture("Coastal Flood Risk Review.docx");
const PPTX = fixture("Quarterly Research Update.pptx");
const XLSX = fixture("Regional Revenue.xlsx");
const CSV = fixture("Orders.csv");

const PRESENTATION_NS = "http://schemas.openxmlformats.org/presentationml/2006/main";
const RELATIONSHIPS_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

describe("Word", () => {
  test("is read by section, each labelled with its heading path, the title before the first heading", async () => {
    const { units, headings } = await extractDocx(DOCX);

    expect(units.map((unit) => unit.label)).toEqual([
      { path: [], beforeHeading: true },
      { path: ["1 Introduction"] },
      { path: ["1 Introduction", "1.1 Scope"] },
      {
        path: ["2 Results"],
        tables: [
          {
            headings: ["Estuary", "Sites", "Median rise (mm/yr)", "Risk"],
            rows: [
              ["Northern", "5", "4.1", "High"],
              ["Central", "4", "3.2", "Medium"],
              ["Southern", "3", "2.7", "Low"],
            ],
          },
        ],
      },
      { path: ["2 Results", "2.1 Sensitivity"] },
      { path: ["3 Discussion"] },
      { path: ["3 Discussion", "3.1 Limitations"] },
      { path: [], notes: true },
    ]);
    expect(units.map((unit) => unit.page)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(units.every((unit) => unit.kind === "section")).toBe(true);
    expect(units[0]?.text).toBe("Coastal Flood Risk Review");
    expect(headings.map((heading) => [heading.level, heading.text, heading.unit])).toEqual([
      [1, "1 Introduction", 2],
      [2, "1.1 Scope", 3],
      [1, "2 Results", 4],
      [2, "2.1 Sensitivity", 5],
      [1, "3 Discussion", 6],
      [2, "3.1 Limitations", 7],
    ]);
  });

  test("keeps a section's heading, its runs, list items and table rows, and puts footnotes last", async () => {
    const { units } = await extractDocx(DOCX);
    const [, introduction, scope, results, sensitivity, , , notes] = units;

    expect(introduction?.text.split("\n")[1]).toBe(
      "This review asks how much sea-level rise the estuary defences can absorb before the 1-in-200-year flood line moves inland.",
    );
    expect(scope?.text).toContain("Twelve tide gauges, 2004 to 2025.\nThree estuaries");
    expect(results?.text).toContain(
      "Estuary\tSites\tMedian rise (mm/yr)\tRisk\nNorthern\t5\t4.1\tHigh",
    );
    // The footnote's reference leaves no mark in the sentence; its text is the notes Unit.
    expect(sensitivity?.text).toContain(
      "halves the expected annual damage in the northern estuary. The central and southern",
    );
    expect(notes?.text).toBe("Damage figures are in 2025 pounds, discounted at 3.5 per cent.");
    // Each paragraph is anchored, for the viewer.
    expect(anchorsOf(sensitivity as never).map((anchor) => anchor.target)).toEqual([
      "p19",
      "p20",
      "p21",
      "p22",
      "p23",
    ]);
  });

  test("splits a section longer than about 6,000 characters into parts, at paragraph ends", async () => {
    const paragraph = "The barrier was raised. ".repeat(40).trim();
    const long = docxOf([
      { text: "Methods", heading: 1 },
      ...Array.from({ length: 20 }, () => ({ text: paragraph })),
      { text: "Results", heading: 1 },
      { text: "It worked." },
    ]);

    const units = await extractUnits("docx", long);

    // About 960 characters a paragraph: six fit in a part.
    expect(units.map((unit) => unit.label)).toEqual([
      { path: ["Methods"] },
      { path: ["Methods"], part: 2 },
      { path: ["Methods"], part: 3 },
      { path: ["Methods"], part: 4 },
      { path: ["Results"] },
    ]);
    expect(units.every((unit) => unit.text.length <= MAX_SECTION_CHARS)).toBe(true);
    expect(units[1]?.text.startsWith(paragraph)).toBe(true);
  });

  test("reads each comment into the section its mark is in, after the section's text, anchored and named with its author (#76)", async () => {
    const units = await extractUnits(
      "docx",
      docxOf([
        { text: "Methods", heading: 1 },
        {
          text: "Gauges were read at high water.",
          comment: { text: "Confirm the datum first.", author: "J. Moreau" },
        },
        { text: "Each gauge was calibrated." },
        { text: "Results", heading: 1 },
        { text: "The barrier held.", comment: { text: "Which year was this?" } },
        { text: "结论", heading: 1 },
        { text: "堤坝经受住了风暴。", comment: { text: "请补充2025年的数据。", author: "王丽华" } },
      ]),
    );

    expect(units.map((unit) => unit.text)).toEqual([
      "Methods\nGauges were read at high water.\nEach gauge was calibrated.\n\nConfirm the datum first.",
      "Results\nThe barrier held.\n\nWhich year was this?",
      "结论\n堤坝经受住了风暴。\n\n请补充2025年的数据。",
    ]);
    expect(units.map((unit) => unit.label)).toEqual([
      { path: ["Methods"], comments: [{ target: "comment0", author: "J. Moreau" }] },
      { path: ["Results"], comments: [{ target: "comment1", author: null }] },
      { path: ["结论"], comments: [{ target: "comment2", author: "王丽华" }] },
    ]);
    // The comment is anchored, for the viewer and the Citation's label; the paragraphs are as before.
    const [methods] = units as [TextUnit];
    expect(
      anchorsOf(methods).map((anchor) => [
        anchor.target,
        methods.text.slice(anchor.start, anchor.end),
      ]),
    ).toEqual([
      ["p1", "Methods"],
      ["p2", "Gauges were read at high water."],
      ["p3", "Each gauge was calibrated."],
      ["comment0", "Confirm the datum first."],
    ]);
  });

  test("reads a comment with only its range's start, or on a paragraph with no text, and leaves out one anchored nowhere it reads", async () => {
    const units = await extractUnits(
      "docx",
      docxOf([
        { text: "Methods", heading: 1 },
        { text: "Gauges were read.", comment: { text: "Started here.", mark: "start" } },
        { text: "", comment: { text: "On a picture.", author: "J. Moreau" } },
        { text: "Each gauge was calibrated." },
      ]),
    );

    expect(units.map((unit) => unit.text)).toEqual([
      "Methods\nGauges were read.\nEach gauge was calibrated.\n\nStarted here.\n\nOn a picture.",
    ]);
    expect(anchorsOf(units[0] as TextUnit).map((anchor) => anchor.target)).toEqual([
      "p1",
      "p2",
      "p3",
      "comment0",
      "comment1",
    ]);
  });

  // protects=#2365; fails_when=a scale stated only in a Word header or footer is lost, lands in the Unit's searchable text, or is given to a Unit of another Word section.
  test("keeps each Word section's header and footer beside its Units' text, the next section keeping the footer it doesn't replace", async () => {
    const units = await extractUnits(
      "docx",
      docxOf(
        [
          { text: "Group accounts", heading: 1 },
          { text: "Revenue 1,200" },
          {
            text: "Costs 300",
            endsSection: { header: "Holdings Ltd (£'000)", footer: "Confidential" },
          },
          { text: "子公司", heading: 1 },
          { text: "收入 1,200" },
        ],
        { header: "金额单位：万元" },
      ),
    );

    expect(units.map((unit) => [unit.text, unit.runningText])).toEqual([
      ["Group accounts\nRevenue 1,200\nCosts 300", "Holdings Ltd (£'000)\nConfidential"],
      ["子公司\n收入 1,200", "金额单位：万元\nConfidential"],
    ]);
    expect(
      (await extractUnits("docx", docxOf([{ text: "No header here." }])))[0],
    ).not.toHaveProperty("runningText");
  });

  // protects=#2365; fails_when=a Word file whose header, footer or relationships part is damaged can't be read at all, where its body could be read before headers were.
  test.each(["word/header1.xml", "word/_rels/document.xml.rels"])(
    "reads the body of a Word file whose %s is damaged, with no header",
    async (part) => {
      const units = await extractUnits(
        "docx",
        docxOf([{ text: "Revenue 1,200" }], { header: "Amounts in £'000", broken: [part] }),
      );

      expect(units.map((unit) => [unit.text, unit.runningText])).toEqual([
        ["Revenue 1,200", undefined],
      ]);
    },
  );

  test("reads the comment of a real Word file into its first section", async () => {
    const { units } = await extractDocx(fixture("Field Report.docx"));

    expect(units[0]?.label).toEqual({
      path: [],
      beforeHeading: true,
      comments: [{ target: "comment0", author: "J. Moreau" }],
    });
    expect(
      units[0]?.text.endsWith("open questions.\n\nConfirm with the hydrology team before release."),
    ).toBe(true);
    // Its other sections have none.
    expect(units.slice(1).some((unit) => unit.label?.comments)).toBe(false);
  });

  test("a table's row keeps every cell, a blank corner included, so it lines up with its headings (#2426)", async () => {
    const read = async (heading: string, rows: string[][]) => {
      const { units } = await extractDocx(
        wordFile({ body: `${paragraph(heading, { style: "Heading1" })}${table(rows)}` }),
      );
      return units[0];
    };

    const english = await read("Depot performance", [
      ["", "On-time rate", "Space occupancy"],
      ["Felixstowe", "94%", "81%"],
      ["Southampton", "88%", "79%"],
    ]);
    expect(english?.text).toBe(
      "Depot performance\n\tOn-time rate\tSpace occupancy\nFelixstowe\t94%\t81%\nSouthampton\t88%\t79%",
    );
    expect(english?.label?.tables).toEqual([
      {
        headings: ["", "On-time rate", "Space occupancy"],
        rows: [
          ["Felixstowe", "94%", "81%"],
          ["Southampton", "88%", "79%"],
        ],
      },
    ]);

    const chinese = await read("仓库表现", [
      ["", "准点率", "空间占用率"],
      ["费利克斯托", "94%", "81%"],
      ["南安普顿", "88%", "79%"],
    ]);
    expect(chinese?.text).toBe(
      "仓库表现\n\t准点率\t空间占用率\n费利克斯托\t94%\t81%\n南安普顿\t88%\t79%",
    );
  });

  test("a merged cell fills every column it spans, so the rows under it line up with their headings (#2426)", async () => {
    const span = (text: string) => `<w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${paragraph(text)}`;
    const read = async (heading: string, rows: string[][]) => {
      const { units } = await extractDocx(
        wordFile({ body: `${paragraph(heading, { style: "Heading1" })}${table(rows)}` }),
      );
      return units[0];
    };

    const english = await read("Rates", [
      ["Depot", span("Rates")],
      ["", "On-time", "Late"],
      ["Felixstowe", "94%", "81%"],
      ["Southampton", "88%", "79%"],
    ]);
    expect(english?.text).toBe(
      "Rates\nDepot\tRates\t\n\tOn-time\tLate\nFelixstowe\t94%\t81%\nSouthampton\t88%\t79%",
    );
    expect(english?.label?.tables?.[0]?.headings).toEqual(["Depot", "Rates On-time", "Rates Late"]);

    const chinese = await read("费率", [
      ["仓库", span("费率")],
      ["", "准点", "迟到"],
      ["费利克斯托", "94%", "81%"],
      ["南安普顿", "88%", "79%"],
    ]);
    expect(chinese?.text).toBe(
      "费率\n仓库\t费率\t\n\t准点\t迟到\n费利克斯托\t94%\t81%\n南安普顿\t88%\t79%",
    );
    expect(chinese?.label?.tables?.[0]?.headings).toEqual(["仓库", "费率准点", "费率迟到"]);
  });
});

describe("PowerPoint", () => {
  test("is read one Unit per slide, numbered as the slides are, with the speaker notes last", async () => {
    const { units, slides } = await extractPptx(PPTX);

    expect(units.map((unit) => [unit.page, unit.kind])).toEqual([
      [1, "slide"],
      [2, "slide"],
      [3, "slide"],
      [4, "slide"],
      [5, "slide"],
    ]);
    const third = units[2];
    expect(third?.text).toBe(
      "Regional growth\nThe western region grew fastest, at 18 per cent year on year.\n\nPoint at the red bar: that is the west.",
    );
    // The notes are marked: an anchor says where they start.
    const notes = third?.anchors?.find((anchor) => anchor.target === "notes");
    expect(third?.text.slice(notes?.start, notes?.end)).toBe(
      "Point at the red bar: that is the west.",
    );
    expect(slides[2]?.notes).toEqual(["Point at the red bar: that is the west."]);
  });

  test("reads tables row by row, and charts' series and categories from their caches", async () => {
    const { units, slides } = await extractPptx(PPTX);

    expect(units[3]?.text).toContain("Stage\tDeals\tValue (£k)\nQualified\t42\t1,260");
    expect(units[4]?.text).toContain(
      "Revenue (£m)\nQ4 25: 3.1, Q1 26: 3.4, Q2 26: 3.9, Q3 26: 4.4",
    );
    expect(slides[3]?.tables[0]?.[1]).toEqual(["Qualified", "42", "1,260"]);
  });

  test("gives the outline its images as data: URLs, which the viewer's policy allows", async () => {
    const { slides } = await extractPptx(PPTX);
    const image = slides[2]?.images[0];

    expect(image?.part).toMatch(/^ppt\/media\/.+\.png$/);
    expect(await imageDataUrl(PPTX, image?.part ?? "")).toMatch(/^data:image\/png;base64,iVBOR/);
    expect(await imageDataUrl(PPTX, "ppt/media/missing.png")).toBeNull();
  });
});

describe("Excel", () => {
  test("reads each sheet in blocks of rows, as Excel shows the values: formats, formulas' results, dates", async () => {
    const units = await extractUnits("xlsx", XLSX);

    expect(
      units.map((unit) => [
        unit.page,
        unit.kind,
        unit.label?.sheet,
        unit.label?.from,
        unit.label?.to,
      ]),
    ).toEqual([
      [1, "rows", "Revenue", 1, 9],
      [2, "rows", "Notes", 1, 4],
    ]);
    const lines = units[0]?.text.split("\n") ?? [];
    expect(lines[6]).toBe("West\t£350,200\t£389,600\t£421,800\t£466,100\t£1,627,700");
    expect(lines[8]).toBe("Change on 2025\t-4.2%\t1.8%\t6.1%\t-1.3%\t");
    expect(units[1]?.text.split("\n")[2]).toBe(
      "2026-07-03\tJ. Moreau\tNorthern figures exclude the Leeds office, which reported late.",
    );
  });

  test("keeps merged headings once, in their first cell, and an empty sheet has no Units", async () => {
    const { workbook, units } = await extractXlsx(XLSX);
    const [revenue, notes, empty] = workbook.sheets;

    expect(workbook.sheets.map((sheet) => sheet.name)).toEqual(["Revenue", "Notes", "Empty"]);
    expect(revenue?.merges).toEqual(["A1:F1", "B2:E2"]);
    const lines = units[0]?.text.split("\n") ?? [];
    expect(lines[0]).toBe("Revenue by region, 2026 (GBP)\t\t\t\t\t");
    expect(lines[1]).toBe("\tQuarters\t\t\t\t");
    expect(notes?.cells.length).toBe(12);
    expect(empty?.cells).toEqual([]);
    expect(units.some((unit) => unit.label?.sheet === "Empty")).toBe(false);
    // Each cell's text is anchored by its reference.
    const cells = anchorsOf(units[0] as never).filter((anchor) => anchor.target.endsWith("7"));
    expect(cells.map((anchor) => anchor.target)).toEqual(["A7", "B7", "C7", "D7", "E7", "F7"]);
  });

  test("a row keeps its blank cells at the end, up to the last column its table uses (#2426)", async () => {
    const read = async (rows: (string | number)[][]) =>
      (await extractXlsx(xlsxOf([{ name: "Depots", rows }]))).units[0]?.text;

    expect(
      await read([
        ["Depot", "On-time rate", "Space occupancy"],
        ["Felixstowe", "94%"],
        ["Southampton", "88%", "79%"],
      ]),
    ).toBe("Depot\tOn-time rate\tSpace occupancy\nFelixstowe\t94%\t\nSouthampton\t88%\t79%");

    expect(
      await read([
        ["仓库", "准点率", "空间占用率"],
        ["费利克斯托", "94%"],
        ["南安普顿", "88%", "79%"],
      ]),
    ).toBe("仓库\t准点率\t空间占用率\n费利克斯托\t94%\t\n南安普顿\t88%\t79%");
  });

  test("a sheet too wide to be a table keeps each row to its own cells, not the far right's", async () => {
    const farRight = Array.from({ length: 1500 }, (_, column) => (column === 1499 ? "1" : ""));
    const { units } = await extractXlsx(
      xlsxOf([
        {
          name: "Wide",
          rows: [["Depot", "On-time rate", "Space occupancy"], ["Felixstowe", "94%"], farRight],
        },
      ]),
    );

    const lines = units.flatMap((unit) => unit.text.split("\n"));
    expect(lines.find((line) => line.startsWith("Felixstowe"))?.split("\t")).toHaveLength(1000);
    expect(lines.find((line) => line.split("\t").length === 1500)).toBeDefined();
  });

  test("blocks hold about 400 tokens of rows, and each block after a sheet's first repeats its header", async () => {
    const rows = [
      ["Region", "Quarter", "Revenue"],
      ...Array.from({ length: 300 }, (_, index) => [`Region ${index + 1}`, "Q3", 1000 + index]),
    ];
    const units = await extractUnits("xlsx", xlsxOf([{ name: "Data", rows }]));

    expect(units.length).toBeGreaterThan(3);
    for (const [index, unit] of units.entries()) {
      expect(unit.text.length).toBeLessThanOrEqual(BLOCK_CHARACTERS + 40);
      if (index > 0) {
        expect(unit.text.split("\n")[0]).toBe("Region\tQuarter\tRevenue");
        expect(unit.label?.header).toBe(true);
        expect(unit.label?.rows?.[0]).toBe(1);
      }
    }
    // The blocks follow on: every data row is in exactly one.
    const covered = units.flatMap((unit) =>
      (unit.label?.rows ?? []).slice(unit.label?.header ? 1 : 0),
    );
    expect(covered).toEqual(Array.from({ length: 301 }, (_, index) => index + 1));
  });

  test("a huge sheet stays bounded: reading stops after the row limit, and says so", async () => {
    const rows = Array.from({ length: MAX_ROWS + 5000 }, (_, index) => [index + 1, "x", index * 2]);
    const bytes = xlsxOf([
      { name: "Big", rows },
      { name: "After", rows: [["never read"]] },
    ]);

    const { sheets, truncated } = await readWorkbook(bytes);

    expect(truncated).toBe(true);
    expect(sheets[0]?.rowCount).toBe(MAX_ROWS);
    expect(sheets[1]?.cells).toEqual([]);
    // The limits can be set lower, as they are counted over the whole workbook.
    const small = await readWorkbook(bytes, { rows: 10, cells: 1000 });
    expect(small.sheets[0]?.rowCount).toBe(10);
  });

  test("a hidden and a very hidden sheet, and the rows past the limit, are named as unread (#740)", async () => {
    const bytes = xlsxOf([
      { name: "Visible", rows: [["Region"]] },
      { name: "Q3 raw", state: "hidden", rows: [["Secret"], ["1"]] },
      { name: "Q4 raw", state: "veryHidden", rows: [["Secret"], ["2"]] },
      {
        name: "Big",
        rows: Array.from({ length: MAX_ROWS + 5 }, (_, index) => [`R${index + 1}`, index]),
      },
      { name: "After", rows: [["never read"]] },
    ]);

    const workbook = await readWorkbook(bytes);

    expect(workbook.sheets.map((sheet) => sheet.name)).toEqual(["Visible", "Big", "After"]);
    expect(workbook.hiddenSheets).toEqual(["Q3 raw", "Q4 raw"]);
    expect(workbook.rowsCut).toEqual([{ sheet: "Big", from: MAX_ROWS }]);
    expect(workbook.sheetsNotRead).toEqual(["After"]);
  });

  test("formats numbers as their format says, and shows formats it doesn't know as the plain number", () => {
    expect(formatNumber(350200, '"£"#,##0')).toBe("£350,200");
    expect(formatNumber(-1250, "#,##0 ;(#,##0)")).toBe("(1,250)");
    expect(formatNumber(0.042, "0.0%")).toBe("4.2%");
    expect(formatNumber(-0.0125, "0.0%")).toBe("-1.3%");
    expect(formatNumber(1234.5, "#,##0.00")).toBe("1,234.50");
    expect(formatNumber(1234.5, "General")).toBe("1234.5");
    expect(formatNumber(46114, "yyyy-mm-dd")).toBe("2026-04-02");
    expect(formatNumber(12345, "0.00E+00")).toBe("12345");
    // The part of a format its condition picks decides, not the first (#5198).
    expect(formatNumber(1.5, "[>=1]hh:mm;# ?/????????????")).toBe("12:00");
    expect(formatNumber(0.4142, "[>=1]hh:mm;# ?/????????????")).toBe("0.4142");
    expect(formatNumber(1_200_000, '"$"#,##0.0,,"m"')).toBe("$1.2m");
    expect(formatNumber(4_500, "#,##0,")).toBe("5");
  });
});

describe("CSV", () => {
  test("reads quoted fields, a comma inside one too, into blocks of rows with the header repeated", () => {
    const { units, workbook } = extractCsv(CSV);

    expect(
      units.map((unit) => [unit.kind, unit.label?.sheet, unit.label?.from, unit.label?.to]),
    ).toEqual([
      ["rows", undefined, 1, 37],
      ["rows", undefined, 38, 41],
    ]);
    expect(units[0]?.text.split("\n")[1]).toBe(
      "1001\t2026-09-02\tBrightside, Inc.\tCentral\t157.50",
    );
    expect(units[1]?.text.split("\n")[0]).toBe("order_id\tdate\tcustomer\tregion\tamount");
    expect(workbook.sheets[0]?.rowCount).toBe(41);
    expect(parseCsv('a;b\n"x;y";2\n').rows).toEqual([
      ["a", "b"],
      ["x;y", "2"],
    ]);
  });

  test("a row keeps its blank cells at the end, as a sheet's does (#2426)", () => {
    const { units } = extractCsv(
      new TextEncoder().encode(
        "Depot,On-time rate,Space occupancy\nFelixstowe,94%\nSouthampton,88%,79%\n",
      ),
    );

    expect(units[0]?.text).toBe(
      "Depot\tOn-time rate\tSpace occupancy\nFelixstowe\t94%\t\nSouthampton\t88%\t79%",
    );
  });

  test("a huge file stays bounded too", () => {
    const text = `id,value\n${Array.from({ length: MAX_ROWS + 10 }, (_, index) => `${index},${index * 3}`).join("\n")}\n`;
    const { workbook } = extractCsv(new TextEncoder().encode(text));

    expect(workbook.truncated).toBe(true);
    expect(workbook.sheets[0]?.rowCount).toBe(MAX_ROWS);
  });

  test("keeps semicolon, pipe, tab, and comma delimiters across European decimals, titles, and cell lists", () => {
    const cases: [string, number, number, string, string][] = [
      // 12 European semicolon CSV shapes (titles, headers, labels, decimal commas)
      [
        "Harbour accounts, March 2026\r\nItem;Plan;Actual (GBP, net)\r\nFreight, inland 1;(54678);(35041)\r\n",
        1,
        3,
        "Item",
        "seed 17001449",
      ],
      [
        "Preisliste, März 2026\r\nArtikel;Preis (EUR, brutto)\r\nApfel;1,50\r\nBirne;2,30\r\nKirsche;4,10\r\n",
        1,
        2,
        "Artikel",
        "2-col German price list (3 rows)",
      ],
      [
        [
          "Export, 2026-03-01",
          "Artikel;Preis (EUR, brutto)",
          ...Array.from({ length: 20 }, (_, i) => `Artikel ${i + 1};${10 + i},50`),
        ].join("\r\n"),
        1,
        2,
        "Artikel",
        "2-col German price list (20 rows)",
      ],
      [
        "Muster GmbH, Berlin\r\nStand, 2026-03-01\r\nArtikel;Betrag\r\nMiete;1.200,00\r\nStrom;350,50\r\n",
        2,
        2,
        "Artikel",
        "2-col German export with 2 metadata lines",
      ],
      [
        "Budget, Paris, T1 2026\r\nPoste;Net (EUR, HT);TTC (EUR, TVAC)\r\nLoyer;1.200,00;1.440,00\r\nFret;450,50;540,60\r\n",
        1,
        3,
        "Poste",
        "3-col French budget",
      ],
      [
        "Factura, marzo 2026\r\nConcepto;Unidades;Importe (EUR, neto)\r\nTransporte, interior;10;1.250,00\r\nAlmacenaje, puerto;5;480,50\r\n",
        1,
        3,
        "Concepto",
        "3-col Spanish invoice",
      ],
      [
        "Estratto conto, marzo 2026\r\nDescrizione;Dare (EUR, netto);Avere\r\nBonifico, Rossi;1200;0\r\n",
        1,
        3,
        "Descrizione",
        "3-col Italian bank statement",
      ],
      [
        "Produkt;Preis (EUR, netto)\r\nApfel;1,50\r\nBirne;2,30\r\n",
        0,
        2,
        "Produkt",
        "2-col European decimal CSV without title",
      ],
      [
        "Sales, Q1 2026\r\nClient;Units;Revenue (EUR, k)\r\nAcme, GmbH;120;4800\r\nBeta, AG;95;3200\r\n",
        1,
        3,
        "Client",
        "3-col European CSV with comma labels and integers",
      ],
      [
        "港口账目,2026年3月\r\n项目;计划;实际(万元,净额)\r\n货运,内河 1;(54678);(35041)\r\n",
        1,
        3,
        "项目",
        "3-col Chinese semicolon CSV",
      ],
      [
        "Summary, March 2026\r\nItem;Amount\r\nTotal;12,50\r\n",
        1,
        2,
        "Item",
        "2-col European CSV with 1 data row",
      ],
      [
        "Accounts, 2026\r\nItem;Plan;Actual;Note\r\nFreight, road;100;120;checked, ok\r\n",
        1,
        4,
        "Item",
        "4-col European CSV with commas in col 0 and 3",
      ],
      // Comma CSVs with semicolon/pipe lists in cells (surveys, tags, sessions)
      [
        "respondent,choices,score\n1,1;3,4\n2,2;3,5\n3,1;2,4\n",
        0,
        3,
        "respondent",
        "survey export with fixed semicolon lists",
      ],
      [
        "respondent,choices,score\n1,1;3;5,4\n2,2;3,5\n3,1,4\n",
        0,
        3,
        "respondent",
        "survey export with varying semicolon lists",
      ],
      ["id,tags,count\n1,3|4,10\n2,5|6,12\n", 0, 3, "id", "comma CSV with pipe-separated numbers"],
      [
        "id,sessions,n\nA,10;12,2\nB,9;14,2\n",
        0,
        3,
        "id",
        "comma CSV with semicolon numeric pairs",
      ],
      // 6 non-semicolon regression cases
      [
        "Item,Tags\nNorth,red;blue;green\nSouth,cat;dog;bird\nEast,one;two;three\n",
        0,
        2,
        "Item",
        "comma CSV with unquoted semicolon tags",
      ],
      [
        'Item,Note,Amount\nBerth,"open; daily\nshut; Sunday",120\nQuay,none,180\n',
        0,
        3,
        "Item",
        "comma CSV with quoted semicolons",
      ],
      [
        "Item, Plan, Actual\nNorth, 100, 120\nSouth, 200, 180\n",
        0,
        3,
        "Item",
        "hand-typed comma CSV with spaces",
      ],
      [
        "Harbour report; Q1 2026\nItem,Plan,Actual\nNorth,100,120\nSouth,200,180\n",
        1,
        3,
        "Item",
        "comma CSV with semicolon title line",
      ],
      [
        "Report, March 2026\nItem\tPlan\tActual (GBP, net)\nFreight, inland\t1,200\t1,450\n",
        1,
        3,
        "Item",
        "tab-separated file with commas",
      ],
      [
        "Report, March 2026\nItem|Plan|Actual (GBP, net)\nFreight, inland|100|120\n",
        1,
        3,
        "Item",
        "pipe-separated file with commas",
      ],
    ];
    for (const [text, headerRow, cols, firstCell, label] of cases) {
      const rows = parseCsv(text).rows;
      expect(rows[headerRow]?.length, `${label} width`).toBe(cols);
      expect(rows[headerRow]?.[0], `${label} header[0]`).toBe(firstCell);
    }
  });
});

/**
 * The header is the row whose words stand over the figures below it (#2373),
 * not the first row: a table of data without a header keeps its first row as
 * data, and a title row of two cells above the header is not the header. The
 * sheet is long enough for a later block, which shows the row it repeats.
 */
describe("a sheet's header row is found from its shape (#2373)", () => {
  type Row = (string | number)[];

  async function unitsOf(format: "csv" | "xlsx", rows: Row[]): Promise<TextUnit[]> {
    if (format === "csv")
      return extractCsv(new TextEncoder().encode(rows.map((row) => row.join(",")).join("\n")))
        .units;
    return (await extractXlsx(xlsxOf([{ name: "Data", rows }]))).units;
  }

  const stores = (language: "en" | "zh") =>
    Array.from({ length: 120 }, (_, index) =>
      language === "en"
        ? [`Store ${index + 1}`, "Hangzhou", 1000 + index]
        : [`门店${index + 1}`, "杭州", 1000 + index],
    );

  test.each([
    ["csv", "en"],
    ["csv", "zh"],
    ["xlsx", "en"],
    ["xlsx", "zh"],
  ] as const)(
    "%s, %s: a table with no header row keeps its first data row as data",
    async (format, language) => {
      const first = language === "en" ? ["Alice", 30, "Paris"] : ["张三", 30, "北京"];
      const second = language === "en" ? ["Bob", 25, "London"] : ["李四", 25, "上海"];
      const units = await unitsOf(format, [first, second, ...stores(language)]);

      expect(units.length).toBeGreaterThan(1);
      for (const unit of units) {
        // No block opens with a header line of its own: each holds exactly the rows it names.
        expect(unit.label?.header).toBeUndefined();
        expect(unit.text.split("\n")).toHaveLength(unit.label?.rows?.length ?? 0);
      }
      expect(units[0]?.text.split("\n")[0]).toBe([...first].join("\t"));
    },
  );

  test.each([
    ["csv", "en"],
    ["csv", "zh"],
    ["xlsx", "en"],
    ["xlsx", "zh"],
  ] as const)(
    "%s, %s: a title row of two cells above the header is not the header",
    async (format, language) => {
      const title =
        language === "en" ? ["Store sales report", "Q3 2026"] : ["门店销售报告", "2026年第三季度"];
      const header = language === "en" ? ["Store", "City", "Sales"] : ["门店", "城市", "销售额"];
      const units = await unitsOf(format, [title, header, ...stores(language)]);

      // The title stays data in the first block, and every block after repeats row 2.
      expect(units.length).toBeGreaterThan(1);
      expect(units[0]?.label?.rows?.[0]).toBe(1);
      expect(units[0]?.label?.header).toBeUndefined();
      const later = units[1];
      expect(later?.label?.header).toBe(true);
      expect(later?.label?.rows?.[0]).toBe(2);
      expect(later?.text.split("\n")[0]).toBe(header.join("\t"));
    },
  );

  test("a one-cell section label under the header leaves it the header", async () => {
    const units = await unitsOf("xlsx", [
      ["Year", "Q1", "Q2"],
      ["2025"],
      ...Array.from({ length: 120 }, (_, index) => [
        `Region ${index + 1}`,
        100 + index,
        200 + index,
      ]),
    ]);

    expect(units[1]?.label?.header).toBe(true);
    expect(units[1]?.label?.rows?.[0]).toBe(1);
    expect(units[1]?.text.split("\n")[0]).toBe("Year\tQ1\tQ2");
  });

  test("a table of words alone keeps its first header-like row", async () => {
    const units = await unitsOf("csv", [
      ["Name", "City"],
      ...Array.from({ length: 120 }, (_, index) => [`Person ${index + 1}`, "Hangzhou"]),
    ]);

    expect(units[1]?.label?.header).toBe(true);
    expect(units[1]?.label?.rows?.[0]).toBe(1);
    expect(units[1]?.text.split("\n")[0]).toBe("Name\tCity");
  });

  test.each([
    { format: "csv", missing: "", label: "a blank" },
    { format: "xlsx", missing: "", label: "a blank" },
    { format: "csv", missing: "N/A", label: "N/A" },
    { format: "xlsx", missing: "—", label: "a dash" },
  ] as const)(
    "$format: a first data row with $label under the figure column leaves the header heading it",
    async ({ format, missing }) => {
      const first = missing === "" ? ["Alice", "Paris"] : ["Alice", "Paris", missing];
      const units = await unitsOf(format, [
        ["Store", "City", "Sales"],
        first,
        ...Array.from({ length: 120 }, (_, index) => [
          `Store ${index + 1}`,
          "Hangzhou",
          100 + index,
        ]),
      ]);

      // Half-filled sheets are normal: the first data row lacks the figure, and the rows below
      // give the column its kind.
      expect(units[1]?.label?.header).toBe(true);
      expect(units[1]?.label?.rows?.[0]).toBe(1);
      expect(units[1]?.text.split("\n")[0]).toBe("Store\tCity\tSales");
    },
  );

  test("a header whose only figure cell already sits over figures is not told from a table without one", async () => {
    const units = await unitsOf("xlsx", [
      ["Region", "Owner", "2025"],
      ...Array.from({ length: 120 }, (_, index) => [
        `Region ${index + 1}`,
        `Owner ${index + 1}`,
        100 + index,
      ]),
    ]);

    // "2025" is a figure in its own cell, and the data rows have the same kinds, so by shape this
    // is the same table as one without a header: its first row stays data (#2373).
    for (const unit of units) expect(unit.label?.header).toBeUndefined();
    expect(units[0]?.text.split("\n")[0]).toBe("Region\tOwner\t2025");
  });
});

/**
 * A title cell with a figure in it doesn't name the table (#2373), but a label
 * that merely looks numeric does: a decimal beside words is a date-like label,
 * and an ID is not an amount (#2658).
 */
describe("a title cell holds a figure, or is a label that looks numeric (#2658)", () => {
  test.each([
    ["2026.10 门店销售", false],
    ["2026.10 Store sales", false],
    ["Section 12345", false],
    ["第 12345 节", false],
    ["2026", false],
    ["1 234 567", true],
    ["£45", true],
    ["45%", true],
    ["4.2", true],
    ["12345", true],
  ])("%s holds a figure: %s", (text, held) => {
    expect(holdsFigure(text)).toBe(held);
  });
});

describe("Files that can't be read fail cleanly, with a reason", () => {
  test.each([
    ["docx", "password-protected", encryptedOfficeFile()],
    ["xlsx", "password-protected", encryptedOfficeFile()],
    ["pptx", "password-protected", encryptedOfficeFile()],
    ["docx", "unreadable", legacyOfficeFile()],
    ["docx", "unreadable", Buffer.from(DOCX.subarray(0, DOCX.length / 2))],
    ["xlsx", "unreadable", Buffer.from(XLSX.subarray(0, XLSX.length - 100))],
    ["pptx", "unreadable", Buffer.from("not a zip file at all")],
    ["pptx", "unreadable", XLSX],
  ] as const)("%s: %s", async (kind, reason, bytes) => {
    const failure = await extractUnits(kind, bytes).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ExtractionError);
    expect((failure as ExtractionError).reason).toBe(reason);
  });

  test("a part with a DOCTYPE is refused, so no entity is expanded", async () => {
    const withDoctype = buildZip([
      {
        name: "word/document.xml",
        data: '<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaa">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&a;</w:t></w:r></w:p></w:body></w:document>',
      },
    ]);

    const failure = await extractUnits("docx", withDoctype).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ExtractionError);
    expect((failure as Error).message).toMatch(/DOCTYPE/);
  });

  test("a Word, PowerPoint or Excel file over 500 MB is refused before it is read, with the limit", async () => {
    // Zeros, never touched: the size alone refuses it.
    const huge = new Uint8Array(MAX_PACKAGE_BYTES + 1);

    for (const kind of ["docx", "pptx", "xlsx"] as const) {
      const failure = await extractUnits(kind, huge).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ExtractionError);
      expect(failure).toMatchObject({
        reason: "too-large",
        message: "Too large to open (limit 500 MB).",
      });
    }
    // At the limit it is opened (and these zeros aren't a package).
    const atLimit = await extractUnits("docx", huge.subarray(1)).catch((error: unknown) => error);
    expect(atLimit).toMatchObject({ reason: "unreadable" });
  });

  test("a package whose parts inflate past 1 GB together is refused, though each part is within its own limit", {
    timeout: 60_000,
  }, async () => {
    // Twenty slides of 60 MB each, mostly a comment: one compressed body, so the file is small.
    const slides = 20;
    const slide = Buffer.concat([
      Buffer.from(
        `<?xml version="1.0"?><p:sld xmlns:p="${PRESENTATION_NS}"><p:cSld><p:spTree/></p:cSld><!--`,
      ),
      Buffer.alloc(60 * 1024 * 1024, "x"),
      Buffer.from("--></p:sld>"),
    ]);
    const body: RawEntry = {
      method: 8,
      crc32: crc32(slide),
      size: slide.length,
      data: deflateRawSync(slide),
    };
    const ids = Array.from({ length: slides }, (_, index) => index + 1);
    const deck = writeZip(
      [
        {
          name: "ppt/presentation.xml",
          data: `<?xml version="1.0"?><p:presentation xmlns:p="${PRESENTATION_NS}" xmlns:r="${RELATIONSHIPS_NS}"><p:sldIdLst>${ids.map((id) => `<p:sldId id="${255 + id}" r:id="rId${id}"/>`).join("")}</p:sldIdLst></p:presentation>`,
        },
        {
          name: "ppt/_rels/presentation.xml.rels",
          data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${ids.map((id) => `<Relationship Id="rId${id}" Type="${RELATIONSHIPS_NS}/slide" Target="slides/slide${id}.xml"/>`).join("")}</Relationships>`,
        },
        ...ids.map((id) => ({ name: `ppt/slides/slide${id}.xml`, raw: body })),
      ],
      deflateRawSync,
    );
    expect(deck.length).toBeLessThan(5 * 1024 * 1024);

    const failure = await extractUnits("pptx", deck).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ExtractionError);
    expect(failure).toMatchObject({
      reason: "too-large",
      message: "Too large to open (limit 1 GB).",
    });
    // A deck of a few such slides is within the limit, and opens.
    const few = writeZip(
      [
        {
          name: "ppt/presentation.xml",
          data: `<?xml version="1.0"?><p:presentation xmlns:p="${PRESENTATION_NS}" xmlns:r="${RELATIONSHIPS_NS}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
        },
        {
          name: "ppt/_rels/presentation.xml.rels",
          data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELATIONSHIPS_NS}/slide" Target="slides/slide1.xml"/></Relationships>`,
        },
        { name: "ppt/slides/slide1.xml", raw: body },
      ],
      deflateRawSync,
    );
    expect((await extractUnits("pptx", few)).map((unit) => unit.page)).toEqual([1]);
  });

  test("a part that inflates past its limit is too large to open, not damaged, so a zip bomb fails", async () => {
    const padding = " ".repeat(70 * 1024 * 1024);
    const bombs = [
      ["xlsx", "xl/workbook.xml"],
      ["docx", "word/document.xml"],
      ["pptx", "ppt/presentation.xml"],
    ] as const;

    for (const [kind, part] of bombs) {
      const bomb = buildZip([{ name: part, data: `<root>${padding}</root>` }]);
      const failure = await extractUnits(kind, bomb).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ExtractionError);
      expect(failure).toMatchObject({
        reason: "too-large",
        message: `Too large to open (limit 64 MB): ${part}`,
      });
    }
  });
});

describe("Processing", { timeout: 30_000 }, () => {
  test("indexes each kind, stores its Units, and builds Passages that stay within one sheet", async () => {
    const sources = await createSourceFolder();
    const core = startCore(await createTempDataFolder());
    const names = [
      "Coastal Flood Risk Review.docx",
      "Quarterly Research Update.pptx",
      "Regional Revenue.xlsx",
      "Orders.csv",
    ];
    const paths = await Promise.all(
      names.map((name) => writeSourceFile(sources, name, fixture(name))),
    );

    const documents = await addAndProcess(core, paths);

    expect(documents.map((document) => [document.kind, document.status])).toEqual([
      ["docx", "ready"],
      ["pptx", "ready"],
      ["xlsx", "ready"],
      ["csv", "ready"],
    ]);
    const workbook = await core.readDocumentText(documents[2]?.id as string);
    expect(workbook.pages.map((unit) => [unit.page, unit.kind, unit.label?.sheet])).toEqual([
      [1, "rows", "Revenue"],
      [2, "rows", "Notes"],
    ]);
    // A Passage of a workbook never runs from one sheet into the next.
    const passages = await core.searchPassages("Leeds Revenue Notes West", {
      mode: "keyword",
      documentIds: [documents[2]?.id as string],
    });
    expect(passages.length).toBeGreaterThan(0);
    for (const passage of passages) expect(passage.pageFrom).toBe(passage.pageTo);
    // Office's lock files beside an open file aren't Documents.
    expect(createIgnore()("Sub/~$Regional Revenue.xlsx")).toBe(true);
    core.close();
  });

  test("a Word file over 500 MB fails as too large to open, with the limit; one beside it is indexed as before", async () => {
    const sources = await createSourceFolder();
    const core = startCore(await createTempDataFolder());
    // Sparse: 500 MB and a byte on disk, with nothing written.
    const huge = await writeSourceFile(sources, "Huge.docx", "");
    await truncate(huge, MAX_PACKAGE_BYTES + 1);
    const normal = await writeSourceFile(sources, "Review.docx", DOCX);

    const [refused, indexed] = await addAndProcess(core, [huge, normal]);

    expect(refused).toMatchObject({
      status: "failed",
      failure: { reason: "too-large", message: "Too large to open (limit 500 MB).", limit: 500 },
      size: MAX_PACKAGE_BYTES + 1,
      pageCount: null,
    });
    expect(indexed).toMatchObject({ status: "ready", failure: null });
    core.close();
  });

  test("a small Word file with a part over 64 MB fails as too large, without a number its size doesn't show", async () => {
    const sources = await createSourceFolder();
    const core = startCore(await createTempDataFolder());
    const bomb = buildZip([
      {
        name: "word/document.xml",
        data: `<root>${" ".repeat(70 * 1024 * 1024)}</root>`,
      },
    ]);
    const path = await writeSourceFile(sources, "Small.docx", bomb);

    const [refused] = await addAndProcess(core, [path]);

    expect(refused?.size).toBeLessThan(1024 * 1024);
    expect(refused).toMatchObject({ status: "failed" });
    expect(refused?.failure).toEqual({
      reason: "too-large",
      message: "Too large to open (limit 64 MB): word/document.xml",
    });
    core.close();
  });
});

describe("Markdown", () => {
  test("is read by section: the text under each heading, its heading path as its label", () => {
    const source = [
      "Before any heading.",
      "",
      "# Methods",
      "",
      "Gauges were read hourly.",
      "",
      "```",
      "# not a heading: code",
      "```",
      "",
      "## Calibration",
      "",
      "Against the **national** datum.",
      "",
      "# Results",
      "Tides rose.",
    ].join("\n");

    const units = markdownUnits(source);

    expect(units.map((unit) => unit.label)).toEqual([
      { path: [], beforeHeading: true },
      { path: ["Methods"] },
      { path: ["Methods", "Calibration"] },
      { path: ["Results"] },
    ]);
    // Each Unit's text is its slice of the file, so the viewer finds it again.
    for (const unit of units) expect(source.slice(unit.start, unit.end)).toBe(unit.text);
    expect(units[1]?.text).toContain("# not a heading: code");
  });

  test("splits a long section into parts at blank lines", () => {
    const paragraph = "Tide gauges were read every fifteen minutes. ".repeat(20);
    const source = `# Long\n\n${Array.from({ length: 12 }, () => paragraph).join("\n\n")}\n`;

    const units = markdownUnits(source);

    expect(units.length).toBeGreaterThan(1);
    expect(units.map((unit) => unit.label?.part ?? 1)).toEqual(units.map((_, index) => index + 1));
    expect(units.every((unit) => unit.text.length <= MAX_SECTION_CHARS)).toBe(true);
  });
});

describe("Markdown with no headings (#3657)", () => {
  const paragraphsOf = (source: string) =>
    markdownUnits(source).flatMap((unit) =>
      anchorsOf(unit).map((anchor) => [anchor.target, unit.text.slice(anchor.start, anchor.end)]),
    );
  /** Where a quote is, as a Citation of it says, in English and in Chinese. */
  const placeOf = (source: string, quote: string) => {
    const units = markdownUnits(source);
    const start = joinUnits(units).text.indexOf(quote);
    expect(start, quote).toBeGreaterThanOrEqual(0);
    const location = locationOf(units, [{ start, end: start + quote.length }]);
    if (!location) return null;
    return {
      en: formatLocation(location, (key, params) => translate("en", key, params)),
      zh: formatLocation(location, (key, params) => translate("zh-CN", key, params)),
    };
  };

  test("numbers its paragraphs from the top: text between blank lines, each list item and each fenced block", () => {
    const source = [
      "Interviewer: How did the harbour change?",
      "",
      "Alex: The east quay grew,",
      "and the slipway closed.",
      "",
      "- First boats",
      "- Then the ferry",
      "  that ran all winter",
      "",
      "```",
      "tide table",
      "",
      "noon high",
      "```",
      "Closing words.",
    ].join("\n");
    expect(paragraphsOf(source)).toEqual([
      ["p1", "Interviewer: How did the harbour change?"],
      ["p2", "Alex: The east quay grew,\nand the slipway closed."],
      ["p3", "- First boats"],
      ["p4", "- Then the ferry\n  that ran all winter"],
      ["p5", "```\ntide table\n\nnoon high\n```"],
      ["p6", "Closing words."],
    ]);
  });

  test("a quote names the paragraph it is in, or those it runs over, in English and Chinese", () => {
    const source = [
      "采访者：港口有什么变化？",
      "",
      "Alex: The east quay grew.",
      "",
      "Alex: The slipway closed at dusk.",
      "",
      "李明：渡轮整个冬天都在运行。",
    ].join("\n");
    expect(placeOf(source, "The east quay grew")).toEqual({ en: "¶\u00a02", zh: "第 2 段" });
    expect(placeOf(source, "grew.\n\nAlex: The slipway")).toEqual({
      en: "¶\u00a02–3",
      zh: "第 2–3 段",
    });
    expect(placeOf(source, "渡轮整个冬天")).toEqual({ en: "¶\u00a04", zh: "第 4 段" });
  });

  test("a long file's parts keep counting, and a paragraph split between two parts is in both", () => {
    const paragraph = "Tide gauges were read every fifteen minutes. ".repeat(20).trim();
    const source = Array.from({ length: 12 }, (_, index) => `${index + 1}. ${paragraph}`).join(
      "\n\n",
    );
    const units = markdownUnits(source);
    expect(units.length).toBeGreaterThan(1);
    const targets = units.flatMap((unit) => anchorsOf(unit).map((anchor) => anchor.target));
    expect([...new Set(targets)]).toEqual(
      Array.from({ length: 12 }, (_, index) => `p${index + 1}`),
    );
    expect(placeOf(source, `12. ${paragraph.slice(0, 40)}`)?.en).toBe("¶\u00a012");
  });

  test("a file with headings is cited by its sections as before, its Units without paragraph anchors", () => {
    const source = "# Harbour\n\nThe east quay grew.\n\nThe slipway closed.";
    expect(paragraphsOf(source)).toEqual([]);
    expect(placeOf(source, "The slipway closed")).toEqual({ en: "§ Harbour", zh: "§ Harbour" });
  });

  test("a converted RTF or HTML file's paragraphs are its blocks, whatever their first words", () => {
    const source = ["- not a list: the file's own words", "", "Second block."].join("\n");
    expect(
      markdownUnits(source, { literal: true }).flatMap((unit) =>
        anchorsOf(unit).map((a) => a.target),
      ),
    ).toEqual(["p1", "p2"]);
  });
});

describe("Plain text", () => {
  test("is read in blocks of up to 50 lines, each labelled with its first and last line", () => {
    const source = Array.from({ length: 120 }, (_, index) => `Line ${index + 1}.`).join("\n");

    const units = lineUnits(source);

    expect(units.map((unit) => [unit.page, unit.label?.from, unit.label?.to])).toEqual([
      [1, 1, 50],
      [2, 51, 100],
      [3, 101, 120],
    ]);
    expect(units[1]?.text.split("\n")[0]).toBe("Line 51.");
  });

  test("blank lines between blocks are left out, and a very long line is a block of its own", () => {
    const long = "word ".repeat(1200).trim();
    const source = ["", "First line.", "", "", long, "Last line."].join("\n");

    const units = lineUnits(source);

    expect(units.map((unit) => [unit.label?.from, unit.label?.to])).toEqual([
      [2, 2],
      [5, 5],
      [6, 6],
    ]);
  });
});

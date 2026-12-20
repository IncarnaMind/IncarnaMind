/**
 * Tables in PDF, Word and PowerPoint Documents as an Analysis's Inputs (#448): the index keeps
 * each table's rows and columns with its Units, an Analysis reads them as it reads a sheet's
 * range, and a figure() over them is worked out again from the app's own cells, each cited where
 * the Document has it. A table over pages is one table; a merged cell keeps its columns; a
 * footnote mark isn't a digit; a scan's numbers are never worked out again; a cell the app can't
 * find again stays text.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { readRange } from "../../src/core/analysis/ranges";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { cellTable } from "../../src/core/documents/tableCells";
import { pageTables, textLayerRows } from "../../src/core/documents/tables";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, NO_MODEL_FILES, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { buildPdf } from "../helpers/pdf";
import { para, pptxOf, sp, txBody, xfrm } from "../helpers/pptx";
import { escapeXml, paragraph,  table, wordFile } from "../helpers/word";
















const PNL = [
  ["Revenue", "412.6", "455.0", "498.3", "540.9", "601.2"],
  ["Cost of sales", "(240.1)", "(261.7)", "(282.0)", "(301.4)", "(330.8)"],
  ["Gross profit", "172.5", "193.3", "216.3", "239.5", "270.4"],
  ["Operating costs", "(98.4)", "(104.2)", "(111.9)", "(118.0)", "(126.5)"],
  ["Operating profit", "74.1", "89.1", "104.4", "121.5", "143.9"],
] as const;

function incomeStatementPdf(): Uint8Array {
  const at = [72, 250, 310, 370, 430, 490] as const;
  const top = 640;
  const rows = [["", "2021", "2022", "2023", "2024", "2025"], ...PNL];
  return buildPdf([
    {
      lines: ["Five-year income statement", "", "Years ended 31 March (GBP millions)"],
      placed: rows.flatMap((cells, index) =>
        cells.flatMap((text, column) =>
          text ? [{ text, x: at[column] ?? 72, y: top - index * 16 }] : [],
        ),
      ),
    },
  ]);
}

const merged = (properties: string, text = "") =>
  `<w:tcPr>${properties}</w:tcPr>${text ? paragraph(text) : ""}`;

/** A budget table as Word merges it: a workstream down its items, a heading over two columns, a label over two. */
function budgetDocx(
  words: { title: string; workstream: string; item: string; cost: string; staff: string },
  lines: readonly (readonly [string, string, string, string])[],
  total: readonly [string, string, string],
): Uint8Array {
  const restart = (text: string) => merged('<w:vMerge w:val="restart"/>', text);
  const continued = () => merged("<w:vMerge/>");
  const rows = [
    [restart(words.workstream), restart(words.item), merged('<w:gridSpan w:val="2"/>', words.cost)],
    [continued(), continued(), words.staff, words.staff === "Staff" ? "Suppliers" : "外部"],
    ...lines.map((line, index) => [
      lines[index - 1]?.[0] === line[0] ? continued() : restart(line[0]),
      line[1],
      line[2],
      line[3],
    ]),
    [merged('<w:gridSpan w:val="2"/>', total[0]), total[1], total[2]],
  ];
  return wordFile({
    body: [paragraph(words.title, { style: "Title" }), table(rows, 4)].join(""),
  });
}

function deck(title: string, rows: readonly (readonly string[])[]): Uint8Array {
  const cell = (text: string) => {
    const [plain = "", mark] = text.split("^");
    const run = (value: string, raised: boolean) =>
      `<a:r><a:rPr lang="en-GB"${raised ? ' baseline="30000"' : ""}/><a:t>${escapeXml(value)}</a:t></a:r>`;
    return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${run(plain, false)}${mark ? run(mark, true) : ""}</a:p></a:txBody><a:tcPr/></a:tc>`;
  };
  const grid = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="1100000"/><a:ext cx="8000000" cy="3600000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${'<a:gridCol w="2000000"/>'.repeat(rows[0]?.length ?? 1)}</a:tblGrid>${rows
    .map((row) => `<a:tr h="360000">${row.map(cell).join("")}</a:tr>`)
    .join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  const heading = (text: string) =>
    sp({
      id: 2,
      name: "Title",
      ph: `<p:ph type="title"/>`,
      spPr: xfrm(457200, 200000, 8000000, 800000),
      body: txBody(para(escapeXml(text))),
    });
  return pptxOf({
    slides: [{ shapes: heading("Board pack") }, { shapes: heading(title) + grid }],
  });
}





const SCANS = join(import.meta.dirname, "../fixtures/scans");
/** What the real recognizer read of the table scan: Table 3, and 表 5 with "1,286" unsure. */
const scanScript = (): FakeScanScript => {
  const read = JSON.parse(readFileSync(join(SCANS, "read.json"), "utf8")) as FakeScanScript;
  return { pages: { 1: read.pages.table ?? {} } };
};









describe("the page heading matrix (#448)", () => {
  type Cell = { text: string; x: number; y: number; width?: number };
  const cases: { name: string; body: string; placed: Cell[] }[] = [];
  for (const headings of [2, 3])
    for (const corner of ["blank", "labelled"])
      for (const spanned of [false, true])
        for (const kind of ["years", "placeholder"])
          for (const body of ["labelled", "blank"]) {
            const at = [72, 250, 350, 450];
            const placed: Cell[] = [];
            const add = (text: string, column: number, row: number, width = 40) => {
              if (text !== "") placed.push({ text, x: at[column] ?? 72, y: 600 - row * 16, width });
            };
            if (corner === "labelled") add("Item", 0, 0);
            if (spanned) add("Revenue", 1, 0, 160);
            else {
              add("Revenue", 1, 0);
              add("Revenue", 2, 0);
            }
            add("Margin", 3, 0);
            add("2024", 1, 1);
            add("2023", 2, 1);
            add(kind === "years" ? "Change" : "n/a", 3, 1, 24);
            const first = headings === 3 ? 3 : 2;
            if (headings === 3) {
              add("t", 1, 2);
              add("t", 2, 2);
              add("%", 3, 2);
            }
            add(body === "labelled" ? "Alpha" : "", 0, first);
            add("1,500", 1, first);
            add("1,200", 2, first);
            add("12%", 3, first);
            add("Beta", 0, first + 1);
            add("900", 1, first + 1);
            add("660", 2, first + 1);
            add("9%", 3, first + 1);
            cases.push({
              name: `${headings} heading rows, ${corner} corner, ${spanned ? "a span" : "no span"}, ${kind}, ${body} body`,
              body,
              placed,
            });
          }
  test.each(cases)("$name", ({ body, placed }) => {
    const items = placed.map((each) => ({
      str: each.text,
      transform: [10, 0, 0, 10, each.x, each.y],
      width: each.width ?? 40,
      height: 10,
    }));
    const tables = pageTables(textLayerRows(items)).tables;
    if (body === "blank") {
      expect(tables).toEqual([]);
      return;
    }
    expect(tables[0]?.rows.map((row) => row[2])).toEqual(["1,200", "660"]);
  });
});







describe("Documents read before their tables were kept (#448)", { timeout: 60_000 }, () => {
  test.each([
    ["Five-year statement.pdf", () => incomeStatementPdf()],
    [
      "Budget.docx",
      () =>
        budgetDocx(
          {
            title: "Budget",
            workstream: "Workstream",
            item: "Item",
            cost: "Cost (GBP)",
            staff: "Staff",
          },
          [
            ["Design", "Surveys", "1,200", "8,400"],
            ["Works", "Joinery", "900", "23,750"],
          ],
          ["Contingency", "500", "6,000"],
        ),
    ],
    [
      "Board pack.pptx",
      () =>
        deck("Results", [
          ["Region", "Orders"],
          ["North", "12"],
          ["South", "30"],
        ]),
    ],
  ])("are read again at startup, so %s gains its table", async (name, contents) => {
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const sources = await createTempDataFolder();
    const [document] = await addAndProcess(first, [
      await writeSourceFile(sources, name, contents()),
    ]);
    await first.close();
    const tablesStored = () =>
      queryDatabase<{ label: string | null }>(
        dataDir,
        "SELECT label FROM document_pages WHERE document_id = ? AND deleted_at IS NULL AND label LIKE '%\"tables\":[%'",
        [document?.id ?? ""],
      ).length;
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run("UPDATE documents SET processing_version = 22");
      db.run("UPDATE document_pages SET label = NULL");
    } finally {
      db.close();
    }
    expect(tablesStored()).toBe(0);
    const again = startCore(dataDir);
    const [read] = await waitForProcessing(again, [document?.id ?? ""]);
    expect(read?.status).toBe("ready");
    expect(tablesStored()).toBe(1);
    await again.close();
  });
});

/** A PDF with enough text to be built into more than one Passage. */
function longLedgerPdf(): Uint8Array {
  return buildPdf(
    Array.from({ length: 3 }, (_, page) => ({
      lines: Array.from({ length: 30 }, (_, at) =>
        [
          `Entry ${page * 30 + at + 1}: the northern depot recorded freight charges of`,
          `1,2${String(10 + at)} pounds for the period, against the budget set at the`,
          "start of the year for the routes it runs.",
        ].join(" "),
      ),
    })),
  );
}

describe("a PDF read before its tables were kept (#448)", { timeout: 60_000 }, () => {
  test("keeps the Passages it had, their windows an older build chose", async () => {
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const sources = await createTempDataFolder();
    const [document] = await addAndProcess(first, [
      await writeSourceFile(sources, "Depot ledger.pdf", longLedgerPdf()),
    ]);
    const id = document?.id ?? "";
    await first.close();
    const pages = queryDatabase<{ text: string }>(
      dataDir,
      "SELECT text FROM document_pages WHERE document_id = ? AND deleted_at IS NULL ORDER BY page",
      [id],
    );
    const whole = pages
      .map(({ text }) => text.trim())
      .filter((text) => text !== "")
      .join("\n\n");
    // As a build before this one left it: one wider window over the same text.
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const at = new Date().toISOString();
      db.run(
        "UPDATE passages SET deleted_at = ?, updated_at = ? WHERE document_id = ? AND position > 0",
        [at, at, id],
      );
      db.run("UPDATE passages SET text = ? WHERE document_id = ? AND position = 0", [whole, id]);
      db.run("UPDATE documents SET processing_version = 22 WHERE id = ?", [id]);
    } finally {
      db.close();
    }
    const again = startCore(dataDir);
    const [read] = await waitForProcessing(again, [id]);
    expect(read?.status).toBe("ready");
    expect(
      queryDatabase<{ text: string }>(
        dataDir,
        "SELECT text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
        [id],
      ).map((row) => row.text),
    ).toEqual([whole]);
    await again.close();
  });
});



describe("a Word table's own layout (#448)", { timeout: 60_000 }, () => {




  test("a row with gridAfter keeps a tab for its empty grid columns", async () => {
    const tc = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`;
    const grid = `<w:tbl><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(3)}</w:tblGrid>${[
      `<w:tr>${tc("Item")}${tc("Cost")}${tc("Notes")}</w:tr>`,
      `<w:tr><w:trPr><w:gridAfter w:val="1"/></w:trPr>${tc("Widget")}${tc("1,200")}</w:tr>`,
      `<w:tr>${tc("Gadget")}${tc("900")}${tc("seen")}</w:tr>`,
    ].join("")}</w:tbl>`;
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const sources = await createTempDataFolder();
    const [document] = await addAndProcess(core, [
      await writeSourceFile(sources, "Costs.docx", wordFile({ body: grid })),
    ]);
    await core.close();
    const texts = queryDatabase<{ text: string }>(
      dataDir,
      "SELECT text FROM document_pages WHERE document_id = ? AND deleted_at IS NULL",
      [document?.id ?? ""],
    ).map((page) => page.text);
    expect(texts.some((text) => text.split("\n").includes("Widget\t1,200\t"))).toBe(true);
  });
});




describe("a kept scanned page whose new read finds no table (#448)", {
  timeout: 60_000,
}, () => {
  test("drops the table the earlier read kept", async () => {
    const dataDir = await createTempDataFolder();
    const options = {
      textRecognitionModelSource: NO_MODEL_FILES,
      textRecognizer: createFakeTextRecognizer({ script: scanScript() }),
    };
    const core = startCore(dataDir, options);
    const sources = await createTempDataFolder();
    const [document] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Scanned revenue tables.pdf",
        buildPdf([{ scan: readFileSync(join(SCANS, "table.jpg")) }]),
      ),
    ]);
    const id = document?.id ?? "";
    const tablesStored = () =>
      queryDatabase<{ label: string | null }>(
        dataDir,
        "SELECT label FROM document_pages WHERE document_id = ? AND deleted_at IS NULL AND label LIKE '%\"tables\":[%'",
        [id],
      ).length;
    expect(tablesStored()).toBe(1);
    const checked = await core.recheckCitation({
      mindId: null,
      documentId: id,
      pageFrom: 1,
      pageTo: 1,
      quote: "Table 3. Revenue by product line (USD thousands)",
    });
    expect(checked).toMatchObject({ check: "found" });
    await core.close();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run("UPDATE documents SET processing_version = 22 WHERE id = ?", [id]);
      db.run("UPDATE document_pages SET text = ? WHERE document_id = ?", [
        "Scanned revenue tables",
        id,
      ]);
    } finally {
      db.close();
    }
    const again = startCore(dataDir, {
      textRecognitionModelSource: NO_MODEL_FILES,
      textRecognizer: createFakeTextRecognizer({
        script: { pages: { 1: { fail: "The kept scan must not be read again." } } },
      }),
    });
    const [read] = await waitForProcessing(again, [id]);
    expect(read?.status).toBe("ready");
    expect(tablesStored()).toBe(0);
    await again.close();
  });
});

describe("the review's table cases (#448)", { timeout: 60_000 }, () => {




  test("a PDF's raised footnote digit doesn't join the number", () => {
    const rows = textLayerRows([
      { str: "1,240.50", transform: [10, 0, 0, 10, 300, 684], width: 44, height: 10 },
      { str: "1", transform: [7, 0, 0, 7, 344, 687], width: 3, height: 7 },
    ]);
    expect(rows[0]?.fragments[0]?.text).toBe("1,240.50¹");
  });

  test("a PDF's raised footnote digit at the row's own size doesn't join the number", () => {
    const rows = textLayerRows([
      { str: "1,240.50", transform: [10, 0, 0, 10, 300, 684], width: 44, height: 10 },
      { str: "1", transform: [10, 0, 0, 10, 344, 687], width: 4, height: 10 },
    ]);
    expect(rows[0]?.fragments[0]?.text).toBe("1,240.50¹");
  });














  test("a PDF row that says a value beside a label is not a heading", () => {
    const at = [72, 250, 310];
    const rows = [
      ["Item", "Description", "Units"],
      ["", "Opening stock", "2045"],
      ["Purchases", "Bought", "2,000"],
      ["Closing", "Stock", "1,800"],
    ];
    const items = rows.flatMap((cells, index) =>
      cells.flatMap((text, column) =>
        text
          ? [
              {
                str: text,
                transform: [10, 0, 0, 10, at[column] ?? 72, 600 - index * 16],
                width: 40,
                height: 10,
              },
            ]
          : [],
      ),
    );
    const [table] = pageTables(textLayerRows(items)).tables;
    expect(table?.headings).toEqual(["Item", "Description", "Units"]);
    expect(table?.rows.map((row) => row[2])).toEqual(["2045", "2,000", "1,800"]);
  });

  test("a PDF labelled row with a blank under a heading is the body's", () => {
    const at = [72, 250, 310];
    const rows = [
      ["", "Description", "Cost"],
      ["Design", "Draft"],
      ["Surveys", "Paid", "1,200"],
      ["Drawings", "Paid", "900"],
    ];
    const items = rows.flatMap((cells, index) =>
      cells.flatMap((text, column) =>
        text
          ? [
              {
                str: text,
                transform: [10, 0, 0, 10, at[column] ?? 72, 600 - index * 16],
                width: 40,
                height: 10,
              },
            ]
          : [],
      ),
    );
    const [table] = pageTables(textLayerRows(items)).tables;
    expect(table?.headings[0]).toBe("");
    expect(table?.rows.map((row) => row[0])).toEqual(["Design", "Surveys", "Drawings"]);
  });

  test("a page's labelled row with a blank under an unmerged heading keeps the years", () => {
    const items = [
      { str: "Revenue", transform: [10, 0, 0, 10, 250, 600], width: 160, height: 10 },
      { str: "Margin", transform: [10, 0, 0, 10, 450, 600], width: 40, height: 10 },
      { str: "Region", transform: [10, 0, 0, 10, 72, 584], width: 40, height: 10 },
      { str: "2024", transform: [10, 0, 0, 10, 250, 584], width: 24, height: 10 },
      { str: "2023", transform: [10, 0, 0, 10, 350, 584], width: 24, height: 10 },
      { str: "Alpha", transform: [10, 0, 0, 10, 72, 568], width: 30, height: 10 },
      { str: "1,500", transform: [10, 0, 0, 10, 250, 568], width: 26, height: 10 },
      { str: "1,200", transform: [10, 0, 0, 10, 350, 568], width: 26, height: 10 },
      { str: "12%", transform: [10, 0, 0, 10, 450, 568], width: 18, height: 10 },
      { str: "Beta", transform: [10, 0, 0, 10, 72, 552], width: 26, height: 10 },
      { str: "900", transform: [10, 0, 0, 10, 250, 552], width: 18, height: 10 },
      { str: "660", transform: [10, 0, 0, 10, 350, 552], width: 18, height: 10 },
      { str: "9%", transform: [10, 0, 0, 10, 450, 552], width: 16, height: 10 },
    ];
    const [table] = pageTables(textLayerRows(items)).tables;
    expect(table?.headings.join(" ")).toContain("2023");
    expect(table?.rows.map((row) => row[2])).toEqual(["1,200", "660"]);
  });









});

describe("a scanned page whose read fails (#448)", { timeout: 60_000 }, () => {
  test("keeps no table from its text layer", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, {
      textRecognitionModelSource: NO_MODEL_FILES,
      textRecognizer: createFakeTextRecognizer({
        script: { pages: { 1: { fail: "The recognizer couldn't read the page." } } },
      }),
    });
    const at = [72, 300] as const;
    const placed = [
      ["Item", "Amount"],
      ["Pumps", "1,200"],
      ["Fences", "900"],
    ].flatMap((cells, index) =>
      cells.map((text, column) => ({ text, x: at[column] ?? 72, y: 700 - index * 16 })),
    );
    const sources = await createTempDataFolder();
    const [control, document] = await addAndProcess(core, [
      await writeSourceFile(sources, "Readable table.pdf", buildPdf([{ placed }])),
      await writeSourceFile(
        sources,
        "Unread scan.pdf",
        buildPdf([{ scan: readFileSync(join(SCANS, "table.jpg")), placed }]),
      ),
    ]);
    await core.close();
    const labelsOf = (id: string) =>
      queryDatabase<{ label: string | null }>(
        dataDir,
        "SELECT label FROM document_pages WHERE document_id = ? AND deleted_at IS NULL",
        [id],
      ).map((page) => page.label ?? "");
    // The same text layer's table is found on a page that has no scan, so the scan's own read is
    // what removes it.
    expect(labelsOf(control?.id ?? "").some((label) => label.includes('"tables":['))).toBe(true);
    const labels = labelsOf(document?.id ?? "");
    expect(labels.some((label) => label.includes('"unread":true'))).toBe(true);
    expect(labels.some((label) => label.includes('"tables":['))).toBe(false);
  });
});

describe("a table with more rows than an Analysis reads (#448)", { timeout: 60_000 }, () => {
  test("is cut at the Analysis's limit, not thrown on", () => {
    const rows = [
      ["Item", "Amount"],
      ...Array.from({ length: 200_000 }, (_, at) => [`Item ${at}`, String(at)]),
    ];
    expect(cellTable(rows)?.rows).toHaveLength(200_000);
    const cells = new Map(rows.map((row, index) => [index + 1, row]));
    const read = readRange(cells, { firstRow: 1, lastRow: null, firstColumn: 0, lastColumn: null });
    expect(read?.rows).toHaveLength(20_000);
    expect(read?.rowCount).toBe(200_000);
  });
});

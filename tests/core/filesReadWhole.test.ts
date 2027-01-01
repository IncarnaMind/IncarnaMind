/**
 * Every word and figure of a file is read, once and in its place (#5198): the rules the made files
 * of givenFiles.test.ts led to, one small file each, read through the core.
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { Core, Document } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { xlsxPackage } from "../helpers/office";
import { buildPdf } from "../helpers/pdf";
import { pptxOf, sp, txBody } from "../helpers/pptx";
import { paragraph, run, table, textBox, wordFile } from "../helpers/word";

let core: Core;
let folder: string;
beforeEach(async () => {
  core = startCore(await createTempDataFolder());
  folder = await createSourceFolder();
});
afterEach(() => core.close());

async function added(name: string, contents: string | Uint8Array): Promise<Document> {
  const [document] = await addAndProcess(core, [await writeSourceFile(folder, name, contents)]);
  if (document?.status !== "ready") throw new Error(`${name} is ${document?.status}.`);
  return document;
}

async function read(name: string, contents: string | Uint8Array): Promise<string[]> {
  const { pages } = await core.readDocumentText((await added(name, contents)).id);
  return pages.map(({ text }) => text);
}

const CODES = [
  "h:mm",
  "[h]:mm",
  "yyyy-mm-dd h:mm",
  '[<=100]0.0"%";#,##0',
  '0!.0,"万"',
  '#,##0" t"',
  '"Ref 1. "0.##',
  "0.#",
];
const styles = `<numFmts count="${CODES.length}">${CODES.map((code, at) => `<numFmt numFmtId="${170 + at}" formatCode="${code.replaceAll('"', "&quot;").replaceAll("<", "&lt;")}"/>`).join("")}</numFmts><cellXfs count="${CODES.length + 1}"><xf numFmtId="0"/>${CODES.map((_, at) => `<xf numFmtId="${170 + at}" applyNumberFormat="1"/>`).join("")}</cellXfs>`;

type CellInput =
  | string
  | number
  | { value: number; code: (typeof CODES)[number] }
  | { error: string };

const cellXml = (ref: string, cell: CellInput) => {
  if (typeof cell === "string")
    return cell === "" ? "" : `<c r="${ref}" t="inlineStr"><is><t>${cell}</t></is></c>`;
  if (typeof cell === "number") return `<c r="${ref}"><v>${cell}</v></c>`;
  if ("error" in cell) return `<c r="${ref}" t="e"><v>${cell.error}</v></c>`;
  return `<c r="${ref}" s="${CODES.indexOf(cell.code) + 1}"><v>${cell.value}</v></c>`;
};

/** A workbook of one sheet, its rows from the first; an empty row is left out of the file. */
const sheet = (rows: readonly (readonly CellInput[])[], merges: readonly string[] = []) =>
  xlsxPackage({
    sheets: [
      {
        name: "Harbour",
        xml: `<sheetData>${rows
          .map((cells, at) =>
            cells.length === 0
              ? ""
              : `<row r="${at + 1}">${cells.map((cell, column) => cellXml(`${String.fromCharCode(65 + column)}${at + 1}`, cell)).join("")}</row>`,
          )
          .join(
            "",
          )}</sheetData>${merges.length > 0 ? `<mergeCells>${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>` : ""}`,
      },
    ],
    styles,
  });

const FILLER = "a line about the harbour and the ships that call there every week of the year";

describe("a workbook", () => {
  // protects=a cell reads as Excel shows it; fails_when=a time reads as a day in 1899, a unit or a format's condition is lost, or a file's own return sign is read as words
  test("times, durations, formats with a unit or a condition, and returns another program left", async () => {
    const [text = ""] = await read(
      "Cells.xlsx",
      sheet([
        ["Item", "Value"],
        ["Leaves 开船", { value: 0.585416666666667, code: "h:mm" }],
        ["Hours 工时", { value: 2.3125, code: "[h]:mm" }],
        ["Arrived 到港", { value: 46023.5, code: "yyyy-mm-dd h:mm" }],
        ["Share 占比", { value: 41.25, code: '[<=100]0.0"%";#,##0' }],
        ["Income 收入", { value: 163500, code: '0!.0,"万"' }],
        ["Cargo 货物", { value: 1204.4, code: '#,##0" t"' }],
        ["Two_x000D_\nlines", 7],
      ]),
    );
    expect(text.split("\n")).toEqual([
      "Item\tValue",
      "Leaves 开船\t14:03",
      "Hours 工时\t55:30",
      "Arrived 到港\t2026-01-01 12:00:00",
      "Share 占比\t41.3%",
      "Income 收入\t16.4万",
      "Cargo 货物\t1,204 t",
      "Two lines\t7",
    ]);
  });

  // protects=a format's own words keep their marks; fails_when=the full stop of "Ref 1." goes with the point of a whole number
  test("a format's own full stop", async () => {
    const [text = ""] = await read(
      "Words.xlsx",
      sheet([
        ["Item", "Value"],
        ["Whole 整数", { value: 5, code: '"Ref 1. "0.##' }],
        ["Part 小数", { value: 4.6, code: '"Ref 1. "0.##' }],
        ["Rounded up", { value: 9.5, code: "0.#" }],
      ]),
    );
    expect(text.split("\n")).toEqual([
      "Item\tValue",
      "Whole 整数\tRef 1. 5",
      "Part 小数\tRef 1. 4.6",
      "Rounded up\t9.5",
    ]);
  });

  const long = (count: number, row: (at: number) => CellInput[]) =>
    Array.from({ length: count }, (_, at) => row(at));

  // protects=a figure far down a sheet keeps the words that head its column, both rows of them, and its own table's; fails_when=a later part has one heading row of two, none where they are years, or the first table's over the second
  test("each part of a long sheet repeats its own table's heading rows", async () => {
    const parts = await read(
      "Two tables.xlsx",
      sheet(
        [
          ["", "上半年", "", "下半年", ""],
          ["项目", 2025, 2026, 2027, 2028],
          ...long(60, (at) => [`${FILLER} ${at}`, 1000 + at, 2000 + at, 3000 + at, 4000 + at]),
          [],
          ["Berth", "Budget", "Actual"],
          ...long(60, (at) => [`${FILLER}, berth ${at}`, 5000 + at, 6000 + at]),
        ],
        ["B1:C1", "D1:E1"],
      ),
    );
    expect(parts.length).toBeGreaterThan(3);
    for (const part of parts) {
      const lines = part.split("\n");
      if (part.includes("berth"))
        expect(lines[0]?.split("\t").slice(0, 3)).toEqual(["Berth", "Budget", "Actual"]);
      else expect(lines[1]).toBe("项目\t2025\t2026\t2027\t2028");
      if (/^港|\t下半年/m.test(part)) expect(lines[0]).toContain("上半年");
    }
    expect(parts.filter((part) => !part.includes("berth"))).not.toHaveLength(1);
  });

  // protects=a merged region name is read again where its rows go on in the next part, and a Citation there opens the merged cell; fails_when=the rows stand under no region, or the Citation opens a row that doesn't hold it
  test("a merged row label goes on into the next part", async () => {
    const document = await added(
      "Regions.xlsx",
      sheet(
        [
          ["Region", "Item", "Amount"],
          ["南区 South", `${FILLER} 0`, 100],
          ...long(80, (at) => ["", `${FILLER} ${at + 1}`, 101 + at]),
        ],
        ["A2:A82"],
      ),
    );
    const { pages } = await core.readDocumentText(document.id);
    expect(pages.length).toBeGreaterThan(1);
    for (const { text } of pages) expect(text.match(/南区 South/g)).toHaveLength(1);
    const cited = await core.citeSelection({
      documentId: document.id,
      parts: [{ unit: 2, text: "南区 South" }],
    });
    expect(cited).toMatchObject({ check: "found", location: { kind: "rows", from: 2, to: 2 } });
  });

  // protects=a Citation of a row whose cell holds an error is the whole row; fails_when="#DIV/0!" ends it as a sentence would, and the figures after it stand without their row's name
  test("an error value doesn't end its row", async () => {
    const document = await added(
      "Errors.xlsx",
      sheet([
        ["Crane", "Share", "Lifts"],
        ["Crane 12 起重机", { error: "#DIV/0!" }, 24284],
        ["Crane 13 起重机", 4, 24285],
      ]),
    );
    const [found] = await core.searchPassages("Crane 12", { documentIds: [document.id] });
    const cited = await core.citePassage({
      passageId: found?.passageId ?? "",
      text: "Crane 12 lifts 24284",
    });
    expect(cited?.quote).toBe("Crane 12 起重机\t#DIV/0!\t24284");
  });

  // protects=each part of a long table names its columns; fails_when=a first row of data that holds an error, or words for a figure not known yet, is taken for the headings and repeated in their place
  test.each([
    ["an error", { error: "#DIV/0!" }],
    ["words for its figure", "TBC 待定"],
  ])("%s in the first row under the headings", async (name, unknown) => {
    const parts = await read(
      `First ${name}.xlsx`,
      sheet([
        ["", "Forecast 预测", "Note 备注"],
        ["Crane 1 起重机", unknown, FILLER],
        ["Crane 0 起重机", unknown, FILLER],
        ...Array.from({ length: 80 }, (_, at) => [`Crane ${at + 2} 起重机`, 24284 + at, FILLER]),
      ]),
    );
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts)
      expect(part.split("\n")[0]?.split("\t").slice(1, 3)).toEqual(["Forecast 预测", "Note 备注"]);
  });
});

describe("a CSV", () => {
  // protects=its cells are cells whatever stands above them or between them; fails_when=a title line or a separator the reader doesn't expect makes one column of the table
  test.each([
    ["a line that names its separator", "sep=;\nItem;Amount\n起重机;1,204\nQuay;99\n"],
    ["bars between its cells", "Item|Amount\n起重机|1,204\nQuay|99\n"],
    ["a title above its table", "Harbour accounts\nItem\tAmount\n起重机\t1,204\nQuay\t99\n"],
  ])("with %s", async (name, contents) => {
    const [text] = await read(`${name}.csv`, contents);
    expect(text).toContain("Item\tAmount\n起重机\t1,204\nQuay\t99");
    expect(text).not.toContain("sep=");
  });

  test("with quotation marks after a comma inside its tabbed cells", async () => {
    const [text] = await read("Ropes.csv", 'id\tnote\n1\tsize 6,"large"\n2\tsize 7,"small 小"\n');
    expect(text).toContain('id\tnote\n1\tsize 6,"large"\n2\tsize 7,"small 小"');
  });
});

describe("a Word file", () => {
  const control = (inside: string) =>
    `<w:sdt><w:sdtPr><w:text/></w:sdtPr><w:sdtContent>${inside}</w:sdtContent></w:sdt>`;
  const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`;
  const grid = (rows: string) =>
    table([["Item", "Amount", "Change"]]).replace("</w:tbl>", `${rows}</w:tbl>`);

  // protects=a form's cells and paragraphs are read where they stand; fails_when=a cell in a content control is lost and the row's next figure stands under its heading
  test("cells, rows and paragraphs inside content controls and custom XML", async () => {
    const [text] = await read(
      "Form.docx",
      wordFile({
        body: [
          grid(
            `<w:tr>${cell("起重机")}${control(cell("1,204"))}${cell("12%")}</w:tr>${control(`<w:tr>${cell("Quay")}${cell("99")}${cell("3%")}</w:tr>`)}`,
          ),
          `<w:customXml w:uri="x" w:element="y">${paragraph("The berth is dredged in 2027.")}</w:customXml>`,
        ].join(""),
      }),
    );
    expect(text).toContain("Item\tAmount\tChange\n起重机\t1,204\t12%\nQuay\t99\t3%");
    expect(text).toContain("The berth is dredged in 2027.");
  });

  // protects=words moved with tracked changes are read once, where they went, and a raised number or a text box stays apart from the figure beside it; fails_when=they are read twice, or "67,508" with a note's 2 reads 67,5082
  test("moved words, raised numbers and a text box", async () => {
    const who = `w:id="7" w:author="Reviewer" w:date="2026-10-02T09:00:00Z"`;
    const text = (
      await read(
        "Moved.docx",
        wordFile({
          body: [
            `<w:p><w:moveFrom ${who}>${run("Moved 移动 31,007.")}</w:moveFrom></w:p>`,
            paragraph("In between."),
            `<w:p><w:moveTo ${who}>${run("Moved 移动 31,007.")}</w:moveTo></w:p>`,
            paragraph(
              `${run("Income 67,508")}${run("2", { vertical: "superscript" })}${run(" in March")}`,
            ),
            paragraph(`${run("Costs 22,503")}${textBox(["46,336 in the box"])}`),
          ].join(""),
        }),
      )
    ).join("\n");
    expect(text.match(/31,007/g)).toHaveLength(1);
    expect(text).toContain("Income 67,508² in March");
    expect(text).toMatch(/22,503\n+46,336 in the box/);
  });
});

describe("a deck", () => {
  // protects=a table's row stays one row with its cells in their columns; fails_when=a line break in a cell starts a new row, or a tab in one makes a column
  test("a line break and a tab inside a table's cells", async () => {
    const cell = (inside: string) =>
      `<a:tc><a:txBody><a:bodyPr/><a:p>${inside}</a:p></a:txBody><a:tcPr/></a:tc>`;
    const words = (text: string) => `<a:r><a:t>${text}</a:t></a:r>`;
    const row = (cells: string) => `<a:tr h="370840">${cells}</a:tr>`;
    const rows = [
      row(cell(words("Item")) + cell(words("Amount")) + cell(words("Change"))),
      row(
        cell(`${words("起重机")}<a:br/>${words("12")}`) +
          cell(words("1,204\tt")) +
          cell(words("3%")),
      ),
    ].join("");
    const frame = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="6000000" cy="1000000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="1"/><a:gridCol w="1"/><a:gridCol w="1"/></a:tblGrid>${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const title = sp({ body: txBody(`<a:p>${words("Cranes")}</a:p>`) });
    const [text] = await read("Cranes.pptx", pptxOf({ slides: [{ shapes: `${title}${frame}` }] }));
    expect(text).toContain("Item\tAmount\tChange\n起重机 12\t1,204 t\t3%");
  });
});

describe("a PDF", () => {
  // protects=what stands at the foot of every page is read where it says something of that page; fails_when=an invoice's total is dropped as a running line because other pages have one too
  test("a total at the foot of every page is no running line", async () => {
    const totals = ["1,204.50", "873.00", "99.10", "4,410.75"];
    const pages = await read(
      "Invoices.pdf",
      buildPdf(
        totals.map((total, at) => ({
          lines: [`Invoice for berth ${"ABCD"[at]}`, "Dredging of the berth", `Total ${total}`],
        })),
      ),
    );
    totals.forEach((total, at) => {
      expect(pages[at]).toContain(`Total ${total}`);
    });
  });
});

const page = (body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>Fees</title></head><body><main><article><h1>Fees 费用</h1><p>${"The harbour sets its fees once a year, and every ship pays them on arrival. ".repeat(6)}</p>${body}</article></main></body></html>`;

describe("a web page", () => {
  // protects=a figure of a page's table stands whole in its own column; fails_when=a raised note's number joins it, a cell's two paragraphs run together, or a row beside a merged cell moves a column
  test("raised marks, paragraphs in a cell and merged cells", async () => {
    const text = (
      await read(
        "Table.html",
        page(
          `<table><tr><th>Region</th><th>Item</th><th>2025</th></tr><tr><td rowspan="2">南区</td><td>Quay</td><td>16,900<sup>1</sup></td></tr><tr><td>起重机</td><td><p>82,171.50</p><p>67,517</p></td></tr></table>`,
        ),
      )
    )
      .join("\n")
      .replaceAll(" | ", "\t");
    expect(text).toContain("Quay\t16,900¹");
    expect(text).toMatch(/南区\t起重机\t82,171\.50 67,517/);
  });

  // protects=a cell stands under its own column's name; fails_when=a merged cell runs on into the next body of rows, or words about a span are read as one
  test("a merged cell ends with its body of rows", async () => {
    const text = (
      await read(
        "Bodies.html",
        page(
          `<table><thead><tr><th>Region</th><th>Fee</th></tr></thead><tbody><tr><td rowspan="0">北区</td><td>10,125</td></tr><tr><td>11,250</td></tr></tbody><tbody><tr><td title="as if colspan=3">South</td><td>20,375</td></tr></tbody></table>`,
        ),
      )
    )
      .join("\n")
      .replaceAll(" | ", "\t");
    expect(text).toContain("北区\t11,250");
    expect(text).toMatch(/^South\t20,375$/m);
  });

  // protects=a small page whose cells claim thousands of rows is read at once; fails_when=its spans fill rows past the table's limit
  test("a cell said to span every row and column", async () => {
    const text = (
      await read(
        "Spans.html",
        page(
          `<table><tr><td colspan="1000" rowspan="65534">Wide 宽</td></tr>${"<tr><td>1</td></tr>".repeat(9_999)}</table>`,
        ),
      )
    ).join("\n");
    expect(text).toContain("Wide 宽");
    expect(text.length).toBeLessThan(2_000_000);
  });

  // protects=a small page with one tall cell far to the right, or one endless word in a tag, is read at once; fails_when=each row is filled up to the tall cell past the table's limit, or the word is looked through from each of its letters
  test("a tall cell far to the right, and a tag with one endless word", async () => {
    const pages = await read(
      "Sparse.html",
      page(
        `<table><tr>${"<td>1</td>".repeat(1_000)}<td rowspan="9000">Tall 高</td></tr>${"<tr><td>2</td></tr>".repeat(8_999)}</table><table><tr><td ${"x".repeat(200_000)} colspan="2">Quay 7,125</td></tr></table>`,
      ),
    );
    const text = pages.join("\n");
    expect(text).toContain("Tall 高");
    expect(text).toContain("Quay 7,125");
    expect(text.length).toBeLessThan(2_000_000);
  });

  // protects=words the browser's own search opens are read with what opens inside them; fails_when=an accordion inside such a part is left out
  test("an accordion inside a part the browser's search opens", async () => {
    const text = (
      await read(
        "Search.html",
        page(
          `<section hidden="until-found"><p>押金 Deposits are kept for a year.</p><button aria-expanded="false" aria-controls="a">Refunds</button><div id="a" hidden><p>Refunds take 14 days.</p></div></section>`,
        ),
      )
    ).join("\n");
    expect(text).toContain("押金 Deposits");
    expect(text).toContain("Refunds take 14 days.");
  });

  const panels = page(
    `<div role="tablist"><button role="tab" aria-controls="a" aria-selected="true">2025</button><button role="tab" aria-controls="b">2026</button></div>
     <div id="a" role="tabpanel"><p>A small boat pays £41 a night.</p></div>
     <div id="b" role="tabpanel" hidden><p>A small boat pays £45 a night.</p></div>
     <h3><button aria-expanded="false" aria-controls="c">退款 Refunds</button></h3>
     <div id="c" hidden><p>退款需要 14 天。</p></div>
     <button aria-haspopup="true" aria-controls="m">Menu</button><div id="m" role="menu" hidden><a href="/x">Moorings 77</a></div>
     <button aria-controls="k">Manage choices</button><div id="k" class="cookie-banner" hidden><p>We use cookies to measure visits 88. Accept all cookies or manage your cookie choices.</p></div>
     <div id="orphan" hidden><p>Old fee £12.</p></div><a hidden href="#orphan">Show</a>`,
  );

  // protects=what a reader can open on a page belongs to it, with the words that open it, and what only the site needs doesn't; fails_when=2026's fee is missing or stands under 2025's with nothing to tell them apart, or a menu, a cookie notice or words nothing opens are read
  test("tabs and accordions are read under their names, menus and notices are not", async () => {
    const text = (await read("Tabs.html", panels)).join("\n");
    const at = (words: string) => text.indexOf(words);
    expect(at("2025")).toBeGreaterThan(-1);
    expect(at("£41")).toBeGreaterThan(at("2025"));
    expect(at("2026")).toBeGreaterThan(at("£41"));
    expect(at("£45")).toBeGreaterThan(at("2026"));
    expect(at("退款 Refunds")).toBeGreaterThan(at("£45"));
    expect(at("14 天")).toBeGreaterThan(at("退款 Refunds"));
    for (const words of ["Moorings 77", "visits 88", "£12"]) expect(text).not.toContain(words);
  });
});

describe("a long table in Markdown and on a page", () => {
  const rows = Array.from({ length: 150 }, (_, at) => [`${FILLER} ${at}`, `${1000 + at}`]);

  // protects=a figure in a later part of a long table keeps its column's name; fails_when=only the first part has the heading row
  test.each([
    [
      "Long.md",
      `# 费用\n\n| Item | 金额 2026 |\n|---|---|\n${rows.map((cells) => `| ${cells.join(" | ")} |`).join("\n")}\n`,
    ],
    [
      "Long.html",
      page(
        `<table><tr><th>Item</th><th>金额 2026</th></tr>${rows.map((cells) => `<tr>${cells.map((each) => `<td>${each}</td>`).join("")}</tr>`).join("")}</table>`,
      ),
    ],
  ])("%s", async (name, contents) => {
    const document = await added(name, contents);
    const { pages } = await core.readDocumentText(document.id);
    const parts = pages.filter(({ text }) => text.includes(FILLER));
    expect(parts.length).toBeGreaterThan(1);
    for (const { text, label } of parts)
      expect(text.includes("金额 2026") || JSON.stringify(label).includes("金额 2026")).toBe(true);
  });
});

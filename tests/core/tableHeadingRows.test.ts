/**
 * Which rows of a Word file's or a deck's table head its columns (#3318): a table of labels and
 * values with no heading row keeps its first row as a row, and a table with a real heading row is
 * headed as before.
 */
import { describe, expect, test } from "vitest";
import { documentTableInput } from "../../src/core/analysis/documentTables";
import { slideBlocks } from "../../src/core/answers/checks/verifySlides";
import { extractDocx } from "../../src/core/documents/formats/docx";
import { cellTable, headingRowsOf, withoutFootnoteMark } from "../../src/core/documents/tableCells";
import { wordFile } from "../helpers/word";

const KEY_FACTS = [
  ["Founded", "2019"],
  ["Head office", "Port Ellery"],
  ["Chair", "Dana Reyes"],
  ["Staff", "240"],
];

describe("a table of labels and values with no heading row (#3318)", () => {
  // protects=a table of labels and values keeps every row as a row, none said under another row's cells (#3318); fails_when=its first row, a year beside a label, is read as the columns' headings
  test.each([
    ["a year", KEY_FACTS],
    [
      "a year, three rows",
      [
        ["Founded", "2019"],
        ["Head office", "Port Ellery"],
        ["Staff", "240"],
      ],
    ],
    [
      "a date",
      [
        ["Opened", "2019-03-01"],
        ["Head office", "Port Ellery"],
        ["Chair", "Dana Reyes"],
        ["Staff", "240"],
      ],
    ],
    [
      "a year in Chinese",
      [
        ["成立年份", "2019"],
        ["总部", "东港"],
        ["董事长", "林岚"],
        ["员工人数", "240"],
      ],
    ],
    [
      "Founded 2022",
      [
        ["Founded", "2022"],
        ["Head office", "Port Ellery"],
        ["Chair", "Dana Reyes"],
        ["Staff", "240"],
      ],
    ],
    [
      "a date in Chinese",
      [
        ["成立日期", "2022-03-01"],
        ["总部", "东港"],
        ["董事长", "林岚"],
        ["员工人数", "240"],
      ],
    ],
  ])("with %s in its first row has no heading row", (_name, rows) => {
    expect(headingRowsOf(rows)).toBe(0);
  });

  test("its rows are read as rows of the table, with no headings", () => {
    const read = cellTable(KEY_FACTS);
    expect(read?.headings).toEqual(["", ""]);
    expect(read?.rows).toEqual(KEY_FACTS);
  });

  test("a deck's table of the same shape checks every row, with no heading above them", () => {
    const blocks = slideBlocks([
      {
        number: 1,
        hidden: false,
        title: "Key facts",
        blocks: [],
        tables: [KEY_FACTS],
        charts: [],
        images: [],
        notes: [],
        boxes: [],
      },
    ]);
    const table = blocks.find((block) => block.node.type === "table");
    const rows = table?.node.content ?? [];
    expect(rows.map((row) => row.content?.map((cell) => cell.type))).toEqual(
      KEY_FACTS.map(() => ["tableCell", "tableCell"]),
    );
    expect(rows.map((row) => row.content?.[0]?.content?.[0]?.content?.[0]?.text)).toEqual(
      KEY_FACTS.map(([label]) => label),
    );
  });
});

describe("a table with a real heading row (#3318)", () => {
  const headed: [string, string[][], number][] = [
    [
      "years over figures",
      [
        ["Region", "2023", "2024"],
        ["North", "1,200", "1,500"],
        ["South", "660", "900"],
      ],
      1,
    ],
    [
      "one year over figures",
      [
        ["Region", "2024"],
        ["North", "1,500"],
        ["South", "900"],
        ["East", "700"],
      ],
      1,
    ],
    [
      "years over figures with a placeholder and a blank",
      [
        ["Region", "2023", "2024"],
        ["North", "1,200", "n/a"],
        ["South", "—", "900"],
        ["East", "", "700"],
      ],
      1,
    ],
    [
      "years over figures with one word among many figures",
      [
        ["Region", "2023", "2024"],
        ["North", "1,200", "1,500"],
        ["South", "see note", "900"],
        ["East", "300", "700"],
        ["West", "410", "520"],
      ],
      1,
    ],
    [
      "one year over figures with a word among them",
      [
        ["Region", "2024"],
        ["North", "1,500"],
        ["South", "see note"],
        ["East", "700"],
        ["West", "520"],
      ],
      1,
    ],
    [
      "two years over figures, one column with a word beside a figure",
      [
        ["Region", "2023", "2024"],
        ["North", "1,200", "1,500"],
        ["South", "see note", "900"],
      ],
      1,
    ],
    [
      "words over figures",
      [
        ["Region", "Sales"],
        ["North", "1,200"],
        ["South", "660"],
      ],
      1,
    ],
    [
      "a year row over a units row",
      [
        ["", "2023", "2024"],
        ["", "£m", "£m"],
        ["North", "1.2", "1.5"],
        ["South", "0.7", "0.9"],
      ],
      2,
    ],
    [
      "a title row over a year row",
      [
        ["", "Revenue", "Revenue"],
        ["", "2023", "2024"],
        ["North", "1.2", "1.5"],
        ["South", "0.7", "0.9"],
      ],
      2,
    ],
    [
      "dates over figures",
      [
        ["Site", "2024-01-31", "2024-02-29"],
        ["North", "12", "15"],
        ["South", "7", "9"],
      ],
      1,
    ],
    [
      "year and Actual 2 over cells with units, footnote marks and two figures (seed 15031786)",
      [
        ["Region", "Item", "2022", "Actual 2", "Budget 3"],
        ["North", "Steel", "59.68", "14,827.00²", "100.00"],
        ["South", "Grain", "82021.21 t", "37,883.00 €", "200.00"],
        ["East", "Fuel", "91771元²", "82021.21 t²", "300.00"],
        ["West", "Delta", "+50.9% 59,470", "59,470 (+50.9%)", "400.00"],
      ],
      1,
    ],
    [
      "Chinese table with year, date and plain headings over units, footnote marks and two figures",
      [
        ["区域", "项目", "2022", "2023-03-31", "实际"],
        ["华东", "钢材", "82021.21 t", "12.5 吨", "37,883.00 €"],
        ["华南", "燃料", "91771元²", "5.2万元*", "1,200 / 1,500"],
        ["华北", "同比", "+50.9% 59,470", "59,470 (+50.9%)", "420.00"],
      ],
      1,
    ],
  ];

  // protects=a table with a heading row is headed as before, a year over a column of figures still names it (#3318); fails_when=the rule for a table with no heading row takes a real heading row for a row of values
  test.each(headed)("%s stays headed", (_name, rows, count) => {
    expect(headingRowsOf(rows)).toBe(count);
    const read = cellTable(rows);
    expect(read?.rows).toHaveLength(rows.length - count);
    expect(read?.headings[0]).toBe(rows[0]?.[0] ?? "");
  });

  test("withoutFootnoteMark strips footnote marks after units and currencies without stripping area exponents", () => {
    expect(withoutFootnoteMark("91771元²")).toEqual({ text: "91771元", mark: "²" });
    expect(withoutFootnoteMark("82021.21 t²")).toEqual({ text: "82021.21 t", mark: "²" });
    expect(withoutFootnoteMark("37,883.00 €*")).toEqual({ text: "37,883.00 €", mark: "*" });
    expect(withoutFootnoteMark("100 m²")).toEqual({ text: "100 m²", mark: "" });
    expect(withoutFootnoteMark("50 km²")).toEqual({ text: "50 km²", mark: "" });
  });

  test("Analysis documentTableInput reads the column labels and keeps 2022 out of the data rows", async () => {
    const cell = (t: string) => `<w:tc><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`;
    const row = (cells: string[]) => `<w:tr>${cells.map(cell).join("")}</w:tr>`;
    const bytes = wordFile({
      body:
        `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
        row(["Region", "Item", "2022", "Actual 2"]) +
        row(["North", "Steel", "59.68", "100.00"]) +
        row(["South", "Grain", "82021.21 t", "200.00"]) +
        row(["East", "Fuel", "91771元²", "300.00"]) +
        row(["West", "Delta", "+50.9% 59,470", "400.00"]) +
        `</w:tbl>`,
    });
    const extracted = await extractDocx(bytes);
    const unit = extracted.units[0];
    if (!unit) throw new Error("Missing extracted unit");
    expect(unit.label?.tables?.[0]?.headings).toEqual(["Region", "Item", "2022", "Actual 2"]);
    const read = documentTableInput(
      "t",
      {},
      {
        passageId: "p1",
        text: unit.text,
        documentId: "d1",
        documentName: "Report.docx",
        documentKind: "docx",
        contentHash: "h1",
        documentDeleted: false,
        notCited: false,
        citedBy: null,
        yourNoteAt: null,
        pageFrom: 1,
        pageTo: 1,
      },
      [{ page: 1, kind: "section", text: unit.text, label: unit.label }],
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.job.columns).toEqual(["Region", "Item", "2022", "Actual 2"]);
    expect(read.job.rows).toHaveLength(4);
    expect(read.job.rows[0]?.[2]).toBe(59.68);
  });
});

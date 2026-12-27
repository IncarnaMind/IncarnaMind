/**
 * Which rows of a Word file's or a deck's table head its columns (#3318): a table of labels and
 * values with no heading row keeps its first row as a row, and a table with a real heading row is
 * headed as before.
 */
import { describe, expect, test } from "vitest";
import { documentTableInput } from "../../src/core/analysis/documentTables";
import { slideBlocks } from "../../src/core/answers/checks/verifySlides";
import { extractDocx } from "../../src/core/documents/formats/docx";
import { cellTable, headingRowsOf } from "../../src/core/documents/tableCells";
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
    [
      "a list of facts with units",
      [
        ["Built", "2019"],
        ["Length", "120 m"],
        ["Weight", "40 t"],
      ],
    ],
    [
      "a list of facts with units and a plain figure",
      [
        ["Built", "2019"],
        ["Length", "120 m"],
        ["Weight", "40 t"],
        ["Power", "500 kW"],
        ["Staff", "240"],
      ],
    ],
    [
      "a list of facts with units in Chinese",
      [
        ["建成年份", "2019"],
        ["航程", "120 km"],
        ["载重", "40 吨"],
        ["船员", "24"],
      ],
    ],
    [
      "a four-column list of facts with units",
      [
        ["Built", "2019", "Class", "Cargo"],
        ["Length", "120 m", "Crew", "18"],
        ["Weight", "40 t", "Boats", "2"],
      ],
    ],
    [
      "two label-value pairs with years and units",
      [
        ["Built", "2019", "Purchased", "2020"],
        ["Length", "120 km", "Power", "500 kW"],
        ["Weight", "40 t", "Capacity", "100 kg"],
        ["Speed", "18", "Crew", "24"],
        ["Staff", "24", "Boats", "2"],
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
        ["华东", "钢材", "82021.21 t", "12.5 吨", "67554000元"],
        ["华南", "燃料", "91771元²", "5.2万元*", "1,200 / 1,500"],
        ["华北", "同比", "+50.9% 59,470", "59,470 (+50.9%)", "420.00"],
      ],
      1,
    ],
    [
      "rate shock headings in bps over figures",
      [
        ["Rate shock", "+100 bps", "+200 bps"],
        ["Fixed", "-120", "-240"],
        ["Floating", "45", "90"],
      ],
      1,
    ],
    [
      "parcel weight headings in kg over prices",
      [
        ["Parcel", "5 kg", "10 kg", "20 kg"],
        ["Local", "12", "18", "28"],
        ["Express", "24", "34", "52"],
      ],
      1,
    ],
    [
      "age band headings with slashes over counts",
      [
        ["Age", "18 / 24", "25 / 34"],
        ["North", "420", "680"],
        ["South", "310", "540"],
      ],
      1,
    ],
    [
      "distance headings in km over fares",
      [
        ["Route", "5 km", "10 km", "20 km"],
        ["Standard", "4.50", "7.00", "11.50"],
        ["Peak", "6.00", "9.50", "15.00"],
      ],
      1,
    ],
    [
      "load headings in t over charges",
      [
        ["Load", "5 t", "10 t", "20 t"],
        ["Port A", "180", "320", "590"],
        ["Port B", "210", "370", "680"],
      ],
      1,
    ],
    [
      "power headings in kW over costs",
      [
        ["Tariff", "5 kW", "10 kW", "20 kW"],
        ["Day", "0.24", "0.22", "0.19"],
        ["Night", "0.14", "0.13", "0.11"],
      ],
      1,
    ],
    [
      "empty first cell over weight headings in kg",
      [
        ["", "5 kg", "10 kg"],
        ["Local", "12", "18"],
        ["Express", "24", "34"],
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

  test("long non-figure text under a dated heading does not stall heading detection", () => {
    const started = performance.now();
    const rows = [
      ["Item", "2023", "2024"],
      ["North", `${"1 ".repeat(4000)}z`, "2"],
      ["South", "3", "4"],
    ];
    expect(headingRowsOf(rows)).toBe(1);
    expect(performance.now() - started).toBeLessThan(100);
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

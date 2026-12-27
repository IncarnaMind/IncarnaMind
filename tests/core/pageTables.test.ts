/**
 * A page's tables (#1368), read the same way from a PDF's text layer and a scanned page's lines:
 * columns where the rows' words line up, however close; headings that wrap, sit left of their
 * figures or come in two levels; wrapped labels and cells, sections; and no table in prose set
 * in columns. The real PDFs are in tests/eval/tableSet.test.ts.
 */
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { createElement } from "../../src/core/answers/blocks";
import { documentBlocks } from "../../src/core/answers/checks/documentBlocks";
import { sectionsRead } from "../../src/core/answers/checks/figureOccurrences";
import { fileLineContext } from "../../src/core/answers/checks/fileTableFrame";
import { everySentence } from "../../src/core/answers/checks/sentences";
import { createTableCache, tableNode } from "../../src/core/answers/checks/verifyTables";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { textLayerParts } from "../../src/core/documents/extract";
import { anchorsBack } from "../../src/core/documents/scan/rotation";
import { findTables, scannedRows } from "../../src/core/documents/tables";
import type { Anchor } from "../../src/shared/units";

const SIZE = 10;
const CHARACTER = 5;

const item = (str: string, x: number, y: number, eol = false) => ({
  str,
  dir: "ltr",
  transform: [SIZE, 0, 0, SIZE, x, y],
  width: str.length * CHARACTER,
  height: SIZE,
  hasEOL: eol,
});

/** A line of cells: each at its column's left edge, or ending at its right edge with "right". */
const line = (y: number, cells: readonly (readonly [string, number, "right"?])[]) =>
  cells.map(([text, at, align], index) =>
    item(
      text,
      align === "right" ? at - text.length * CHARACTER : at,
      y,
      index === cells.length - 1,
    ),
  );

const tables = (items: readonly object[]) =>
  (textLayerParts(items) ?? []).flatMap((part) =>
    part.kind === "table"
      ? [{ headings: part.grid.headings, rows: part.grid.rows.map((row) => row.cells) }]
      : [],
  );

describe("tables on a page", () => {
  describe("under a page's running header set in pieces over the columns", () => {
    const small = (items: ReturnType<typeof line>) =>
      items.map((each) => ({
        ...each,
        transform: [7, 0, 0, 7, ...each.transform.slice(4)],
        height: 7,
      }));
    const rows = [
      ["Rank", "Port", "Tonnes"],
      ["10", "Harwick", "11,840"],
      ["11", "Longmere", "10,930"],
      ["12", "Overby", "9,870"],
    ];
    const set = (from: number, header: ReturnType<typeof line>) => [
      ...header,
      ...rows.slice(from).flatMap((row, index) =>
        line(700 - index * 20, [
          [row[0] ?? "", 72],
          [row[1] ?? "", 180],
          [row[2] ?? "", 340, "right"],
        ]),
      ),
    ];

    test("the headings printed again on the page are the table's own", () => {
      const header = line(745, [
        ["Port Authority", 160],
        ["Bulletin No. 18", 270],
      ]);
      expect(tables(set(0, header))).toEqual([{ headings: rows[0], rows: rows.slice(1) }]);
    });

    test("rows that go on without headings have none", () => {
      const header = small(
        line(745, [
          ["Bulletin", 72],
          ["Port Authority", 170],
          ["Page 2", 300],
        ]),
      );
      expect(tables(set(1, header))).toEqual([{ headings: ["", "", ""], rows: rows.slice(1) }]);
    });
  });

  test("figures a few points apart stay in their own columns", () => {
    // Columns 6 points apart: under one font size, where a rule by the gap would join them.
    const rows = [
      ["Item", "2025", "2024"],
      ["Revenue", "21,640", "19,080"],
      ["Cost", "16,930", "15,140"],
      ["Profit", "4,710", "3,940"],
    ];
    expect(
      tables(
        rows.flatMap((row, index) =>
          line(700 - index * 14, [
            [row[0] ?? "", 72],
            [row[1] ?? "", 200, "right"],
            [row[2] ?? "", 236, "right"],
          ]),
        ),
      ),
    ).toEqual([
      {
        headings: ["Item", "2025", "2024"],
        rows: [
          ["Revenue", "21,640", "19,080"],
          ["Cost", "16,930", "15,140"],
          ["Profit", "4,710", "3,940"],
        ],
      },
    ]);
  });

  test("headings set left over figures set right, and headings over two levels, name their columns", () => {
    const leftAligned = tables([
      ...line(700, [
        ["Item", 72],
        ["Closing balance", 170],
        ["Opening balance", 300],
      ]),
      ...line(684, [
        ["Cash", 72],
        ["3,820", 290, "right"],
        ["3,145", 420, "right"],
      ]),
      ...line(670, [
        ["Receivables", 72],
        ["2,610", 290, "right"],
        ["2,290", 420, "right"],
      ]),
    ]);
    expect(leftAligned[0]?.headings).toEqual(["Item", "Closing balance", "Opening balance"]);

    const twoLevels = tables([
      ...line(714, [
        ["2025", 230],
        ["2024", 350],
      ]),
      ...line(700, [
        ["Segment", 72],
        ["Q1", 200],
        ["Q2", 260],
        ["Q1", 320],
        ["Q2", 380],
      ]),
      ...line(686, [
        ["Retail", 72],
        ["1,200", 200],
        ["1,340", 260],
        ["1,100", 320],
        ["1,150", 380],
      ]),
      ...line(672, [
        ["Wholesale", 72],
        ["800", 200],
        ["760", 260],
        ["700", 320],
        ["720", 380],
      ]),
    ]);
    expect(twoLevels[0]?.headings).toEqual(["Segment", "2025 Q1", "2025 Q2", "2024 Q1", "2024 Q2"]);
  });

  // protects=over two-level headings, a piece wider than a cell, or one set past the table's last column, makes its line no heading row: a caption beside a year, a page number at the edge; fails_when=either is read into every column's heading; no_claim=a line of one piece, which the labelled set covers.
  test("a line with a piece wider than a cell, or past the table, heads no columns", () => {
    const body = [
      ...line(700, [
        ["Segment", 72],
        ["Q1", 200],
        ["Q2", 260],
        ["Q1", 320],
        ["Q2", 380],
      ]),
      ...line(686, [
        ["Retail", 72],
        ["1,200", 200],
        ["1,340", 260],
        ["1,100", 320],
        ["1,150", 380],
      ]),
      ...line(672, [
        ["Wholesale", 72],
        ["800", 200],
        ["760", 260],
        ["700", 320],
        ["720", 380],
      ]),
    ];
    const plain = ["Segment", "Q1", "Q2", "Q1", "Q2"];
    const wide = tables([
      ...line(714, [
        ["2025", 230],
        ["Sales by segment and quarter, in thousands of euros, before tax", 330],
      ]),
      ...body,
    ]);
    expect(wide[0]?.headings).toEqual(plain);
    const pastTheTable = tables([
      ...line(714, [
        ["2025", 230],
        ["Page 3", 440],
      ]),
      ...body,
    ]);
    expect(pastTheTable[0]?.headings).toEqual(plain);
  });

  test("a heading, a label or a cell that wraps onto the next line stays one", () => {
    const read = tables([
      ...line(700, [
        ["Cell", 72],
        ["Critical current density", 200],
      ]),
      ...line(688, [["(mA cm-2)", 200]]),
      ...line(670, [
        ["Bare electrolyte", 72],
        ["0.6", 200],
      ]),
      ...line(652, [
        ["Slow and destination (<", 72],
        ["2.4", 200],
      ]),
      ...line(640, [["22 kW)", 72]]),
      ...line(622, [
        ["Thick coating", 72],
        ["> 1,200 (high", 200],
      ]),
      ...line(610, [["overpotential)", 200]]),
    ]);
    expect(read).toEqual([
      {
        headings: ["Cell", "Critical current density (mA cm-2)"],
        rows: [
          ["Bare electrolyte", "0.6"],
          ["Slow and destination (< 22 kW)", "2.4"],
          ["Thick coating", "> 1,200 (high overpotential)"],
        ],
      },
    ]);
  });

  test("a label ending in a colon is a section's row, and a caption after a gap ends the table", () => {
    const parts = textLayerParts([
      ...line(700, [
        ["Item", 72],
        ["2025", 260, "right"],
      ]),
      ...line(686, [["Current assets:", 72]]),
      ...line(672, [
        ["Cash", 72],
        ["3,820", 260, "right"],
      ]),
      ...line(658, [
        ["Receivables", 72],
        ["2,610", 260, "right"],
      ]),
      item("Table 2: liabilities", 72, 620, true),
    ]);
    expect(parts?.map((part) => part.kind)).toEqual(["table", "text"]);
    const [table] = parts ?? [];
    expect(table?.kind === "table" && table.grid.rows).toEqual([
      { cells: ["Current assets:", ""], section: true },
      { cells: ["Cash", "3,820"], section: false },
      { cells: ["Receivables", "2,610"], section: false },
    ]);
  });

  test.each([
    ["Table 2", " Budget"],
    ["表2", "2025年预算与支出"],
  ])("a caption close under the last row is no part of its label (%s)", (number, name) => {
    const parts = textLayerParts([
      ...line(700, [
        ["Item", 72],
        ["2025", 260, "right"],
      ]),
      ...line(686, [
        ["Cash", 72],
        ["3,820", 260, "right"],
      ]),
      ...line(672, [
        ["Receivables", 72],
        ["2,610", 260, "right"],
      ]),
      ...line(658, [
        ["Total", 72],
        ["6,430", 260, "right"],
      ]),
      ...line(645, [
        [number, 72],
        [name, 72 + (number.length + 2) * CHARACTER],
      ]),
    ]);
    expect(parts?.map((part) => part.kind)).toEqual(["table", "text"]);
    const [table] = parts ?? [];
    expect(table?.kind === "table" && table.grid.rows.at(-1)?.cells).toEqual(["Total", "6,430"]);
  });

  test("two columns of prose, or references set in columns, are no table", () => {
    const prose = [0, 1, 2, 3].flatMap((row) =>
      line(700 - row * 14, [
        [`The left column goes on with words ${row}`, 72],
        [`and the right column does too ${row}`, 320],
      ]),
    );
    expect(textLayerParts(prose)).toBeNull();
    const references = [
      ["12.", "Lindqvist, A. Solid State Ionics.", "18.", "Osei, R. Energy Storage Letters."],
      ["", "412 (2025) 116-129.", "", "9 (2025) 77-84."],
      ["13.", "Hart, M. Journal of Example", "19.", "Watanabe, K. Example Review"],
      ["", "Electrochemistry 58 (2024).", "", "(2024) 2201-2215."],
    ].flatMap((row, index) =>
      line(
        700 - index * 14,
        row.flatMap((text, column): [string, number][] =>
          text ? [[text, [72, 90, 320, 338][column] ?? 72]] : [],
        ),
      ),
    );
    expect(textLayerParts(references)).toBeNull();
  });

  const labelsAndValues = (rows: readonly (readonly string[])[]) =>
    rows.flatMap((row, index) =>
      line(700 - index * 14, [
        [row[0] ?? "", 72],
        [row[1] ?? "", 220],
      ]),
    );

  // protects=a PDF's table of labels and values keeps every row as a row, none said under another row's cells (#3318); fails_when=a row of a label and its value is read as the columns' headings
  test.each([
    [
      "words above its figures",
      [
        ["Founded", "2019"],
        ["Head office", "Port Ellery"],
        ["Chair", "Dana Reyes"],
        ["Auditor", "Hale and Co"],
        ["Staff", "240"],
        ["Offices", "12"],
      ],
    ],
    [
      "as many words as figures",
      [
        ["Founded", "2019"],
        ["Staff", "240"],
        ["Offices", "12"],
        ["Head office", "Port Ellery"],
        ["Chair", "Dana Reyes"],
      ],
    ],
    [
      "in Chinese",
      [
        ["成立年份", "2019"],
        ["总部", "东港"],
        ["董事长", "林岚"],
        ["审计机构", "恒信会计师事务所"],
        ["员工人数", "240"],
        ["办公室", "12"],
      ],
    ],
  ])(
    "a table of labels and values, a year in its first row, %s, keeps every row (#3318)",
    (_shape, rows) => {
      expect(tables(labelsAndValues(rows))).toEqual([{ headings: ["", ""], rows }]);
    },
  );

  test("a table of labels and mostly words, a year in its first row, is lines with no table below its first row (#3318)", () => {
    const rows = [
      ["Founded", "2019"],
      ["Head office", "Port Ellery"],
      ["Chair", "Dana Reyes"],
      ["Auditor", "Hale and Co"],
      ["Sector", "Retail"],
      ["Staff", "240"],
      ["Offices", "12"],
    ];
    expect(tables(labelsAndValues(rows))).toEqual([]);
  });

  test("a year over a column of figures still heads it, whatever stray word the column holds", () => {
    const rows = [
      ["Item", "2025"],
      ["Revenue", "21,640"],
      ["Cost", "16,930"],
      ["Profit", "4,710"],
      ["Note", "restated"],
      ["Tax", "1,020"],
    ];
    expect(tables(labelsAndValues(rows))).toEqual([
      { headings: ["Item", "2025"], rows: rows.slice(1) },
    ]);
  });

  test.each([0, 90, 180, 270] as const)(
    "a scanned page's lines make a table from their displayed boxes at %i degrees",
    (turn) => {
      const rows = [
        ["Item", "Closing"],
        ["Cash", "3,820"],
        ["Receivables", "2,610"],
      ];
      let text = "";
      const anchors: Anchor[] = [];
      rows.forEach((row, index) => {
        if (index > 0) text += "\n";
        row.forEach((cell, column) => {
          if (column > 0) text += "\t";
          const left = column === 0 ? 0.1 : 0.5;
          const top = 0.2 + index * 0.03;
          anchors.push({
            start: text.length,
            end: text.length + cell.length,
            target: `line${anchors.length + 1}`,
            quad: [left, top, left + 0.1, top, left + 0.1, top + 0.02, left, top + 0.02],
          });
          text += cell;
        });
      });
      const displayed = anchorsBack(anchors, turn);
      const [found] = findTables(scannedRows(text, displayed, turn));
      expect(found?.grid).toEqual({
        headings: ["Item", "Closing"],
        rows: [
          { cells: ["Cash", "3,820"], section: false },
          { cells: ["Receivables", "2,610"], section: false },
        ],
        numeric: [false, true],
      });
      const label = { scan: { reader: "PP-OCRv5 mobile/2", turn } } as const;
      const blocks = documentBlocks([{ page: 1, text, kind: "page", label }], new Map(), [
        { page: 1, text, label, anchors: displayed, unsure: [] },
      ]);
      expect(blocks.map((block) => block.node.type)).toEqual(["table"]);
    },
  );

  test("centred upper group headings over left-aligned columns land on the columns they span, and ambiguous ones go to firstRow", () => {
    const centred = textLayerParts([
      ...line(720, [
        ["Revenue", 264],
        ["Cost", 464],
      ]),
      ...line(700, [
        ["Segment", 54],
        ["Q1", 194],
        ["Q2", 294],
        ["Q1", 394],
        ["Q2", 494],
      ]),
      ...line(680, [
        ["Retail", 54],
        ["120", 194],
        ["135", 294],
        ["80", 394],
        ["88", 494],
      ]),
      ...line(660, [
        ["Online", 54],
        ["95", 194],
        ["110", 294],
        ["55", 394],
        ["62", 494],
      ]),
    ]);
    const grid = centred?.find((part) => part.kind === "table");
    expect(grid?.kind === "table" && grid.grid.headings).toEqual([
      "Segment",
      "Revenue Q1",
      "Revenue Q2",
      "Cost Q1",
      "Cost Q2",
    ]);

    const singleGroup = textLayerParts([
      ...line(720, [["Revenue", 264]]),
      ...line(700, [
        ["Region", 54],
        ["2023", 194],
        ["2024", 294],
      ]),
      ...line(680, [
        ["$m", 194],
        ["$m", 294],
      ]),
      ...line(660, [
        ["Americas", 54],
        ["42.5", 194],
        ["48.0", 294],
      ]),
      ...line(640, [
        ["EMEA", 54],
        ["31.2", 194],
        ["34.6", 294],
      ]),
    ]);
    const singleGrid = singleGroup?.find((part) => part.kind === "table");
    expect(singleGrid?.kind === "table" && singleGrid.grid.headings).toEqual([
      "Region",
      "Revenue 2023 $m",
      "Revenue 2024 $m",
    ]);

    const ambiguous = textLayerParts([
      ...line(720, [
        ["Revenue", 325],
        ["Cost", 415],
      ]),
      ...line(700, [
        ["Segment", 54],
        ["Q1", 194],
        ["Q2", 294],
        ["Q1", 394],
        ["Q2", 494],
      ]),
      ...line(680, [
        ["Retail", 54],
        ["120", 194],
        ["135", 294],
        ["80", 394],
        ["88", 494],
      ]),
      ...line(660, [
        ["Online", 54],
        ["95", 194],
        ["110", 294],
        ["55", 394],
        ["62", 494],
      ]),
    ]);
    const ambGrid = ambiguous?.find((part) => part.kind === "table");
    expect(ambGrid?.kind === "table" && ambGrid.grid.headings).toEqual([
      "Segment",
      "Q1",
      "Q2",
      "Q1",
      "Q2",
    ]);
    expect(ambGrid?.kind === "table" && ambGrid.grid.unprovenHeadings).toEqual([
      "| Revenue | Cost |",
    ]);
    if (ambGrid?.kind === "table") {
      const doc = new Y.Doc();
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      blocks.insert(0, [createElement(tableNode(ambGrid.grid))]);
      const retail = everySentence(blocks, { headings: true }).find((s) => s.text === "Retail");
      const ctx = retail
        ? fileLineContext(
            retail.element,
            { isGiven: false, tables: new Map() },
            "",
            sectionsRead(false),
            createTableCache(),
          )
        : {};
      expect(ctx.frame?.firstRow).toBe("| Revenue | Cost |\n| Segment | Q1 | Q2 | Q1 | Q2 |");
    }
  });

  test("a wide second-row label in a two-column fact box is not merged into row 1", () => {
    const read = tables([
      ...line(700, [
        ["Founded", 54],
        ["2019", 194],
      ]),
      ...line(680, [
        ["Headquarters", 54],
        ["Bristol", 194],
      ]),
      ...line(660, [
        ["Employees", 54],
        ["340", 194],
      ]),
      ...line(640, [
        ["Revenue", 54],
        ["£18.4m", 194],
      ]),
    ]);
    expect(read[0]?.headings).toEqual(["Founded", "2019"]);
    expect(read[0]?.rows[0]).toEqual(["Headquarters", "Bristol"]);
  });

  test("a right-aligned income statement keeps its label heading and period over two years", () => {
    const at = (str: string, left: number, y: number, width: number, size = 11) => ({
      str,
      transform: [size, 0, 0, size, left, y] as [number, number, number, number, number, number],
      width,
      height: size,
    });
    const read = tables([
      at("Year ended 31 December", 128.3, 767.9, 130.2),
      at("Item", 64.1, 753.6, 22.6),
      at("2025", 144.8, 740.1, 24.5),
      at("2024", 217.4, 740.1, 24.5),
      at("Revenue", 37.5, 712.4, 44.0),
      at("12,400", 152.2, 712.4, 33.7),
      at("11,100", 225.7, 712.4, 32.8),
      at("Cost of sales", 37.5, 684.6, 63.6),
      at("(7,900)", 151.0, 684.6, 34.9),
      at("(7,200)", 223.6, 684.6, 34.9),
      at("Operating profit", 37.5, 656.9, 75.8),
      at("2,300", 158.4, 656.9, 27.5),
      at("1,950", 231.0, 656.9, 27.5),
    ]);
    expect(read).toEqual([
      {
        headings: ["Item", "Year ended 31 December 2025", "Year ended 31 December 2024"],
        rows: [
          ["Revenue", "12,400", "11,100"],
          ["Cost of sales", "(7,900)", "(7,200)"],
          ["Operating profit", "2,300", "1,950"],
        ],
      },
    ]);
  });
});

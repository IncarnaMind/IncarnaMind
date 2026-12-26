import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, test } from "vitest";
import type { Sheet } from "../../src/core/documents/formats/grid";
import { cellIndex } from "../../src/core/documents/formats/sheetLayout";
import { readWorkbook } from "../../src/core/documents/formats/xlsx";
import { drawnText, placesOf } from "../../src/renderer/src/viewer/drawnText";
import { findInText, foldText } from "../../src/renderer/src/viewer/findText";
import { foldWorkbook, sheetMatches } from "../../src/renderer/src/viewer/sheetMatches";
import { xlsxPackage } from "../helpers/office";

describe("Find in Document matches as the User reads (#1464)", () => {
  test("case and full- or half-width forms are ignored, in English and Chinese", () => {
    expect(findInText("Tides follow the MOON.", "moon")).toEqual([{ start: 17, end: 21 }]);
    expect(findInText("ＡＢＣ and abc", "abc")).toHaveLength(2);
    expect(findInText("潮汐，月亮。潮汐,太阳", "潮汐，")).toHaveLength(2);
    expect(findInText("会议纪要：第三季度", "第三季度")).toEqual([{ start: 5, end: 9 }]);
    expect(findInText("anything", "   ")).toEqual([]);
  });

  test("a match maps back to exact original offsets even when folding changes length, accents, or script", () => {
    expect(findInText("ﬁne cafe\u0301 bar", "fine")).toEqual([{ start: 0, end: 3 }]);
    expect(findInText("ﬁne cafe\u0301 bar", "ne")).toEqual([{ start: 1, end: 3 }]);
    expect(findInText("ﬁne cafe\u0301 bar", "cafe")).toEqual([{ start: 4, end: 9 }]);
    expect(findInText("ﬁne cafe\u0301 bar", "bar")).toEqual([{ start: 10, end: 13 }]);
    expect(findInText("İstanbul café 財務報表", "istanbul cafe 财务报表")).toEqual([
      { start: 0, end: 18 },
    ]);
    // Expanded ligatures do not double-count the same original character.
    expect(findInText("ﬀ", "f")).toEqual([{ start: 0, end: 1 }]);
    expect(foldText("ＡＢＣ")).toBe("abc");
  });

  test("white space in a query matches any run of white space, as the page draws it", () => {
    expect(findInText("what the\n      tide\tbrings", "the tide brings")).toEqual([
      { start: 5, end: 26 },
    ]);
    expect(findInText("the tide", "the   tide")).toHaveLength(1);
    expect(findInText("the\u00a0tide", "the tide")).toHaveLength(1);
    expect(findInText("the.tide", "the tide")).toEqual([]);
    expect(findInText("a (b) c", "(b) c")).toEqual([{ start: 2, end: 7 }]);
  });

  test("matches never overlap", () => {
    expect(findInText("aaaa", "aa")).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });
});

describe("Find in the words a viewer draws (#1464)", () => {
  let document: Document;
  beforeEach(() => {
    const dom = new DOMParser().parseFromString(
      "<!doctype html><html><body></body></html>",
      "text/html",
    );
    document = dom as unknown as Document;
  });
  /** What each place found reads, from the nodes it starts and ends in. */
  const found = (root: Element, query: string) => {
    const drawn = drawnText(root);
    return placesOf(drawn, query).map(({ from, to }) => {
      const first = drawn.nodes.indexOf(from.node);
      const last = drawn.nodes.indexOf(to.node);
      if (first === last) return from.node.data.slice(from.offset, to.offset + 1);
      const between = drawn.nodes.slice(first + 1, last).map((node) => node.data);
      return [
        from.node.data.slice(from.offset),
        ...between,
        to.node.data.slice(0, to.offset + 1),
      ].join("");
    });
  };

  const host = (html: string) => {
    const element = document.createElement("div");
    element.innerHTML = html;
    document.body.append(element);
    return element;
  };

  test("a match runs across the nodes of one block, never from one block into the next", () => {
    const root = host("<p>The ti<b>de</b> rises</p><p>tide</p><p>ti</p><p>de</p>");
    expect(found(root, "TIDE")).toEqual(["tide", "tide"]);
  });

  test("a phrase broken across the source's lines is found; one across two blocks isn't", () => {
    const root = host(
      "<p>We saw what the\n        tide left.</p><p>Before the</p><p>tide turned.</p>" +
        "<p>A tide\u00a0gauge stood by the <i>pier</i>\n<b>wall</b>.</p>",
    );
    expect(found(root, "what the tide")).toEqual(["what the\n        tide"]);
    expect(found(root, "the tide")).toEqual(["the\n        tide"]);
    expect(found(root, "tide gauge")).toEqual(["tide\u00a0gauge"]);
    expect(found(root, "pier wall")).toEqual(["pier\nwall"]);
  });

  test("a line break ends a line: a scanned page's runs don't run into each other", () => {
    const root = host("<div><span>low ti</span><br><span>de chart</span></div>");
    expect(drawnText(root).folded).toBe("low ti\nde chart");
    expect(found(root, "tide")).toEqual([]);
  });

  test("the viewer's own words are left out: a slide's number, a button, a hidden copy", () => {
    const root = host(
      '<p data-quote-skip="">Slide 2</p><button>Ask about slide 2</button>' +
        '<p aria-hidden="true">slide copy</p><p>Notes on the slide</p>',
    );
    expect(drawnText(root).folded).toBe("notes on the slide");
    expect(found(root, "SLIDE")).toEqual(["slide"]);
  });

  test("a picture's words laid unseen over a slide are found, a row at a time", () => {
    const root = host(
      `<div aria-hidden="true" data-quote-skip data-picture-words><span>Crane hire\t</span><span>$315</span><br><span>Pilotage</span></div>`,
    );
    expect(found(root, "crane hire $315")).toEqual(["Crane hire\t$315"]);
    expect(found(root, "$315 pilotage")).toEqual(["$315Pilotage"]);
    expect(found(root, "315pilotage")).toEqual([]);
  });

  test("full-width, accented, ligature, and traditional/simplified words map back to the exact letters drawn", () => {
    const root = host("<p>ＲＥＶＥＮＵＥ 收入 ﬁne cafe\u0301 財務報表</p><p>revenue，收入</p>");
    expect(found(root, "revenue")).toEqual(["ＲＥＶＥＮＵＥ", "revenue"]);
    expect(found(root, "收入")).toEqual(["收入", "收入"]);
    expect(found(root, "fine")).toEqual(["ﬁne"]);
    expect(found(root, "cafe")).toEqual(["cafe\u0301"]);
    expect(found(root, "财务报表")).toEqual(["財務報表"]);

    // Mutating a DOM text node invalidates its cached folded form.
    const textNode = root.firstChild?.firstChild as Text;
    textNode.data = "Updated 財務報表";
    expect(found(root, "updated")).toEqual(["Updated"]);
    expect(found(root, "revenue")).toEqual(["revenue"]);
  });
});

describe("Find in a spreadsheet searches its sheets, not the cells drawn (#1464)", () => {
  const sheet = (name: string, cells: [number, number, string][]): Sheet =>
    ({
      name,
      cells: cells.map(([row, column, value]) => ({ row, column, value, numeric: false })),
      merges: [],
      rowCount: Math.max(...cells.map(([row]) => row)),
      columnCount: 3,
    }) as unknown as Sheet;

  test("every match is counted in row and column order, on every sheet, a cell's own in turn", () => {
    const book = [
      sheet("Revenue", [
        [9000, 2, "Tide tables"],
        [1, 0, "Region"],
        [2, 1, "tide and TIDE"],
      ]),
      sheet("潮汐", [[3, 0, "潮汐 Ｔｉｄｅ"]]),
    ];
    expect(sheetMatches(foldWorkbook(book), "tide")).toEqual([
      { sheet: 0, row: 2, column: 1, nth: 0 },
      { sheet: 0, row: 2, column: 1, nth: 1 },
      { sheet: 0, row: 9000, column: 2, nth: 0 },
      { sheet: 1, row: 3, column: 0, nth: 0 },
    ]);
  });

  test("a match never runs from one cell into the next", () => {
    const book = [
      sheet("A", [
        [1, 0, "ti"],
        [1, 1, "de"],
      ]),
    ];
    expect(sheetMatches(foldWorkbook(book), "tide")).toEqual([]);
    expect(sheetMatches(foldWorkbook(book), "ti de")).toEqual([]);
  });

  test("searches the text the grid draws, falling back to cell.value when none is shown", async () => {
    const styles = [
      `<numFmts count="1"><numFmt numFmtId="164" formatCode="d-mmm-yy"/></numFmts>`,
      `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>`,
      `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>`,
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>`,
      `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/></cellXfs>`,
    ].join("");
    // Column A is 40 px wide (5.71 * 7), so General 1234.5678 draws as "1235".
    const xml =
      `<cols><col min="1" max="1" width="5.71" customWidth="1"/></cols>` +
      `<sheetData>` +
      `<row r="1"><c r="A1"><v>1234.5678</v></c><c r="B1" t="inlineStr"><is><t>tide</t></is></c></row>` +
      `<row r="2"><c r="B2" s="1"><v>46114</v></c></row>` +
      `</sheetData>`;
    const bytes = xlsxPackage({ sheets: [{ name: "Narrow", xml }], styles });
    const withLayout = await readWorkbook(bytes, undefined, {});
    const plain = await readWorkbook(bytes);

    const a1 = withLayout.sheets[0]?.cells.find((cell) => cell.row === 1 && cell.column === 0);
    expect(a1?.value).toBe("1234.5678");
    expect(withLayout.sheets[0]?.layout?.shown.get(cellIndex(1, 0))?.text).toBe("1235");
    expect(withLayout.sheets[0]?.layout?.shown.get(cellIndex(1, 1))).toBeUndefined();
    expect(withLayout.sheets[0]?.layout?.shown.get(cellIndex(2, 1))?.text).toBe("2-Apr-26");

    const folded = foldWorkbook(withLayout.sheets);
    expect(sheetMatches(folded, "1235")).toEqual([{ sheet: 0, row: 1, column: 0, nth: 0 }]);
    expect(sheetMatches(folded, "1234")).toEqual([]);
    expect(sheetMatches(folded, "tide")).toEqual([{ sheet: 0, row: 1, column: 1, nth: 0 }]);
    expect(sheetMatches(folded, "2-Apr-26")).toEqual([{ sheet: 0, row: 2, column: 1, nth: 0 }]);
    expect(sheetMatches(folded, "2026-04-02")).toEqual([]);
    expect(sheetMatches(foldWorkbook(plain.sheets), "1234")).toEqual([
      { sheet: 0, row: 1, column: 0, nth: 0 },
    ]);

    // A cell whose layout explicitly displays empty text does not fall back to cell.value.
    const hiddenSheet = sheet("Hidden", [[1, 0, "secret"]]);
    hiddenSheet.layout = {
      shown: new Map([[cellIndex(1, 0), { text: "" }]]),
    } as Sheet["layout"];
    expect(sheetMatches(foldWorkbook([hiddenSheet]), "secret")).toEqual([]);
  });

  test("searches worked-out formula values in row/column order and skips cells drawn as a dash", () => {
    const ledger = sheet("Ledger", [
      [1, 0, "Total"],
      [3, 0, "250"],
    ]);
    ledger.layout = {
      shown: new Map(),
      noValue: new Set([cellIndex(1, 1), cellIndex(2, 0), cellIndex(2, 1)]),
    } as unknown as Sheet["layout"];
    const worked = new Map([
      [
        "Ledger",
        {
          cells: new Map([
            [cellIndex(1, 1), "250"],
            [cellIndex(2, 0), "250"],
          ]),
          numbers: new Map(),
          // B2 could not be worked out (drawn as "—"): must never match.
          notWorked: new Set([cellIndex(2, 1)]),
        },
      ],
    ]);

    const folded = foldWorkbook([ledger], worked);
    expect(sheetMatches(folded, "250")).toEqual([
      { sheet: 0, row: 1, column: 1, nth: 0 },
      { sheet: 0, row: 2, column: 0, nth: 0 },
      { sheet: 0, row: 3, column: 0, nth: 0 },
    ]);
    expect(sheetMatches(folded, "\u2014")).toEqual([]);
  });
});

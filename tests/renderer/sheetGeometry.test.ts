import { describe, expect, test } from "vitest";
import type { CellStyle } from "../../src/core/documents/formats/xlsxStyles";
import {
  Axis,
  borderCss,
  cellEdges,
  cellsInView,
  fontCss,
  fontFamily,
  rowHeightFor,
  scrollToShow,
} from "../../src/renderer/src/viewer/sheetGeometry";

describe("a sheet's rows and columns", () => {
  test("an axis of default sizes, with some set and some hidden", () => {
    // Rows 1–10, 20px each, row 3 is 40px and row 5 hidden.
    const rows = new Axis(
      1,
      10,
      20,
      new Map([
        [3, 40],
        [5, 0],
      ]),
    );
    expect(rows.size(3)).toBe(40);
    expect(rows.size(5)).toBe(0);
    expect(rows.start(1)).toBe(0);
    expect(rows.start(4)).toBe(80);
    expect(rows.start(6)).toBe(100);
    expect(rows.total).toBe(200);
    // The row at an offset; a hidden one is never it.
    expect(rows.indexAt(0)).toBe(1);
    expect(rows.indexAt(45)).toBe(3);
    expect(rows.indexAt(99.5)).toBe(4);
    expect(rows.indexAt(100)).toBe(6);
    expect(rows.indexAt(120)).toBe(7);
    expect(rows.indexAt(10_000)).toBe(10);
    expect(rows.visible(4, 7)).toEqual([4, 6, 7]);
  });

  test("a huge axis stays cheap: offsets come from the few sizes set", () => {
    const rows = new Axis(1, 1_000_000, 20, new Map([[500_000, 100]]));
    expect(rows.start(500_001)).toBe(500_000 * 20 + 80);
    expect(rows.indexAt(500_000 * 20 + 50)).toBe(500_001 - 1);
    expect(rows.total).toBe(1_000_000 * 20 + 80);
  });

  test("a cell moved to is scrolled to as little as shows it, clear of the headers and frozen panes", () => {
    // A view 500px across whose first 112px are the row numbers and a frozen column.
    // In view already: no scroll.
    expect(scrollToShow(300, 500, 564, 112, 500)).toBe(300);
    // Off to the right: its right edge comes to the view's.
    expect(scrollToShow(0, 900, 964, 112, 500)).toBe(464);
    // Off to the left, or under the frozen column: its left edge comes out from under it.
    expect(scrollToShow(800, 600, 664, 112, 500)).toBe(488);
    expect(scrollToShow(500, 580, 644, 112, 500)).toBe(468);
    // A merged cell wider than the room: out of view, brought in up to its far edge; partly in
    // view, from either side or around the whole view, it stays as it is.
    expect(scrollToShow(0, 900, 1600, 112, 500)).toBe(788);
    expect(scrollToShow(5000, 300, 4100, 112, 500)).toBe(3600);
    expect(scrollToShow(3700, 300, 4100, 112, 500)).toBe(3700);
    expect(scrollToShow(0, 300, 1000, 112, 500)).toBe(0);
    expect(scrollToShow(2000, 300, 4100, 112, 500)).toBe(2000);
    // Wider than the room and only under the frozen column: brought in up to its far edge.
    expect(scrollToShow(1000, 300, 1050, 112, 500)).toBe(550);
  });

  test("a row grows to fit a larger font or wrapped text when the file sets no height", () => {
    expect(rowHeightFor(11, 1)).toBe(20);
    expect(rowHeightFor(14, 1)).toBe(25);
    expect(rowHeightFor(11, 3)).toBe(60);
  });
});

describe("a cell's look", () => {
  const style = (extra: Partial<CellStyle>): CellStyle => ({ font: {}, border: {}, ...extra });

  test("Office fonts fall back to the app's own of the same kind", () => {
    expect(fontFamily("Calibri")).toBe('"IncarnaMind Office Calibri", var(--font-sans)');
    expect(fontFamily("Times New Roman")).toBe('"Times New Roman", var(--font-serif)');
    expect(fontFamily("Consolas")).toBe('"Consolas", var(--font-mono)');
    expect(fontFamily(undefined)).toBe("var(--font-sans)");
  });

  test("a font as CSS: size in pixels, weight, slant, lines, colour", () => {
    expect(
      fontCss({
        name: "Georgia",
        size: 14,
        bold: true,
        italic: true,
        underline: "double",
        strike: true,
        color: "#C00000",
      }),
    ).toEqual({
      fontFamily: '"Georgia", var(--font-serif)',
      fontSize: "18.67px",
      fontWeight: 700,
      fontStyle: "italic",
      textDecorationLine: "underline line-through",
      textDecorationStyle: "double",
      color: "#C00000",
    });
    expect(fontCss({ size: 11 })).toEqual({ fontSize: "14.67px" });
  });

  test("Excel's line styles as CSS borders", () => {
    expect(borderCss({ style: "thin", color: "#000000" })).toBe("1px solid #000000");
    expect(borderCss({ style: "medium", color: "#0000FF" })).toBe("2px solid #0000FF");
    expect(borderCss({ style: "thick", color: "#000000" })).toBe("3px solid #000000");
    expect(borderCss({ style: "double", color: "#000000" })).toBe("3px double #000000");
    expect(borderCss({ style: "dashed", color: "#000000" })).toBe("1px dashed #000000");
    expect(borderCss({ style: "hair", color: "#000000" })).toBe("1px dotted #000000");
  });

  test("each edge between two cells is drawn once: a border from either side, else a gridline unless a fill covers it", () => {
    const thin = { style: "thin", color: "#000000" };
    const cells = new Map<string, CellStyle>([
      ["A1", style({ border: { right: thin } })],
      ["C1", style({ border: { left: { style: "medium", color: "#FF0000" } } })],
      ["A2", style({ fill: "#FFFF00" })],
    ]);
    const at = (ref: string) => cells.get(ref);
    // A1's right edge is its own border.
    expect(cellEdges(at("A1"), at("B1"), at("A2"), true)).toEqual({
      right: thin,
      bottom: null,
    });
    // B1's right edge is C1's left border; its bottom a gridline.
    expect(cellEdges(at("B1"), at("C1"), at("B2"), true)).toEqual({
      right: { style: "medium", color: "#FF0000" },
      bottom: "grid",
    });
    // B2 meets the fill of A2 on its left, which is A2's right edge: no gridline there.
    expect(cellEdges(at("A2"), at("B2"), at("A3"), true)).toEqual({ right: null, bottom: null });
    expect(cellEdges(at("B2"), at("C2"), at("B3"), true)).toEqual({
      right: "grid",
      bottom: "grid",
    });
    // Gridlines off.
    expect(cellEdges(at("B2"), at("C2"), at("B3"), false)).toEqual({ right: null, bottom: null });
  });
});

describe("Find brings a match's cell into view only when it is out of view (#1464)", () => {
  // 20px rows and 100px columns; a view 200px high and 448px wide, past 24px and 48px headers.
  const axes = {
    rows: new Axis(1, 10_000, 20, new Map()),
    columns: new Axis(0, 50, 100, new Map()),
  };
  const headers = { height: 24, width: 48 };
  const view = (scrollTop: number, scrollLeft = 0) => ({
    scrollTop,
    scrollLeft,
    clientHeight: 200,
    clientWidth: 448,
  });
  const cell = (row: number, column = 0) => ({
    top: row,
    bottom: row,
    left: column,
    right: column,
  });
  const none = { rows: 0, columns: 0 };

  test("a cell in view whole is left where it is; one cut by an edge or far off is not", () => {
    expect(cellsInView(view(0), cell(1), axes, none, headers)).toBe(true);
    expect(cellsInView(view(0), cell(8), axes, none, headers)).toBe(true);
    expect(cellsInView(view(0), cell(9), axes, none, headers)).toBe(false);
    expect(cellsInView(view(0), cell(9000), axes, none, headers)).toBe(false);
    expect(cellsInView(view(10), cell(1), axes, none, headers)).toBe(false);
    expect(cellsInView(view(0), cell(1, 3), axes, none, headers)).toBe(true);
    expect(cellsInView(view(0), cell(1, 4), axes, none, headers)).toBe(false);
    expect(cellsInView(view(0, 400), cell(1, 4), axes, none, headers)).toBe(true);
  });

  test("frozen rows and columns always show; a cell under them is out of view", () => {
    const frozen = { rows: 2, columns: 1 };
    expect(cellsInView(view(5000), cell(2, 0), axes, frozen, headers)).toBe(true);
    expect(cellsInView(view(20), cell(3, 1), axes, frozen, headers)).toBe(false);
    expect(cellsInView(view(0), cell(3, 1), axes, frozen, headers)).toBe(true);
  });
});

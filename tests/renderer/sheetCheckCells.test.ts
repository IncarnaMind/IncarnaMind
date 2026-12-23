import { describe, expect, test } from "vitest";
import { cellIndex } from "../../src/core/documents/formats/sheetLayout";
import type { FileCheckMark, FileCheckView } from "../../src/renderer/src/fileCheck";
import {
  cellBox,
  cellCheckLook,
  cellMarksOf,
  placeOfAddress,
} from "../../src/renderer/src/viewer/sheetCells";
import { formulaResults } from "../../src/shared/formulaResults";
import { translate } from "../../src/shared/i18n";

const mark = (checkId: string, rest: Partial<FileCheckMark> = {}): FileCheckMark => ({
  checkId,
  blockId: checkId,
  text: checkId,
  state: "look",
  page: 1,
  heading: "claim.why.unsupported",
  quiet: false,
  wash: "unsupported",
  ...rest,
});
const axis = (sizes: number[]) => ({
  first: 1,
  last: sizes.length,
  size: (at: number) => sizes[at - 1] ?? 0,
  start: (at: number) => sizes.slice(0, at - 1).reduce((sum, each) => sum + each, 0),
});

describe("a workbook's check on its cells (#4972)", () => {
  test("a cell's address names its sheet, one with a ! in its name too", () => {
    expect(placeOfAddress("Budget!B7")).toMatchObject({ sheet: "Budget" });
    expect(placeOfAddress("Wow! Costs!C3")).toMatchObject({ sheet: "Wow! Costs" });
    expect(placeOfAddress("B7")).toBeNull();
  });

  // protects=a cell shows the result that most needs a look, and a quiet one only with every result shown; fails_when=a supported mark hides a contradicted one, or a ✓ is drawn unasked
  test("one mark a cell, the one that most needs a look", () => {
    const file = {
      marks: [
        mark("fine", { state: "supported", quiet: true, wash: null }),
        mark("wrong", { state: "contradicted", wash: "contradicted" }),
        mark("quiet", { state: "supported", quiet: true, wash: null }),
      ],
      verification: {
        workbook: {
          cells: { fine: "Trips!B4", wrong: "Trips!B4", quiet: "Trips!B5" },
          differs: [],
        },
      },
    } as unknown as FileCheckView;
    const at = (every: boolean) => cellMarksOf(file, every, String, []).marks.get("Trips");
    const b4 = placeOfAddress("Trips!B4");
    const b5 = placeOfAddress("Trips!B5");
    if (!b4 || !b5) throw new Error("no cell");
    expect(at(false)?.get(cellIndex(b4.row, b4.column))?.checkId).toBe("wrong");
    expect(at(true)?.get(cellIndex(b4.row, b4.column))?.checkId).toBe("wrong");
    expect(at(false)?.get(cellIndex(b5.row, b5.column))).toBeUndefined();
    expect(at(true)?.get(cellIndex(b5.row, b5.column))?.checkId).toBe("quiet");
  });

  // protects=a formula whose saved result differs and a total that leaves out a figure are marked and gone to by Next with the sentences, in the order of the sheets; fails_when=a formula's mark opens nothing, or Next passes it by or jumps between sheets
  test("a formula's result has its mark and its place in Next's order", () => {
    const file = {
      cellNames: { total: "All · Cost" },
      marks: [mark("low", { page: 1 }), mark("next sheet", { page: 2 })],
      verification: {
        pages: { total: 1, sum: 2 },
        workbook: {
          cells: { low: "Trips!B9", "next sheet": "Costs!B2", total: "Trips!B5", sum: "Costs!A1" },
          differs: [{ blockId: "total", cell: "B5", saved: "17300", worked: "16300" }],
          leftOut: [
            {
              blockId: "sum",
              cell: "A1",
              quote: "",
              more: 0,
              figures: [{ heading: "Rent", shown: "9" }],
            },
          ],
        },
      },
    } as unknown as FileCheckView;
    const formulas = formulaResults(file, (key, params) => translate("en", key, params), "en");
    expect(formulas.map(({ text }) => text)).toEqual([
      "All · Cost: saved 17,300, worked out 16,300",
      "Costs!A1 leaves out Rent (9)",
    ]);
    const { marks, results } = cellMarksOf(file, false, String, formulas);
    expect(marks.get("Trips")?.get(cellIndex(5, 1))).toMatchObject({
      checkId: "differs:total",
      wash: "contradicted",
    });
    expect(marks.get("Costs")?.get(cellIndex(1, 0))).toMatchObject({
      checkId: "left-out:sum",
      wash: "unsupported",
    });
    expect(results.map(({ checkId }) => checkId)).toEqual([
      "differs:total",
      "low",
      "left-out:sum",
      "next sheet",
    ]);
    // The line a source is opened for is known by its words; a formula cell opens none.
    expect(results.map(({ text }) => typeof text)).toEqual([
      "undefined",
      "string",
      "undefined",
      "string",
    ]);
  });

  // protects=a sign stands in the cell where its text leaves room, else on a corner nothing is drawn over, for a result that needs a look (#5002); fails_when=a full cell has no sign, a sign stands on the text or under a header, or a ✓ is put on a corner
  test("the sign's place in a cell and on a full one", () => {
    const icon = (
      state: "contradicted" | "supported",
      textWidth: number,
      align = "right",
      under = { left: false, top: false },
    ) =>
      cellCheckLook(
        { ...mark(state), state, wash: state === "supported" ? null : state } as never,
        { filled: false, textWidth, width: 60, align, under },
      ).icon;
    expect(icon("contradicted", 40)).toEqual({ side: "left" });
    expect(icon("contradicted", 40, "left")).toEqual({ side: "right" });
    expect(icon("contradicted", 40, "center")).toEqual({ side: "right", corner: "top" });
    expect(icon("contradicted", 50)).toEqual({ side: "left", corner: "top" });
    expect(icon("contradicted", 50, "right", { left: true, top: true })).toEqual({
      side: "right",
      corner: "bottom",
    });
    expect(icon("supported", 40)).toEqual({ side: "left" });
    expect(icon("supported", 50)).toBeNull();
  });

  const axes = { rows: axis([20, 20, 0, 20, 20, 20]), columns: axis([50, 50, 50, 50]) };
  const headers = { width: 40, height: 20 };
  const view = (top: number, left: number) => ({ top, left, width: 140, height: 80 });

  // protects=a card stands at the part of its cell that shows; fails_when=a cell scrolled under a frozen row still has a card, or a hidden row's has none
  test("what shows of a cell: frozen, scrolled away, at the edge, hidden, merged", () => {
    const box = (row: number, column: number, top: number, left: number, merge?: object) =>
      cellBox(
        { row, column },
        merge as never,
        axes as never,
        { rows: 1, columns: 0 },
        view(top, left),
        headers,
      );
    expect(box(1, 1, 60, 0)).toEqual({ top: 80, left: 40, width: 50, height: 20 });
    expect(box(2, 1, 60, 0)).toBeNull();
    expect(box(1, 3, 0, 0)).toBeNull();
    expect(box(1, 2, 0, 0)).toMatchObject({ left: 90, width: 50 });
    expect(box(3, 1, 0, 0)).toEqual(box(4, 1, 0, 0));
    expect(box(1, 1, 0, 0, { top: 1, bottom: 1, left: 1, right: 2 })).toMatchObject({ width: 100 });
  });
});

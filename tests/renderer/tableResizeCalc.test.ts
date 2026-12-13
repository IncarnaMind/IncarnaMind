import { describe, expect, test } from "vitest";
import {
  clampRowHeight,
  equalizeColumns,
  fitColumnToContent,
  fitTableToContent,
  fitTableToPage,
  resizeColumnBorder,
  resizeTableCorner,
  setColumnWidthExact,
  setTableWidthExact,
  widthsAfterColumnInsert,
} from "../../src/renderer/src/editor/tableResizeCalc";

describe("table resize calculations", () => {
  const mins = [40, 40, 40];

  test("dragging an interior column edge trades width with the right neighbour and keeps table width", () => {
    const start = [200, 200, 200];
    const widened = resizeColumnBorder(start, 0, 60, mins, 680);
    expect(widened).toEqual([260, 140, 200]);
    expect(widened.reduce((s, w) => s + w, 0)).toBe(600);

    // Clamps so the right neighbour never goes below its minimum.
    const clamped = resizeColumnBorder(start, 0, 500, mins, 680);
    expect(clamped).toEqual([360, 40, 200]);
    expect(clamped.reduce((s, w) => s + w, 0)).toBe(600);

    // Clamps so the left column never goes below its minimum.
    const shrunk = resizeColumnBorder(start, 0, -500, mins, 680);
    expect(shrunk).toEqual([40, 360, 200]);
  });

  test("dragging the outer right edge changes the last column and table width up to maxTableWidth", () => {
    const start = [180, 180, 140]; // total 500
    expect(resizeColumnBorder(start, 2, 80, mins, 680)).toEqual([180, 180, 220]);
    expect(resizeColumnBorder(start, 2, 400, mins, 680)).toEqual([180, 180, 320]); // total 680
    expect(resizeColumnBorder(start, 2, -400, mins, 680)).toEqual([180, 180, 40]);

    // An imported table already wider than maxTableWidth doesn't grow further or snap-shrink on outward drag.
    const wide = [300, 300, 200]; // total 800 > 680
    expect(resizeColumnBorder(wide, 2, 30, mins, 680)).toEqual(wide);
    expect(resizeColumnBorder(wide, 2, -50, mins, 680)).toEqual([300, 300, 150]);
  });

  test("dragging the lower-right corner handle scales all columns keeping their shares", () => {
    const start = [100, 200, 300]; // shares 1:2:3, total 600
    const shrunk = resizeTableCorner(start, -300, mins, 680); // target 300
    expect(shrunk).toEqual([50, 100, 150]);

    const grown = resizeTableCorner(start, 200, mins, 680); // capped at 680
    expect(grown.reduce((s, w) => s + w, 0)).toBeCloseTo(680, 1);
    expect((grown[1] as number) / (grown[0] as number)).toBeCloseTo(2, 1);
    expect((grown[2] as number) / (grown[0] as number)).toBeCloseTo(3, 1);

    // Clamps cleanly at sum(mins) without violating any column's floor.
    expect(resizeTableCorner(start, -999, mins, 680)).toEqual([40, 40, 40]);
  });

  test("double-click fits one column to its content", () => {
    const start = [200, 200, 200];
    // Interior column shrinks and gives slack to column 1.
    expect(fitColumnToContent(start, 0, 90, mins, 680)).toEqual([90, 310, 200]);
    // Outer right edge grows up to page text width.
    expect(fitColumnToContent([150, 150, 100], 2, 220, mins, 680)).toEqual([150, 150, 220]);
    expect(fitColumnToContent([150, 150, 100], 2, 900, mins, 680)).toEqual([150, 150, 380]);
  });

  test("fit to content, fit to page width, and make columns equal", () => {
    expect(fitTableToContent([80, 140, 90], mins, 680)).toEqual([80, 140, 90]);
    const capped = fitTableToContent([400, 400, 200], mins, 600);
    expect(capped.reduce((s, w) => s + w, 0)).toBeCloseTo(600, 1);
    expect(capped.every((w) => w >= 40)).toBe(true);

    const fitted = fitTableToPage([100, 200, 100], mins, 600);
    expect(fitted).toEqual([150, 300, 150]);

    expect(equalizeColumns([100, 260, 180], mins)).toEqual([180, 180, 180]);
  });

  test("exact column width, exact table width, row height clamp, and added column width", () => {
    expect(setColumnWidthExact([150, 150, 150], 0, 220, mins, 680)).toEqual([220, 150, 150]);
    // Borrowing slack when typing a wide column on a full-width table.
    const borrowed = setColumnWidthExact([200, 240, 240], 0, 400, mins, 680);
    expect(borrowed[0]).toBe(400);
    expect(borrowed.reduce((s, w) => s + w, 0)).toBe(680);

    expect(setTableWidthExact([100, 200], 450, [40, 40], 680)).toEqual([150, 300]);
    expect(clampRowHeight(15, 28)).toBe(28);
    expect(clampRowHeight(72.345, 28)).toBe(72.35);

    expect(widthsAfterColumnInsert([120, 200], 1, 680, 40)).toEqual([120, 160, 200]);
    expect(widthsAfterColumnInsert([120, 200], 2, 680, 40)).toEqual([120, 200, 200]);
    const scaled = widthsAfterColumnInsert([300, 300], 2, 680, 40);
    expect(scaled.reduce((s, w) => s + w, 0)).toBeCloseTo(680, 1);
  });
});

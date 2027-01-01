import { expect, test } from "vitest";
import { computeFindBarCorner } from "../../src/renderer/src/editor/findBarLayout";

test("clamps the Find bar inside the window when the pane's right edge extends past the viewport", () => {
  const corner = computeFindBarCorner({ top: 44, right: 1150, width: 650 }, 900);
  expect(corner.right).toBeGreaterThanOrEqual(8);
  expect(corner.right + corner.maxWidth).toBeLessThanOrEqual(900 - 8);
});

test("keeps the Find bar inside both a narrow split pane and a 900px viewport", () => {
  const leftPane = computeFindBarCorner({ top: 44, right: 570, width: 330 }, 900);
  expect(leftPane.right).toBe(900 - 570 + 16);
  expect(leftPane.maxWidth).toBeLessThanOrEqual(330 - 24);
  expect(leftPane.right + leftPane.maxWidth).toBeLessThanOrEqual(900 - 8);

  const rightPane = computeFindBarCorner({ top: 44, right: 900, width: 330 }, 900);
  expect(rightPane.right).toBe(16);
  expect(rightPane.maxWidth).toBeLessThanOrEqual(330 - 24);
});

test("shifts right rather than crushing the bar when a tiny left pane sits near the left edge", () => {
  const corner = computeFindBarCorner({ top: 44, right: 180, width: 180 }, 900);
  expect(corner.right).toBeGreaterThanOrEqual(8);
  expect(corner.maxWidth).toBeGreaterThanOrEqual(220);
  expect(900 - corner.right - corner.maxWidth).toBeGreaterThanOrEqual(8);
});

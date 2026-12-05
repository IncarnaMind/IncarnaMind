import { describe, expect, test } from "vitest";
import {
  type ChangeBarBox,
  changeBarPlace,
  FOOT_ABOVE_INPUT_PX,
  footBarPlace,
  GAP_PX,
  MARGIN_GAP_PX,
  UNDER_GAP_PX,
} from "../../src/renderer/src/editor/changeBarPlace";

const page: ChangeBarBox = { left: 0, top: 0, right: 1100, bottom: 800 };
const line = 26;
const card = { width: 160, height: 28 };
const oneLine = (right: number): ChangeBarBox => ({ left: 300, top: 200, right, bottom: 219 });
const cardBox = (place: { x: number; y: number; maxWidth: number }, size = card) => ({
  left: place.x,
  top: place.y,
  right: place.x + Math.min(size.width, place.maxWidth),
  bottom: place.y + size.height,
});

const overlap = (a: ChangeBarBox, b: ChangeBarBox) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

describe("Where a change's control goes", () => {
  test("sits in the right margin 12px past the text when it fits", () => {
    const change = oneLine(700);
    const place = changeBarPlace(change, change.right, 760, page, card, line);
    expect(place.kind).toBe("beside");
    expect(place.x).toBe(change.right + MARGIN_GAP_PX);
    expect(overlap(cardBox(place), change)).toBe(false);
    expect(cardBox(place).right).toBeLessThanOrEqual(page.right - GAP_PX);
  });

  test("sits directly under the change right-aligned to the text column when the margin is too narrow", () => {
    const change = oneLine(960);
    const textColumnRight = 980;
    const place = changeBarPlace(change, change.right, textColumnRight, page, card, line);
    expect(place.kind).toBe("under");
    expect(place.y).toBe(change.bottom + UNDER_GAP_PX);
    expect(place.x + card.width).toBe(textColumnRight);
    expect(overlap(cardBox(place), change)).toBe(false);
    expect(cardBox(place).right).toBeLessThanOrEqual(page.right - GAP_PX);
  });

  test("stays clear of the change and moves above it when no room remains below", () => {
    const change: ChangeBarBox = { left: 300, top: 750, right: 960, bottom: 769 };
    const place = changeBarPlace(change, change.right, 980, page, card, line, { bottom: 780 });
    expect(place.kind).toBe("above");
    expect(place.y + card.height).toBeLessThanOrEqual(change.top);
    expect(overlap(cardBox(place), change)).toBe(false);
  });

  test("stays inside a narrow 900px page without covering the change or exceeding the text column", () => {
    const narrow: ChangeBarBox = { left: 240, top: 44, right: 900, bottom: 720 };
    const change: ChangeBarBox = { left: 280, top: 200, right: 820, bottom: 246 };
    const wideCard = { width: 290, height: 28 };
    const place = changeBarPlace(change, change.right, 700, narrow, wideCard, line, {
      textColumnLeft: 280,
    });
    expect(place.kind).toBe("under");
    expect(place.maxWidth).toBeLessThanOrEqual(700 - 280);
    expect(place.x).toBeGreaterThanOrEqual(narrow.left + GAP_PX);
    expect(cardBox(place, wideCard).right).toBeLessThanOrEqual(narrow.right - GAP_PX);
    expect(overlap(cardBox(place, wideCard), change)).toBe(false);
  });

  test("moves above both the change and a grown input box when the input reaches past the change's top", () => {
    const narrow: ChangeBarBox = { left: 240, top: 44, right: 900, bottom: 720 };
    const change: ChangeBarBox = { left: 280, top: 560, right: 820, bottom: 586 };
    const inputTop = 550;
    const place = changeBarPlace(change, change.right, 840, narrow, card, line, {
      bottom: inputTop,
      textColumnLeft: 280,
    });
    expect(place.kind).toBe("above");
    expect(place.y + card.height).toBeLessThanOrEqual(inputTop - GAP_PX);
    expect(place.y + card.height).toBeLessThanOrEqual(change.top);
    expect(overlap(cardBox(place), change)).toBe(false);
  });
});

describe("Where the waiting-changes foot bar goes", () => {
  test("centres 8px above the Note input and never exceeds its width", () => {
    const input: ChangeBarBox = { left: 300, top: 680, right: 860, bottom: 760 };
    const bar = { width: 420, height: 32 };
    const place = footBarPlace(page, input, bar);
    expect(place.y).toBe(input.top - FOOT_ABOVE_INPUT_PX - bar.height);
    expect(place.x).toBe(Math.round((input.left + input.right - bar.width) / 2));
    expect(place.maxWidth).toBe(input.right - input.left);
    expect(place.x).toBeGreaterThanOrEqual(page.left + GAP_PX);
    expect(place.x + bar.width).toBeLessThanOrEqual(page.right - GAP_PX);
  });

  test("clamps inside a narrow page and caps width to the input box", () => {
    const narrow: ChangeBarBox = { left: 240, top: 44, right: 900, bottom: 720 };
    const input: ChangeBarBox = { left: 280, top: 620, right: 860, bottom: 700 };
    const wideBar = { width: 620, height: 32 };
    const place = footBarPlace(narrow, input, wideBar);
    expect(place.maxWidth).toBe(input.right - input.left);
    expect(place.x).toBeGreaterThanOrEqual(narrow.left + GAP_PX);
    expect(place.x + Math.min(wideBar.width, place.maxWidth)).toBeLessThanOrEqual(
      narrow.right - GAP_PX,
    );
  });
});

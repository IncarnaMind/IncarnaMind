import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  type ChangeBarBox,
  FOOT_ABOVE_INPUT_PX,
  footBarPlace,
  GAP_PX,
  narrowCardPlace,
  UNDER_GAP_PX,
} from "../../src/renderer/src/editor/changeBarPlace";

const page: ChangeBarBox = { left: 0, top: 0, right: 1100, bottom: 800 };
const card = { width: 160, height: 28 };
const cardBox = (place: { x: number; y: number; maxWidth: number }, size = card) => ({
  left: place.x,
  top: place.y,
  right: place.x + Math.min(size.width, place.maxWidth),
  bottom: place.y + size.height,
});

const overlap = (a: ChangeBarBox, b: ChangeBarBox) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

describe("Where the waiting-changes foot bar goes", () => {
  test("centres 8px above the Note input and never exceeds its width", () => {
    const input: ChangeBarBox = { left: 300, top: 680, right: 860, bottom: 760 };
    const bar = { width: 420, height: 32 };
    const place = footBarPlace(page, input, input, bar);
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
    const place = footBarPlace(narrow, input, input, wideBar);
    expect(place.maxWidth).toBe(input.right - input.left);
    expect(place.x).toBeGreaterThanOrEqual(narrow.left + GAP_PX);
    expect(place.x + Math.min(wideBar.width, place.maxWidth)).toBeLessThanOrEqual(
      narrow.right - GAP_PX,
    );
    expect(place.fits).toBe(true);
  });

  test("reports fits=false when an upward-grown Note conversation leaves no room above it without overlapping its header", () => {
    const shortPage: ChangeBarBox = { left: 480, top: 190, right: 860, bottom: 630 };
    const grownBox: ChangeBarBox = { left: 500, top: 198, right: 840, bottom: 622 };
    const twoRowBar = { width: 320, height: 62 };
    const place = footBarPlace(shortPage, grownBox, grownBox, twoRowBar);
    expect(place.fits).toBe(false);
  });
});

describe("The foot bar on the foot's text column (#4200)", () => {
  // Cards beside the Note shift its text column left of the page's middle.
  const column: ChangeBarBox = { left: 120, top: 700, right: 800, bottom: 740 };

  test("over the Ask pill, centres on the text column and is no wider than it", () => {
    const bar = { width: 900, height: 32 };
    const pillTop = 706;
    const place = footBarPlace(page, column, null, bar, pillTop);
    expect(place.maxWidth).toBe(column.right - column.left);
    const width = Math.min(bar.width, place.maxWidth);
    expect(place.x).toBe(column.left);
    expect(place.x + width).toBe(column.right);
    expect(place.y + bar.height).toBe(pillTop - FOOT_ABOVE_INPUT_PX);
  });

  test("with neither box nor pill, a short bar sits in the middle of the text column, not the page", () => {
    const bar = { width: 300, height: 32 };
    const place = footBarPlace(page, column, null, bar);
    expect(place.x).toBe(Math.round((column.left + column.right - bar.width) / 2));
    expect(place.x).not.toBe(Math.round((page.left + page.right - bar.width) / 2));
  });

  test("over the Ask box, centres on the text column too", () => {
    const input: ChangeBarBox = { left: 120, top: 680, right: 800, bottom: 760 };
    const bar = { width: 300, height: 32 };
    const place = footBarPlace(page, column, input, bar);
    expect(place.x).toBe(Math.round((column.left + column.right - bar.width) / 2));
    expect(place.y).toBe(input.top - FOOT_ABOVE_INPUT_PX - bar.height);
  });

  test("stands above a meeting bar or resume card higher than the Ask box", () => {
    const input: ChangeBarBox = { left: 260, top: 680, right: 800, bottom: 760 };
    const meetingOverTop = 628;
    const bar = { width: 420, height: 32 };
    const place = footBarPlace(page, column, input, bar, meetingOverTop);
    expect(place.y + bar.height).toBe(meetingOverTop - FOOT_ABOVE_INPUT_PX);
    expect(place.fits).toBe(true);
  });

  test("reports fits=false when a tall meeting overlay leaves no room above it", () => {
    const shortPage: ChangeBarBox = { left: 0, top: 44, right: 420, bottom: 320 };
    const input: ChangeBarBox = { left: 16, top: 210, right: 404, bottom: 300 };
    const meetingOverTop = 90;
    const twoRowBar = { width: 360, height: 64 };
    const place = footBarPlace(shortPage, input, input, twoRowBar, meetingOverTop);
    expect(place.fits).toBe(false);
  });
});

describe("Where a narrow-window floating Change Card goes (#3655)", () => {
  const narrowCard = { width: 280, height: 110 };

  test("sits beside the right edge of the text column when there is room clear of check marks", () => {
    const narrowPage: ChangeBarBox = { left: 40, top: 60, right: 880, bottom: 800 };
    const change: ChangeBarBox = { left: 80, top: 160, right: 560, bottom: 200 };
    const place = narrowCardPlace({
      change,
      paragraph: change,
      changedBoxes: [change],
      checkBoxes: [{ left: 570, top: 160, right: 590, bottom: 180 }],
      textColumn: { left: 80, right: 560 },
      page: narrowPage,
      card: narrowCard,
      bottomLimit: 720,
    });
    expect(place.kind).toBe("beside");
    expect(place.x).toBeGreaterThanOrEqual(590 + GAP_PX);
    expect(overlap(cardBox(place, narrowCard), change)).toBe(false);
  });

  test("sits directly under its paragraph when no room beside and clear of other changes", () => {
    const narrowPage: ChangeBarBox = { left: 48, top: 60, right: 540, bottom: 800 };
    const change: ChangeBarBox = { left: 80, top: 150, right: 480, bottom: 200 };
    const place = narrowCardPlace({
      change,
      paragraph: change,
      changedBoxes: [change],
      checkBoxes: [],
      textColumn: { left: 80, right: 480 },
      page: narrowPage,
      card: narrowCard,
      bottomLimit: 700,
    });
    expect(place.kind).toBe("under");
    expect(place.y).toBe(change.bottom + UNDER_GAP_PX);
    expect(overlap(cardBox(place, narrowCard), change)).toBe(false);
  });

  test("avoids covering the next changes' lines by docking clear at the foot when room exists", () => {
    const narrowPage: ChangeBarBox = { left: 48, top: 80, right: 540, bottom: 820 };
    const p1: ChangeBarBox = { left: 80, top: 150, right: 480, bottom: 205 };
    const p2: ChangeBarBox = { left: 80, top: 220, right: 480, bottom: 285 };
    const p3: ChangeBarBox = { left: 80, top: 300, right: 480, bottom: 365 };
    const p4: ChangeBarBox = { left: 80, top: 380, right: 480, bottom: 445 };
    const changed = [p1, p2, p3, p4];
    const place = narrowCardPlace({
      change: p1,
      paragraph: p1,
      changedBoxes: changed,
      checkBoxes: [],
      textColumn: { left: 80, right: 480 },
      page: narrowPage,
      card: narrowCard,
      bottomLimit: 690,
    });
    const rect = cardBox(place, narrowCard);
    for (const each of changed) {
      expect(overlap(rect, each)).toBe(false);
    }
    expect(rect.bottom).toBeLessThanOrEqual(690 - GAP_PX);
  });

  test("when changed text fills the whole viewport, stays clear of the active change and stays inside bounds", () => {
    const narrowPage: ChangeBarBox = { left: 48, top: 80, right: 540, bottom: 520 };
    const p1: ChangeBarBox = { left: 80, top: 100, right: 480, bottom: 180 };
    const p2: ChangeBarBox = { left: 80, top: 190, right: 480, bottom: 290 };
    const p3: ChangeBarBox = { left: 80, top: 300, right: 480, bottom: 420 };
    const place = narrowCardPlace({
      change: p1,
      paragraph: p1,
      changedBoxes: [p1, p2, p3],
      checkBoxes: [],
      textColumn: { left: 80, right: 480 },
      page: narrowPage,
      card: narrowCard,
      bottomLimit: 450,
    });
    const rect = cardBox(place, narrowCard);
    expect(overlap(rect, p1)).toBe(false);
    expect(rect.top).toBeGreaterThanOrEqual(narrowPage.top + GAP_PX);
    expect(rect.bottom).toBeLessThanOrEqual(450 - GAP_PX);
  });

  describe("a change taller than the page, with no place clear of it (#4111)", () => {
    const narrowPage: ChangeBarBox = { left: 48, top: 44, right: 540, bottom: 892 };
    const change: ChangeBarBox = { left: 80, top: 69, right: 480, bottom: 1367 };
    const firstLine: ChangeBarBox = { ...change, bottom: change.top + 26 };
    const placeOf = (bottomLimit: number, page = narrowPage) =>
      narrowCardPlace({
        change,
        paragraph: change,
        changedBoxes: [change],
        checkBoxes: [],
        textColumn: { left: 80, right: 480 },
        page,
        card: narrowCard,
        bottomLimit,
      });
    const place = (bottomLimit: number, page = narrowPage) =>
      cardBox(placeOf(bottomLimit, page), narrowCard);

    test.each([
      ["the input at its tallest", 616],
      ["the input at one line", 800],
      ["the bulk bar above the input", 560],
      ["no input", narrowPage.bottom],
    ])("docks just above %s, its first line clear", (_, bottomLimit) => {
      const rect = place(bottomLimit);
      expect(rect.bottom).toBe(bottomLimit - UNDER_GAP_PX);
      expect(overlap(rect, firstLine)).toBe(false);
      expect(rect.left + rect.right).toBe(80 + 480);
      expect(placeOf(bottomLimit)).toMatchObject({ docked: true });
    });

    test("on a page too short for it, stays at the page's top gap", () => {
      const short: ChangeBarBox = { ...narrowPage, bottom: 200 };
      expect(place(150, short).top).toBe(short.top + GAP_PX);
    });
  });

  describe("floating proposal overlay CSS rules", () => {
    const css = readFileSync(resolve(__dirname, "../../src/renderer/src/styles.css"), "utf8");

    test("changes-foot-bar wraps within max-width instead of overflowing narrow split panes", () => {
      const match = css.match(/\.changes-foot-bar\s*\{([^}]*)\}/);
      expect(match?.[1]).toBeTruthy();
      const body = match?.[1] ?? "";
      expect(body).toContain("flex-wrap: wrap;");
      expect(body).toContain("min-height: 32px;");
      expect(body).not.toMatch(/(?:^|\s)height:\s*32px;/);
    });

    test("hides floating proposal overlays while the meeting Transcript sheet is open", () => {
      expect(css).toMatch(
        /\.mind-tab-sheet\[data-meeting-sheet-open\]\s+:is\(\.changes-foot-bar,\s*\.change-card-narrow\)\s*\{\s*display:\s*none;\s*\}/,
      );
    });
  });
});

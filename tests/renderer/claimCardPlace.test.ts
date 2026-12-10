import { describe, expect, test } from "vitest";
import {
  clampedToColumn,
  movedClearOfBadge,
  movedClearOfNoteAsk,
} from "../../src/renderer/src/editor/claimCardPlace";

// The page's check badge and a sentence's card, as the app lays them out at 900 px (#1686).
const BADGE = { left: 829, top: 544, right: 876, bottom: 572 };
const CARD = { width: 360, height: 200 };

const apart = (x: number, y: number, badge = BADGE, card = CARD) =>
  x + card.width <= badge.left ||
  x >= badge.right ||
  y + card.height <= badge.top ||
  y >= badge.bottom;

describe("a check card near the page's check badge (#1686)", () => {
  test("one that doesn't cover the badge stays where it is", () => {
    expect(movedClearOfBadge({ ...CARD, x: 519, y: 100 }, 98, BADGE)).toBeNull();
  });

  test("one over the badge goes above its mark, clear of it", () => {
    const moved = movedClearOfBadge({ ...CARD, x: 519, y: 382 }, 364, BADGE);
    expect(moved).toEqual({ y: 156 });
    expect(apart(519, moved?.y ?? 0)).toBe(true);
  });

  test("with no room above the mark, it goes left of the badge", () => {
    const tall = { ...CARD, height: 295 };
    const moved = movedClearOfBadge({ ...tall, x: 519, y: 286 }, 282, BADGE);
    expect(moved).toEqual({ x: 461 });
    expect(apart(moved?.x ?? 0, 286, BADGE, tall)).toBe(true);
  });

  test("with no room above or left, it moves up clear of the badge, over its mark", () => {
    const tall = { ...CARD, height: 295 };
    const narrow = { ...BADGE, left: 300, right: 876 };
    const moved = movedClearOfBadge({ ...tall, x: 519, y: 286 }, 282, narrow);
    expect(moved).toEqual({ y: 241 });
    expect(apart(519, moved?.y ?? 0, narrow, tall)).toBe(true);
  });

  // The Citation's card over a Citation near a Note's top, at 900 px in Chinese on Linux, and the
  // badge with the Note's own controls at its top right (#3677).
  test("one over the badge at the Note's head goes left of it, still over its mark", () => {
    const head = { left: 808, top: 64, right: 835, bottom: 82 };
    const card = { width: 360, height: 250 };
    const moved = movedClearOfBadge({ ...card, x: 530, y: 74 }, 328, head);
    expect(moved).toEqual({ x: 440 });
    expect(apart(moved?.x ?? 0, 74, head, card)).toBe(true);
  });

  test("with nowhere to go, it stays where it is", () => {
    const huge = { ...CARD, height: 700 };
    expect(movedClearOfBadge({ ...huge, x: 0, y: 0 }, 40, { ...BADGE, left: 0, right: 900 })).toBe(
      null,
    );
  });
});

describe("a check card near the floating Note input (#3919)", () => {
  const NOTE_ASK = { left: 320, top: 796, right: 860, bottom: 884 };

  test("one clear of the Note input stays where it is", () => {
    expect(movedClearOfNoteAsk({ ...CARD, x: 480, y: 300 }, 280, NOTE_ASK)).toBeNull();
  });

  test("one covering the Note input moves above its mark, clear of the input", () => {
    const moved = movedClearOfNoteAsk({ ...CARD, x: 480, y: 690 }, 676, NOTE_ASK);
    expect(moved).toEqual({ y: 468 });
    expect(apart(480, moved?.y ?? 0, NOTE_ASK)).toBe(true);
  });

  test("when the mark is near the top, it moves immediately above the Note input", () => {
    const tall = { width: 360, height: 500 };
    const moved = movedClearOfNoteAsk({ ...tall, x: 480, y: 350 }, 340, NOTE_ASK);
    expect(moved).toEqual({ y: 288 });
    expect(apart(480, moved?.y ?? 0, NOTE_ASK, tall)).toBe(true);
  });

  test("respects a tab-strip top edge when clamping upward (#4309)", () => {
    const tall = { width: 360, height: 760 };
    const moved = movedClearOfNoteAsk({ ...tall, x: 480, y: 80 }, 70, NOTE_ASK, 44);
    expect(moved).toEqual({ y: 44 });
  });
});

describe("keeping a card sideways inside the Note's column (#4309)", () => {
  const COLUMN = { left: 260, top: 64, right: 940, bottom: 760 };
  const PAGE = { left: 200, top: 36, right: 1280, bottom: 820 };

  test("stays put when already inside the Note column", () => {
    expect(clampedToColumn(400, 360, COLUMN, PAGE)).toBeNull();
  });

  test("pulls a card sticking past the right edge of the Note column back inside it", () => {
    expect(clampedToColumn(760, 360, COLUMN, PAGE)).toBe(580);
  });

  test("pushes a card sticking past the left edge of the Note column back inside it", () => {
    expect(clampedToColumn(180, 360, COLUMN, PAGE)).toBe(260);
  });

  test("falls back to the tab pane when the Note column is narrower than the card", () => {
    const narrowColumn = { left: 40, top: 64, right: 360, bottom: 760 };
    const narrowPage = { left: 0, top: 36, right: 400, bottom: 820 };
    expect(clampedToColumn(60, 360, narrowColumn, narrowPage)).toBe(32);
  });

  test("leaves viewport clamping to shift when neither column nor pane fits", () => {
    const tiny = { left: 0, top: 36, right: 340, bottom: 820 };
    expect(clampedToColumn(20, 360, tiny, tiny)).toBeNull();
  });
});

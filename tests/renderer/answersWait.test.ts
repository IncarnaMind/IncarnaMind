import { DOMParser } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  ALLOW_REVEAL_WAIT_MS,
  ANSWERS_WAIT_MS,
  answersPlace,
  answersWait,
} from "../../src/renderer/src/components/noteAsk/answersWait";

/*
 * A card's answers take no press for a moment after they are drawn anywhere new (#3988): a second
 * press meant for what was there before never answers. Against a clock the test moves, with the
 * card and its answers at places the test sets.
 */

type Box = { left: number; top: number; width: number; height: number };

const document = new DOMParser().parseFromString(
  "<!doctype html><html><body></body></html>",
  "text/html",
);

/** An element laid out at `box` on the page, which the test moves by changing it. */
function drawn(box: Box) {
  const element = document.createElement("div", {});
  for (const [name, read] of [
    ["offsetLeft", () => box.left],
    ["offsetTop", () => box.top],
    ["offsetWidth", () => box.width],
    ["offsetHeight", () => box.height],
    ["offsetParent", () => null],
  ] as const) {
    Object.defineProperty(element, name, { get: read });
  }
  return { element, box };
}

function setUp() {
  const card = drawn({ left: 100, top: 200, width: 600, height: 260 });
  const deny = drawn({ left: 420, top: 400, width: 80, height: 32 });
  const once = drawn({ left: 520, top: 400, width: 120, height: 32 });
  const waits: boolean[] = [];
  const wait = answersWait((waiting) => waits.push(waiting));
  const look = (ask = "ask-1") =>
    wait.seen(answersPlace(ask, card.element, [deny.element, once.element]));
  return { card, deny, once, waits, wait, look };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("devicePixelRatio", 2);
  vi.stubGlobal("HTMLElement", document.defaultView.HTMLElement);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a card's answers waiting", () => {
  // protects=a card's answers wait from the first time it is seen, and take presses once the wait is over; fails_when=they take one at once, or never
  test("wait once seen, then take presses", () => {
    const { waits, look } = setUp();
    look();
    expect(waits).toEqual([true]);
    vi.advanceTimersByTime(ANSWERS_WAIT_MS - 1);
    expect(waits).toEqual([true]);
    vi.advanceTimersByTime(1);
    expect(waits).toEqual([true, false]);
  });

  // protects=each change that moves the answers, and only such a change, starts the wait again from its start: Details opened or a step given up moving an answer on the card, a step changing an answer's size, the card resized or zoomed, a new ask; fails_when=one of them leaves the answers taking presses at once, or the card scrolled, which moves nothing on it, starts a wait
  test.each([
    ["Details opened, an answer moved on the card", ({ once }) => (once.box.top += 48)],
    ["a step given up, an answer made wider", ({ deny }) => (deny.box.width = 600)],
    ["the card resized", ({ card }) => (card.box.width = 520)],
    ["the card zoomed", () => vi.stubGlobal("devicePixelRatio", 2.5)],
  ] as [string, (at: ReturnType<typeof setUp>) => void][])("%s", (_cause, change) => {
    const at = setUp();
    at.look();
    vi.advanceTimersByTime(ANSWERS_WAIT_MS);
    expect(at.waits).toEqual([true, false]);
    change(at);
    at.look();
    expect(at.waits).toEqual([true, false, true]);
    vi.advanceTimersByTime(ANSWERS_WAIT_MS - 1);
    at.look();
    expect(at.waits).toEqual([true, false, true]);
    vi.advanceTimersByTime(1);
    expect(at.waits).toEqual([true, false, true, false]);
  });

  // protects=a new ask in the card's place waits again; fails_when=its answers take the press meant for the one before
  test("a new ask", () => {
    const { waits, look } = setUp();
    look("ask-1");
    vi.advanceTimersByTime(ANSWERS_WAIT_MS);
    look("ask-2");
    expect(waits).toEqual([true, false, true]);
  });

  // protects=scrolling the card, or drawing it again with nothing moved, starts no wait; fails_when=a person who scrolls to an answer finds it taking no press
  test("the card scrolled, or laid out again unchanged, starts no wait", () => {
    const { card, deny, once, waits, look } = setUp();
    look();
    vi.advanceTimersByTime(ANSWERS_WAIT_MS);
    for (const each of [card, deny, once]) each.box.top -= 120;
    look();
    look();
    expect(waits).toEqual([true, false]);
  });

  // protects=a card taken down and put back in the same place, as React's strict mode does with every card in development, waits again and then takes presses; fails_when=its answers wait for ever
  test("taken down and put back, it waits again", () => {
    const { wait, waits, look } = setUp();
    look();
    wait.dispose();
    look();
    vi.advanceTimersByTime(ANSWERS_WAIT_MS);
    expect(waits).toEqual([true, true, false]);
  });

  // protects=a change during a wait starts it again from its start rather than adding to it; fails_when=the answers take a press less than the wait after the last change
  test("a change during a wait starts it again", () => {
    const { once, waits, look } = setUp();
    look();
    vi.advanceTimersByTime(300);
    once.box.top += 48;
    look();
    vi.advanceTimersByTime(ANSWERS_WAIT_MS - 1);
    expect(waits.at(-1)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(waits.at(-1)).toBe(false);
  });

  // protects=an Allow reveal wait holds for the full 500 ms and is never shortened by a subsequent 400 ms layout pass (#3942); fails_when=Allow unlocks in under 500 ms after replacing Show the rest
  test("an Allow reveal wait holds for 500 ms and is never shortened", () => {
    const { card, deny, once, waits, wait } = setUp();
    wait.seen(
      answersPlace("ask-1\u00001", card.element, [deny.element, once.element]),
      ALLOW_REVEAL_WAIT_MS,
    );
    vi.advanceTimersByTime(50);
    once.box.width += 10;
    wait.seen(answersPlace("ask-1\u00001", card.element, [deny.element, once.element]));
    vi.advanceTimersByTime(ALLOW_REVEAL_WAIT_MS - 51);
    expect(waits.at(-1)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(waits.at(-1)).toBe(false);
  });
});

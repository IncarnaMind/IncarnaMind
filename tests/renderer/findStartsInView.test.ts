import { expect, test } from "vitest";
import { firstInView } from "../../src/renderer/src/viewer/firstInView";

const box = (top: number, height = 20) => ({ top, bottom: top + height, height }) as DOMRect;
const scroller = { getBoundingClientRect: () => box(0, 500) } as HTMLElement;
/** A match drawn at `top`, or folded away in notes that open at `fold`. */
const match = ({ top, fold }: { top?: number; fold?: number }): Range => {
  const details = fold === undefined ? null : { getBoundingClientRect: () => box(fold) };
  const at = top === undefined ? box(0, 0) : box(top);
  return {
    getBoundingClientRect: () => at,
    startContainer: { parentElement: { closest: () => details } },
  } as unknown as Range;
};

test.each([
  ["a picture's words, last on their slide, stand above its text", [-300, 200, -280], 1],
  ["a picture's words, last on their slide, stand below its text", [-300, -100, 300, 900], 2],
  ["the matches run down the page", [-300, -100, 80, 300], 2],
  ["every match is above the view", [-300, -100], 0],
])("Find starts at the first match in view: %s", (_, tops, first) => {
  expect(
    firstInView(
      tops.map((top) => match({ top })),
      scroller,
    ),
  ).toBe(first);
});

test("a match in folded notes counts where the notes open", () => {
  const above = [match({ top: -300 }), match({ fold: -100 }), match({ top: 200 })];
  expect(firstInView(above, scroller)).toBe(2);
  const inView = [match({ top: -300 }), match({ fold: 100 }), match({ top: 200 })];
  expect(firstInView(inView, scroller)).toBe(1);
});

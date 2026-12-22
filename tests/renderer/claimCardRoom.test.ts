import { expect, test } from "vitest";
import { scrollsWhole } from "../../src/renderer/src/editor/claimCardRoom";

const LINE = 20;
const quotes = (height: number, over = {}) => ({
  content: 24 + height,
  quote: { top: 24, height },
  lineHeight: LINE,
  ...over,
});

// protects=#4956: a check's card in a short window shows at least three lines of its quote, or scrolls whole, and never leaves a strip with only the quote's heading in it; fails_when=the quote scrolls in a room under three lines, or a card whose quote has the room scrolls whole
test("the quotes scroll on their own only with room for three lines of the first", () => {
  expect(scrollsWhole({ room: 400, ...quotes(200) })).toBe(false);
  expect(scrollsWhole({ room: 24 + 3 * LINE + 18, ...quotes(200) })).toBe(false);
  expect(scrollsWhole({ room: 24 + 3 * LINE + 17, ...quotes(200) })).toBe(true);
  expect(scrollsWhole({ room: 30, ...quotes(200) })).toBe(true);
});

test("a quote shorter than three lines needs only its own, and one that fits never scrolls", () => {
  expect(scrollsWhole({ room: 24 + LINE + 18, ...quotes(LINE, { content: 400 }) })).toBe(false);
  expect(scrollsWhole({ room: 44, ...quotes(LINE) })).toBe(false);
  expect(scrollsWhole({ room: 40, content: 120, quote: null, lineHeight: LINE })).toBe(true);
  expect(scrollsWhole({ room: 80, content: 120, quote: null, lineHeight: LINE })).toBe(false);
});

import { expect, test, vi } from "vitest";
import { visibleTranscriptLines } from "../../e2e/stress/meetings/visibleTranscript";

test("counting visible Transcript lines does not measure lines in off-screen groups", () => {
  const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 100 });
  const line = (top: number, end: number) => ({
    getBoundingClientRect: vi.fn(() => rect(top, top + 20)),
    getAttribute: () => String(end),
  });
  const visible = line(20, 2000);
  const outside = line(1020, 9000);
  const groups = [
    { getBoundingClientRect: () => rect(0, 100), querySelectorAll: () => [visible] },
    { getBoundingClientRect: () => rect(1000, 1100), querySelectorAll: () => [outside] },
  ];
  const sheet = {
    getBoundingClientRect: () => rect(0, 100),
    querySelectorAll: (selector: string) =>
      selector === "[data-turn-group]" ? groups : [visible, outside],
  } as unknown as Element;
  expect(visibleTranscriptLines(sheet, { width: 100, height: 100 })).toEqual({
    count: 1,
    latest: 2000,
  });
  expect(outside.getBoundingClientRect).not.toHaveBeenCalled();
});

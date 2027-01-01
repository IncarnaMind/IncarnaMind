import { expect, test } from "vitest";
import { fittedSlope, meetingGrowth } from "../../e2e/stress/meetings/meetingGrowth";

test("fits a growth rate over all samples rather than taking endpoints", () => {
  expect(
    fittedSlope([
      [0, 10],
      [1, 20],
      [2, 21],
      [3, 40],
    ]),
  ).toBeCloseTo(9.1);
});

test("rejects measurements without distinct sample positions", () => {
  expect(() => fittedSlope([[1, 2]])).toThrow();
  expect(() =>
    fittedSlope([
      [1, 2],
      [1, 3],
    ]),
  ).toThrow();
});

test("fits each process per hour and collected heap and nodes per line", () => {
  const samples = [0, 1, 2].map((hour) => ({
    wallMs: hour * 3_600_000,
    transcriptLines: hour * 100,
    processes: [
      { pid: 1, rssKb: (100 + hour * 20) * 1024 },
      { pid: 2, rssKb: (200 + hour * 30) * 1024 },
    ],
    collected: { heapBytes: hour * 10_000_000, domNodes: hour * 1000 },
  }));
  expect(meetingGrowth(samples, { main: 1, window: 2 })).toEqual({
    mainMbPerHour: 20,
    windowMbPerHour: 30,
    heapBytesPerLine: 100_000,
    nodesPerLine: 10,
  });
});

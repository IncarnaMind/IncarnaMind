export function fittedSlope(points: readonly (readonly [number, number])[]): number {
  if (points.length < 2) throw new Error("At least two measurements are needed.");
  const xMean = points.reduce((sum, [x]) => sum + x, 0) / points.length;
  const yMean = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
  const variance = points.reduce((sum, [x]) => sum + (x - xMean) ** 2, 0);
  if (!variance) throw new Error("Measurements need distinct positions.");
  return points.reduce((sum, [x, y]) => sum + (x - xMean) * (y - yMean), 0) / variance;
}

export function meetingHeapLimit(minutes: number, platform: string): number | null {
  if (minutes === 30 && platform === "linux") return 45_000;
  return minutes >= 180 ? 200_000 : null;
}

export function meetingGrowth(
  samples: readonly {
    wallMs: number;
    transcriptLines: number;
    processes: { pid: number; rssKb: number }[];
    collected: { heapBytes: number; domNodes: number } | null;
  }[],
  processIds: { main: number; window: number },
) {
  const processGrowth = (pid: number) =>
    fittedSlope(
      samples.flatMap((sample) => {
        const process = sample.processes.find((entry) => entry.pid === pid);
        return process ? [[sample.wallMs / 3_600_000, process.rssKb / 1024] as const] : [];
      }),
    );
  const collected = samples.flatMap((sample) =>
    sample.collected ? [{ lines: sample.transcriptLines, ...sample.collected }] : [],
  );
  return {
    mainMbPerHour: processGrowth(processIds.main),
    windowMbPerHour: processGrowth(processIds.window),
    heapBytesPerLine: fittedSlope(collected.map((sample) => [sample.lines, sample.heapBytes])),
    nodesPerLine: fittedSlope(collected.map((sample) => [sample.lines, sample.domNodes])),
  };
}

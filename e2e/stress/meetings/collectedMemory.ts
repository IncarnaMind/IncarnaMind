type Method = "HeapProfiler.collectGarbage" | "Performance.getMetrics";

export async function collectedMemory(session: { send(method: Method): Promise<unknown> }) {
  await session.send("HeapProfiler.collectGarbage");
  const { metrics } = (await session.send("Performance.getMetrics")) as {
    metrics: { name: string; value: number }[];
  };
  const heapBytes = metrics.find((metric) => metric.name === "JSHeapUsedSize")?.value;
  const domNodes = metrics.find((metric) => metric.name === "Nodes")?.value;
  if (heapBytes === undefined || domNodes === undefined)
    throw new Error("Missing heap or DOM metrics");
  return { heapBytes, domNodes };
}

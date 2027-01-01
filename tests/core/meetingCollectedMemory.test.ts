import { expect, test, vi } from "vitest";
import { collectedMemory } from "../../e2e/stress/meetings/collectedMemory";

test("a memory sample collects garbage before reading heap bytes and DOM nodes", async () => {
  const send = vi.fn(async (method: string) =>
    method === "Performance.getMetrics"
      ? {
          metrics: [
            { name: "JSHeapUsedSize", value: 2400 },
            { name: "Nodes", value: 24 },
          ],
        }
      : {},
  );
  await expect(collectedMemory({ send })).resolves.toEqual({ heapBytes: 2400, domNodes: 24 });
  expect(send.mock.calls.map(([method]) => method)).toEqual([
    "HeapProfiler.collectGarbage",
    "Performance.getMetrics",
  ]);
});

test("a missing heap or node count is reported", async () => {
  const send = vi.fn(async (method: string) =>
    method === "Performance.getMetrics" ? { metrics: [{ name: "Nodes", value: 24 }] } : {},
  );
  await expect(collectedMemory({ send })).rejects.toThrow("Missing heap or DOM metrics");
});

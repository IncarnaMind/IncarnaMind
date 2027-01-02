import { afterEach, describe, expect, it, vi } from "vitest";
import { createCanvasStorageQueue } from "../../src/main/canvasStorageQueue";
import { CANVAS_STORAGE_LIMIT_CHARS, type CanvasStorageDelta } from "../../src/shared/canvases";

describe("Canvas storage rate-limit gather queue", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gathers rate-limited updates by key without losing values and flushes once the window clears", () => {
    vi.useFakeTimers();
    const committed: { host: string; delta: CanvasStorageDelta }[] = [];
    const queue = createCanvasStorageQueue((host, delta) => committed.push({ host, delta }));

    expect(
      queue.enqueue(
        1,
        "host-a",
        {
          clear: false,
          changes: [
            ["a", "1"],
            ["b", "2"],
          ],
        },
        200,
      ),
    ).toBe(true);
    expect(
      queue.enqueue(
        1,
        "host-a",
        {
          clear: false,
          changes: [
            ["a", "3"],
            ["c", "4"],
          ],
        },
        200,
      ),
    ).toBe(true);
    expect(committed).toEqual([]);

    vi.advanceTimersByTime(200);
    expect(committed).toEqual([
      {
        host: "host-a",
        delta: {
          clear: false,
          changes: [
            ["a", "3"],
            ["b", "2"],
            ["c", "4"],
          ],
        },
      },
    ]);
  });

  it("flushes immediately on guest close or app quit and rejects batches past the character limit", () => {
    vi.useFakeTimers();
    const committed: { host: string; delta: CanvasStorageDelta }[] = [];
    const queue = createCanvasStorageQueue((host, delta) => committed.push({ host, delta }));

    expect(
      queue.enqueue(
        2,
        "host-b",
        { clear: false, changes: [["big", "x".repeat(CANVAS_STORAGE_LIMIT_CHARS)]] },
        500,
      ),
    ).toBe(false);

    expect(queue.enqueue(2, "host-b", { clear: false, changes: [["k", "v"]] }, 500)).toBe(true);
    queue.flush(2);
    expect(committed).toEqual([{ host: "host-b", delta: { clear: false, changes: [["k", "v"]] } }]);

    expect(queue.enqueue(3, "host-c", { clear: true, changes: [["m", "n"]] }, 500)).toBe(true);
    queue.flushAll();
    expect(committed).toHaveLength(2);
    expect(committed[1]).toEqual({
      host: "host-c",
      delta: { clear: true, changes: [["m", "n"]] },
    });
  });
});

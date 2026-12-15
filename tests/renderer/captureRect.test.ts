import { DOMParser } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  afterHiddenIn,
  afterOverlayHidden,
  CAPTURE_PRESENT_SETTLE_MS,
} from "../../src/renderer/src/viewer/captureRect";

describe("afterOverlayHidden and afterHiddenIn (#1741)", () => {
  let frames: FrameRequestCallback[];

  beforeEach(() => {
    vi.useFakeTimers();
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const flushFrame = async () => {
    const queued = frames.splice(0);
    for (const callback of queued) callback(performance.now());
    await Promise.resolve();
  };

  test("waits past two back-to-back animation frames, the compositor settle, and a final frame", async () => {
    let resolved = false;
    const wait = afterOverlayHidden().then(() => {
      resolved = true;
    });

    // Two pipelined frames arriving 1 ms apart are not enough for Viz to swap the hidden overlay.
    expect(frames).toHaveLength(1);
    await flushFrame();
    vi.advanceTimersByTime(1);
    expect(frames).toHaveLength(1);
    await flushFrame();
    expect(resolved).toBe(false);
    expect(frames).toHaveLength(0);

    // Still pending right before the compositor presentation settle ends.
    await vi.advanceTimersByTimeAsync(CAPTURE_PRESENT_SETTLE_MS - 1);
    expect(resolved).toBe(false);
    expect(frames).toHaveLength(0);

    // After the settle, one final animation frame gates resolution.
    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(false);
    expect(frames).toHaveLength(1);

    await flushFrame();
    await wait;
    expect(resolved).toBe(true);
  });

  test("hides the overlay synchronously and skips the callback if the container unmounts", async () => {
    const doc = new DOMParser().parseFromString(
      '<html><body><section><div data-testid="viewer-area-drawing"></div></section></body></html>',
      "text/html",
    );
    const section = doc.querySelector("section") as unknown as HTMLElement;
    const drawing = doc.querySelector(
      '[data-testid="viewer-area-drawing"]',
    ) as unknown as HTMLElement;

    const runs: string[] = [];
    afterHiddenIn(section, '[data-testid="viewer-area-drawing"]', () => runs.push("connected"));
    expect(drawing.style.visibility).toBe("hidden");

    await flushFrame();
    await flushFrame();
    await vi.advanceTimersByTimeAsync(CAPTURE_PRESENT_SETTLE_MS);
    await flushFrame();
    expect(runs).toEqual(["connected"]);

    // Unmounting before presentation completes cancels the capture callback.
    afterHiddenIn(section, '[data-testid="viewer-area-drawing"]', () => runs.push("detached"));
    section.remove();
    await flushFrame();
    await flushFrame();
    await vi.advanceTimersByTimeAsync(CAPTURE_PRESENT_SETTLE_MS);
    await flushFrame();
    expect(runs).toEqual(["connected"]);
  });
});

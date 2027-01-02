import { describe, expect, test, vi } from "vitest";
import { type CanvasQuitGuest, createCanvasQuitFlush } from "../../src/main/canvasQuit";
import { CANVAS_IN_CHANNEL } from "../../src/shared/canvases";

const beforeQuit = () => {
  const event = {
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event;
};

function fakeGuest(settled: Promise<unknown> = Promise.resolve(0)): CanvasQuitGuest & {
  sent: Array<{ channel: string; message: unknown }>;
} {
  const sent: Array<{ channel: string; message: unknown }> = [];
  return {
    sent,
    isDestroyed: () => false,
    send: (channel, message) => {
      sent.push({ channel, message });
    },
    executeJavaScript: () => settled,
  };
}

describe("Canvas before-quit storage flush", () => {
  // protects=an ordinary quit with an open Canvas flushes localStorage once and then quits, while an update-install quit is never held (macOS cancels the install on a held quit); fails_when=normal quit does not flush or loops forever, or update quit calls preventDefault
  test("holds an ordinary quit once for an open Canvas, and never holds a quit for an update", async () => {
    let done: () => void = () => undefined;
    const flushing = new Promise<void>((resolve) => {
      done = resolve;
    });
    const guest = fakeGuest(flushing);
    const quit = vi.fn();
    let forUpdate = false;
    const hold = createCanvasQuitFlush(
      () => [guest],
      quit,
      () => forUpdate,
      1_000,
    );

    const first = beforeQuit();
    expect(hold(first)).toBe(true);
    expect(first.defaultPrevented).toBe(true);
    expect(guest.sent).toEqual([{ channel: CANVAS_IN_CHANNEL, message: { kind: "flush" } }]);

    // A second before-quit while flushing stays held without sending a second flush.
    const during = beforeQuit();
    expect(hold(during)).toBe(true);
    expect(during.defaultPrevented).toBe(true);
    expect(guest.sent).toHaveLength(1);

    done();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));

    // The re-fired quit after flush goes straight through.
    const after = beforeQuit();
    expect(hold(after)).toBe(false);
    expect(after.defaultPrevented).toBe(false);

    // A quit for an update is never held even with an open Canvas.
    const updateGuest = fakeGuest();
    const updateQuit = vi.fn();
    forUpdate = true;
    const holdUpdate = createCanvasQuitFlush(
      () => [updateGuest],
      updateQuit,
      () => forUpdate,
      1_000,
    );
    const updateEvent = beforeQuit();
    expect(holdUpdate(updateEvent)).toBe(false);
    expect(updateEvent.defaultPrevented).toBe(false);
    expect(updateGuest.sent).toEqual([]);
    expect(updateQuit).not.toHaveBeenCalled();
  });

  test("does not hold when no live Canvas is open", () => {
    const quit = vi.fn();
    const hold = createCanvasQuitFlush(() => [], quit);
    const event = beforeQuit();
    expect(hold(event)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(quit).not.toHaveBeenCalled();
  });
});

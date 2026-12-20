import { describe, expect, it, vi } from "vitest";
import { launchAndSetUp } from "../../e2e/unreadFilesSetup";

describe("launchAndSetUp", () => {
  it("closes the app before rethrowing when setup fails", async () => {
    const events: string[] = [];
    const close = vi.fn(async () => {
      events.push("app.close");
    });

    await expect(
      launchAndSetUp(
        async () => {
          events.push("launch");
          return { app: { close }, window: {} };
        },
        async () => {
          events.push("setup");
          throw new Error("setup boom");
        },
      ),
    ).rejects.toThrow("setup boom");

    expect(close).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["launch", "setup", "app.close"]);
  });

  it("still rethrows the original setup error if closing the app also fails", async () => {
    const close = vi.fn(async () => {
      throw new Error("close boom");
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(
        launchAndSetUp(
          async () => ({ app: { close }, window: {} }),
          async () => {
            throw new Error("setup boom");
          },
        ),
      ).rejects.toThrow("setup boom");

      expect(close).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("returns the running app without closing it when setup succeeds", async () => {
    const close = vi.fn(async () => undefined);
    const running = { app: { close }, window: { id: 1 } };

    const result = await launchAndSetUp(
      async () => running,
      async () => undefined,
    );

    expect(result).toBe(running);
    expect(close).not.toHaveBeenCalled();
  });
});

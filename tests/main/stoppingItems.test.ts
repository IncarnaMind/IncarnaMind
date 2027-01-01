import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DrawnItem } from "../../src/shared/drawnItem";
import { createTempDataFolder } from "../helpers/core";

const ipc = vi.hoisted(() => ({
  handled: new Map<string, (event: unknown) => unknown>(),
  heard: new Map<string, (event: unknown, item: unknown) => void>(),
}));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, answer: (event: unknown) => unknown) =>
      ipc.handled.set(channel, answer),
    on: (channel: string, hear: (event: unknown, item: unknown) => void) =>
      ipc.heard.set(channel, hear),
  },
}));

const { serveStoppingItems } = await import("../../src/main/stoppingItems");
const { FILES_CHANNELS } = await import("../../src/shared/bridge");

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const quiet = { info() {}, warn() {}, error() {} };

// protects=the next start opens a file that is fine and holds back the one that stopped the window; fails_when=the item drawn before it is remembered in its place
test("a stop is put down to the tab drawn last, and forgotten once the window answers", async () => {
  serveStoppingItems(await createTempDataFolder(), quiet, () => true);
  const { promise: free, resolve: answer } = Promise.withResolvers<void>();
  const sender = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    executeJavaScript: () => free,
  });
  const draw = (item: DrawnItem) => ipc.heard.get(FILES_CHANNELS.drawing)?.({ sender }, item);
  const stopped = () => ipc.handled.get(FILES_CHANNELS.stoppedItems)?.({ sender });
  const fine: DrawnItem = { kind: "document", id: "fine" };
  const endless: DrawnItem = { kind: "document", id: "endless" };

  draw(fine);
  await vi.advanceTimersByTimeAsync(500);
  draw(endless);
  await vi.advanceTimersByTimeAsync(3000);
  expect(stopped()).toEqual([endless]);

  answer();
  await vi.advanceTimersByTimeAsync(0);
  expect(stopped()).toEqual([]);
});

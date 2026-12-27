import { beforeAll, beforeEach, expect, test, vi } from "vitest";

const listeners = new Map<string, (event: { reason: unknown }) => void>();
const rejected = new Error("ENOSPC: disk full");
const cancelled = new DOMException("stopped", "AbortError");
let failWith: unknown = rejected;
let frame: {
  event?: { type: string; isTrusted: boolean };
  incarnamind: unknown;
  incarnamindFiles: unknown;
  addEventListener(type: string, listener: (event: { reason: unknown }) => void): void;
};
let core: typeof import("../../src/renderer/src/core").core;
let notices: typeof import("../../src/renderer/src/notices").useNotices;

beforeAll(async () => {
  const bridge = {
    on: () => () => undefined,
    updateSettings: async () => {
      throw failWith;
    },
  };
  frame = {
    incarnamind: bridge,
    incarnamindFiles: { logError: vi.fn() },
    addEventListener: (type, listener) => {
      listeners.set(type, listener);
    },
  };
  vi.stubGlobal("window", frame);
  ({ core } = await import("../../src/renderer/src/core"));
  ({ useNotices: notices } = await import("../../src/renderer/src/notices"));
  (await import("../../src/renderer/src/errorLog")).installErrorLog();
});
beforeEach(() => {
  notices.setState({ errors: [], confirmation: null });
  failWith = rejected;
  frame.event = undefined;
});

async function rejection(trusted: boolean, error: unknown = rejected) {
  failWith = error;
  frame.event = { type: "click", isTrusted: trusted };
  const call = core.updateSettings({});
  frame.event = undefined;
  try {
    await call;
  } catch (reason) {
    return reason;
  }
  throw new Error("expected refusal");
}

test("an unhandled rejection from a trusted press is noticed", async () => {
  const reason = await rejection(true);
  expect(reason).toBe(rejected);
  listeners.get("unhandledrejection")?.({ reason });
  expect(notices.getState().errors).toHaveLength(1);
});
test("an unhandled background rejection is only logged", async () => {
  const reason = await rejection(false, new Error("background"));
  listeners.get("unhandledrejection")?.({ reason });
  expect(notices.getState().errors).toHaveLength(0);
});
test("a caught rejection is not noticed", async () => {
  await rejection(true, new Error("caught"));
  expect(notices.getState().errors).toHaveLength(0);
});
test("a cancelled press is only logged", async () => {
  const reason = await rejection(true, cancelled);
  listeners.get("unhandledrejection")?.({ reason });
  expect(notices.getState().errors).toHaveLength(0);
});
test("a core method keeps its identity across reads", () => {
  expect(core.updateSettings).toBe(core.updateSettings);
});

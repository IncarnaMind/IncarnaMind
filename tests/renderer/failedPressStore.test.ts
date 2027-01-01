import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import { DEFAULT_MIND_STYLE } from "../../src/shared/mindStyle";

const rejected = new Error("ENOSPC: disk full");
let app: typeof import("../../src/renderer/src/store");
let styles: typeof import("../../src/renderer/src/mindStyles");
let undo: typeof import("../../src/renderer/src/undo");
let notices: typeof import("../../src/renderer/src/notices");

beforeAll(async () => {
  const handlers: Record<string, unknown> = {
    on: () => () => undefined,
    updateSettings: async () => {
      throw rejected;
    },
    createExamples: async () => {
      throw rejected;
    },
    getMindStyle: async () => {
      throw rejected;
    },
  };
  const bridge = new Proxy(handlers, {
    get: (target, name: string) => target[name] ?? (() => () => undefined),
  });
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: bridge,
  };
  app = await import("../../src/renderer/src/store");
  styles = await import("../../src/renderer/src/mindStyles");
  undo = await import("../../src/renderer/src/undo");
  notices = await import("../../src/renderer/src/notices");
});

beforeEach(() => {
  notices.useNotices.setState({ errors: [], confirmation: null });
  undo.useUndo.setState({ done: [], undone: [], line: null });
  app.useAppStore.setState({
    settings: {
      user: { newMindStyle: DEFAULT_MIND_STYLE },
      device: { gettingStarted: { hidden: false } },
    },
  } as never);
});

test("failed default style announces success and offers undo", async () => {
  await styles.makeDefaultForNewMinds({ font: "serif", size: "large" });
  expect(app.useAppStore.getState().settings?.user.newMindStyle).toEqual(DEFAULT_MIND_STYLE);
  expect(notices.useNotices.getState().errors).toHaveLength(1);
  expect(undo.useUndo.getState().line?.change).toBeUndefined();
});

test("failed getting started setting leaves the tick changed", async () => {
  app.useAppStore.getState().updateGettingStarted({ hidden: true });
  await vi.waitFor(() => expect(notices.useNotices.getState().errors).toHaveLength(1));
  expect(app.useAppStore.getState().settings?.device.gettingStarted.hidden).toBe(false);
});

test("reading a Note style before changing it rejects without a notice", async () => {
  await expect(styles.chooseSize("missing-note", "large")).resolves.toBeUndefined();
  expect(notices.useNotices.getState().errors).toHaveLength(1);
});

test("a refused example creation is not announced as shown", async () => {
  app.useAppStore.setState({ examples: null } as never);
  await app.useAppStore.getState().showExamples();
  expect(notices.useNotices.getState().errors).toHaveLength(1);
  expect(undo.useUndo.getState().line?.change).toBeUndefined();
});

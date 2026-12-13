import { beforeEach, describe, expect, test, vi } from "vitest";
import type { VersionTarget } from "../../src/core/api";

const bridge = vi.hoisted(() => ({
  name: null as string | null,
  held: new Map<string, Promise<void>>(),
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => undefined,
    renameVersion: async (_target: VersionTarget, versionId: string, name: string | null) => {
      const held = name === null ? undefined : bridge.held.get(name);
      if (held) await held;
      const was = bridge.name;
      bridge.name = name;
      return { versionId, name, was };
    },
  },
}));

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: Object.assign(() => undefined, {
    getState: () => ({ reportError: () => undefined }),
  }),
}));

const target: VersionTarget = { kind: "mind", id: "note" };
const VERSION_ID = "version-1";

/* Naming a version in the one version list (#1933, #4171): its Undo takes names back in order. */

const hold = (name: string) => {
  let release: () => void = () => undefined;
  bridge.held.set(
    name,
    new Promise<void>((resolve) => {
      release = () => resolve();
    }),
  );
  return () => release();
};

const naming = async () => {
  const { renameItemVersion } = await import(
    "../../src/renderer/src/components/versions/useVersions"
  );
  const { useUndo } = await import("../../src/renderer/src/undo");
  return { renameItemVersion, undo: () => useUndo.getState().undo() };
};

describe("naming a version", () => {
  beforeEach(async () => {
    bridge.name = null;
    bridge.held.clear();
    const { useUndo } = await import("../../src/renderer/src/undo");
    useUndo.setState({ done: [], undone: [] });
  });

  // protects=a ⌘Z pressed while a second name is still being saved waits for it and takes it back, leaving the first name, never the first undone with the second landing after (#1933); fails_when=the name left is the second; no_claim=the field's focus.
  test("Undo while a second name is saved takes back the second", async () => {
    const { renameItemVersion, undo } = await naming();
    await renameItemVersion(target, VERSION_ID, "First draft");
    const release = hold("Second draft");
    const second = renameItemVersion(target, VERSION_ID, "Second draft");
    const undone = undo();
    release();
    await second;
    await undone;
    expect(bridge.name).toBe("First draft");
  });

  // protects=a second name given while the first is still being saved is taken back by ⌘Z to the first, in the order the User named them (#1933), in English and Chinese; fails_when=⌘Z leaves the version unnamed; no_claim=names given on another device.
  test.each([
    { language: "en", first: "First draft", second: "Second draft" },
    { language: "zh-CN", first: "初稿", second: "二稿" },
  ])(
    "Undo after two names given at once takes back the second ($language)",
    async ({ first, second }) => {
      const { renameItemVersion, undo } = await naming();
      const release = hold(first);
      const naming1 = renameItemVersion(target, VERSION_ID, first);
      const naming2 = renameItemVersion(target, VERSION_ID, second);
      release();
      await naming1;
      await naming2;
      expect(bridge.name).toBe(second);
      await undo();
      expect(bridge.name).toBe(first);
      await undo();
      expect(bridge.name).toBeNull();
    },
  );
});

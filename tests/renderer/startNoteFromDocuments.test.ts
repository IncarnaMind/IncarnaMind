import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { CreateMindInput, Mind, SearchScope } from "../../src/core/api";
import { documentOf } from "../helpers/storeDocuments";

const createdInputs: CreateMindInput[] = [];
let createMindGate: (() => Promise<void>) | null = null;
let createMindError: Error | null = null;
let nextMindSeq = 1;

beforeAll(async () => {
  const bridge = new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === "createMind") {
          return async (input: CreateMindInput = {}): Promise<Mind> => {
            createdInputs.push(input);
            if (createMindGate) await createMindGate();
            if (createMindError) throw createMindError;
            const id = `mind-${nextMindSeq++}`;
            return {
              id,
              title: input.title ?? "",
              autoTitle: "",
              kind: "mind",
              createdAt: "",
              updatedAt: "",
              folderId: input.folderId ?? null,
            };
          };
        }
        return () => () => undefined;
      },
    },
  );
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: bridge,
    location: { search: "" },
  };
  await import("../../src/renderer/src/commands/app");
});

beforeEach(async () => {
  createdInputs.length = 0;
  createMindGate = null;
  createMindError = null;
  nextMindSeq = 1;
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({
    documents: [
      { ...documentOf("d1"), name: "Harbour Brief" },
      { ...documentOf("d2"), name: "Storm Log" },
      { ...documentOf("d3"), name: "Tide Table" },
    ],
    minds: [],
    questionToStart: null,
    showNewMind: vi.fn(async () => true),
    reportError: vi.fn(),
  });
});

describe("document.startMind opens via openNewNoteForScope (#822)", () => {
  test("one Document passes title, headed, scope, and leaves folderId unfiled", async () => {
    const { commands } = await import("../../src/renderer/src/commands/registry");
    const { useAppStore } = await import("../../src/renderer/src/store");

    await commands.run("document.startMind", {
      selection: [{ kind: "document", id: "d1" }],
      focus: { kind: "document", id: "d1" },
      surface: "library",
    });

    expect(createdInputs).toEqual([
      {
        title: "Harbour Brief",
        headed: true,
        scope: { folderIds: [], tagIds: [], documentIds: ["d1"] },
      },
    ]);
    expect(useAppStore.getState().questionToStart).toEqual({
      mindId: "mind-1",
      scope: { folderIds: [], tagIds: [], documentIds: ["d1"] },
    });
  });

  test("three Documents pass count title and all three documentIds in scope", async () => {
    const { commands } = await import("../../src/renderer/src/commands/registry");
    const { useAppStore } = await import("../../src/renderer/src/store");

    await commands.run("document.startMind", {
      selection: [
        { kind: "document", id: "d1" },
        { kind: "document", id: "d2" },
        { kind: "document", id: "d3" },
      ],
      focus: { kind: "document", id: "d3" },
      surface: "library",
    });

    expect(createdInputs).toEqual([
      {
        title: "3 Documents",
        headed: true,
        scope: { folderIds: [], tagIds: [], documentIds: ["d1", "d2", "d3"] },
      },
    ]);
    expect(useAppStore.getState().questionToStart).toEqual({
      mindId: "mind-1",
      scope: { folderIds: [], tagIds: [], documentIds: ["d1", "d2", "d3"] },
    });
  });

  test("double press while opening creates only one Note, then allows another after completion", async () => {
    const { commands } = await import("../../src/renderer/src/commands/registry");
    const { openNewNoteForScope } = await import("../../src/renderer/src/askScopeReach");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    createMindGate = () => gate;

    const ctx = {
      selection: [{ kind: "document" as const, id: "d1" }],
      focus: { kind: "document" as const, id: "d1" },
      surface: "library" as const,
    };
    const first = commands.run("document.startMind", ctx);
    const second = commands.run("document.startMind", ctx);
    release();
    await Promise.all([first, second]);
    expect(createdInputs).toHaveLength(1);

    createMindGate = null;
    const scope: SearchScope = { folderIds: [], tagIds: [], documentIds: ["d2"] };
    const nextId = await openNewNoteForScope(scope, { title: "Storm Log", folderId: null });
    expect(nextId).toBe("mind-2");
    expect(createdInputs).toHaveLength(2);
  });

  test("clears the double-press guard if createMind fails", async () => {
    const { openNewNoteForScope } = await import("../../src/renderer/src/askScopeReach");
    const { useAppStore } = await import("../../src/renderer/src/store");
    const scope: SearchScope = { folderIds: [], tagIds: [], documentIds: ["d1"] };

    createMindError = new Error("disk full");
    expect(await openNewNoteForScope(scope)).toBeNull();
    expect(useAppStore.getState().reportError).toHaveBeenCalledOnce();

    createMindError = null;
    expect(await openNewNoteForScope(scope)).toBe("mind-1");
  });
});

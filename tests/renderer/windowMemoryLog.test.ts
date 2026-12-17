/**
 * What the window keeps through a reload and can't read or keep is logged by its key and the kind
 * of error, never by what it held, which is what the User typed (#1732).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { create } from "zustand";

const logged = vi.hoisted(() => [] as string[]);

vi.mock("../../src/renderer/src/errorLog", () => ({
  logCaught: (reason: unknown) => logged.push(reason instanceof Error ? reason.message : ""),
}));
vi.mock("../../src/renderer/src/composer", () => ({
  useComposer: create<{ drafts: Record<string, unknown> }>()(() => ({ drafts: {} })),
  withReloaded: (drafts: Record<string, unknown>) => drafts,
}));
vi.mock("../../src/renderer/src/noteConversations", () => ({
  useNoteColumns: create<{ draftByMind: Record<string, unknown> }>()(() => ({ draftByMind: {} })),
  withReloadedNoteDrafts: (drafts: Record<string, unknown>) => drafts,
}));
vi.mock("../../src/renderer/src/conversations", () => ({
  followShownConversation: () => undefined,
  showKeptConversation: async () => undefined,
}));
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: Object.assign(() => null, {
    getState: () => ({ layout: null }),
    subscribe: () => () => undefined,
  }),
}));

const { useComposer } = await import("../../src/renderer/src/composer");
const { installWindowMemory } = await import("../../src/renderer/src/windowMemory");

const DRAFT = "Which tide is highest at the north quay?";

describe("the window's memory through a reload", () => {
  let full = false;
  beforeEach(() => {
    logged.length = 0;
    full = false;
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => (key === "incarnamind.window.drafts" ? DRAFT : null),
      setItem: () => {
        if (full) throw new DOMException(`Couldn't store ${DRAFT}`, "QuotaExceededError");
      },
      removeItem: () => undefined,
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  test("a draft that doesn't read, and one that can't be kept, are logged by key, not by text", () => {
    installWindowMemory();
    expect(logged).toEqual(["Couldn't read incarnamind.window.drafts for a reload: SyntaxError"]);

    full = true;
    useComposer.setState({
      drafts: { mind: { text: DRAFT, scope: null, skill: null, pastes: [] } },
    });
    expect(logged.at(-1)).toBe(
      "Couldn't keep incarnamind.window.drafts for a reload: QuotaExceededError",
    );
    expect(logged.join("\n")).not.toContain("tide");
  });

  test("a store that stays full logs once, not at every keystroke, and again after it has kept one", () => {
    installWindowMemory();
    logged.length = 0;
    const type = (text: string) =>
      useComposer.setState({ drafts: { mind: { text, scope: null, skill: null, pastes: [] } } });

    type("");
    full = true;
    for (const text of ["W", "Wh", "Whi", "Whic"]) type(text);
    expect(logged).toEqual([
      "Couldn't keep incarnamind.window.drafts for a reload: QuotaExceededError",
    ]);

    full = false;
    type("Which");
    full = true;
    type("Which ");
    expect(logged).toHaveLength(2);
  });
});

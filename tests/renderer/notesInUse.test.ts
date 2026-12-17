import { beforeEach, describe, expect, test, vi } from "vitest";

/*
 * A New note left empty goes away when its tab closes (#1337), but not while words wait in a
 * box of this window: the window tells the core which Notes hold some, as they change.
 */

const told: string[][] = [];
vi.mock("../../src/renderer/src/core", () => ({
  core: {
    setNotesInUse: vi.fn(async (_windowId: string, mindIds: string[]) => {
      told.push(mindIds);
    }),
  },
}));
vi.mock("../../src/renderer/src/layoutSlice", () => ({ WINDOW_ID: "main" }));

const { useComposer } = await import("../../src/renderer/src/composer");
const { setNoteDraft, setSelectedPairingForMind, useNoteColumns } = await import(
  "../../src/renderer/src/noteConversations"
);
const { installNotesInUse } = await import("../../src/renderer/src/notesInUse");

installNotesInUse();
const last = () => told.at(-1);

describe("The Notes a window holds words for", () => {
  beforeEach(() => {
    useComposer.setState({ drafts: {} });
    for (const mindId of ["a", "b"]) setNoteDraft(mindId, "");
    useNoteColumns.setState({ selectedPairingByMind: {} });
  });

  // protects=words typed in a Note's box and not sent keep the Note when its tab closes; fails_when=the core never hears of them and discards the Note with them (#1337).
  test("words typed in a Note's box are told, and clearing them is told too", () => {
    setNoteDraft("a", "What did the tide do?");
    expect(last()).toEqual(["a"]);

    setNoteDraft("a", "");
    expect(last()).toEqual([]);
  });

  test("the composer's words, pastes and a chosen scope hold their Note; an empty draft doesn't", () => {
    useComposer.getState().update("a", { text: "" });
    expect(last()).toEqual([]);

    useComposer.getState().update("a", { text: "Compare" });
    useComposer.getState().update("b", {
      scope: { folderIds: [], tagIds: [], documentIds: ["d"] },
    });
    expect(last()).toEqual(["a", "b"]);
  });

  test.each([
    ["Research…", { research: true }],
    ["Analyse data…", { analyse: true }],
    ["Tell it…", { tell: "task" }],
  ] as const)("%s chosen for the next Question holds its Note", (_what, change) => {
    useComposer.getState().update("a", change);
    expect(last()).toEqual(["a"]);
  });

  // protects=an AI picked in a Note's box, which only the window knows, keeps the Note; fails_when=picking another connected AI and closing the tab discards it (#1337).
  test("an AI picked in a Note's box holds its Note", () => {
    setSelectedPairingForMind("b", "codex-pairing");
    expect(last()).toEqual(["b"]);
  });

  test("the box with no Note in front holds none", () => {
    useComposer.getState().update("assistant", { text: "Hello" });
    expect(last()).toEqual([]);
  });

  test("telling the same Notes again sends nothing", () => {
    setNoteDraft("a", "One");
    const count = told.length;
    setNoteDraft("a", "One more");
    expect(told.length).toBe(count);
  });
});

import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { DOMParser } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;
const methods = new Proxy(
  { on: () => () => undefined },
  {
    get: (each, name) =>
      name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
  },
);
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });

const frames: FrameRequestCallback[] = [];
const runNextFrame = () => {
  const next = frames.shift();
  if (next) next(16);
};

for (const [name, value] of Object.entries({
  window: view,
  document: page,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Event: view.Event,
  Node: view.Node,
  navigator: { userAgent: "node" },
  requestAnimationFrame: (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  },
  cancelAnimationFrame: () => undefined,
})) {
  vi.stubGlobal(name, value);
}

vi.mock("../../src/renderer/src/editor/proposalReview", () => ({
  pendingIn: () => [],
  appliedIn: () => [],
}));

vi.mock("../../src/renderer/src/editor/writingPlace", () => ({
  blockAt: () => null,
}));

const { readMindHandle } = await import("../../src/renderer/src/commands/handles");
const { useAppStore } = await import("../../src/renderer/src/store");
const { showNoteChange } = await import("../../src/renderer/src/mindChanges");

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*" },
    text: {},
  },
});

function fakeEditor(text = "The harbour opens at six.") {
  const selections: number[] = [];
  const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text(text)])]);
  const state = EditorState.create({ doc });
  const editor = {
    isDestroyed: false,
    state,
    chain: () => {
      const chain = {
        focus: () => chain,
        setTextSelection: (pos: number) => {
          selections.push(pos);
          return chain;
        },
        scrollIntoView: () => chain,
        run: () => true,
      };
      return chain;
    },
  };
  return {
    handle: {
      mindId: "mind-1",
      editor: editor as never,
      doc: {} as never,
      cursorInMind: () => true,
      cursorPlaced: () => true,
      returnToNote: () => undefined,
    },
    selections,
  };
}

describe("showNoteChange reveal timing (#5175)", () => {
  const openMind = vi.fn(async () => {});

  beforeEach(() => {
    frames.length = 0;
    readMindHandle.current = null;
    openMind.mockClear();
    useAppStore.setState({ openMind } as never);
  });

  afterEach(() => {
    readMindHandle.current = null;
  });

  // protects=#5175: when showNoteChange opens a Note whose target Block is already gone (after Undo), it falls back to the top as soon as the Note mounts rather than spinning 60 frames and hijacking the cursor mid-typing; fails_when=revealChange keeps looping after the Note mounts and jumps the selection to pos 1 dozens of frames later
  test("falls back to top as soon as the newly opened Note mounts, never 60 frames later", () => {
    const { handle, selections } = fakeEditor();

    showNoteChange("mind-1", { blockIds: ["undone-block"] });
    expect(openMind).toHaveBeenCalledWith("mind-1");
    expect(selections).toEqual([]);

    // Frame 1: Note has now mounted without the undone block.
    readMindHandle.current = handle;
    runNextFrame();

    expect(selections).toEqual([1]);
    // No pending reveal loop remains to jump the caret later while the User types.
    expect(frames).toHaveLength(0);
  });

  // protects=#5175: if the User types or clicks while showNoteChange is still waiting for another Note to mount, the pending reveal cancels and never steals the cursor later; fails_when=a later frame moves the selection after the User already started typing
  test("cancels a pending reveal when the User types or clicks before the Note mounts", () => {
    const { handle, selections } = fakeEditor();

    showNoteChange("mind-1", { blockIds: ["target-block"] });
    expect(frames.length).toBeGreaterThan(0);

    view.dispatchEvent(new view.Event("keydown"));
    readMindHandle.current = handle;
    while (frames.length > 0) runNextFrame();

    expect(selections).toEqual([]);
  });
});

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stubEditorDom } from "../helpers/editorDom";

/*
 * ⌘Z and ⇧⌘Z in a Note's text, and Ctrl+Y off the Mac (#3115, #4166): the Note's own history
 * (including IME compositions across pauses longer than Yjs's capture timeout) and core-applied
 * changes belonging to that Note, never falling through to Library changes. Read as on Linux,
 * where ProseMirror's Mod is Ctrl and Ctrl+Y is a Redo key.
 */

vi.stubGlobal("navigator", {
  platform: "Linux x86_64",
  userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140",
});

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined },
}));

stubEditorDom();
const { Editor } = await import("@tiptap/core");
const { default: Collaboration } = await import("@tiptap/extension-collaboration");
const Y = await import("yjs");
const { MIND_CONTENT_FIELD } = await import("../../src/core/api");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { NoteUndoKeys } = await import("../../src/renderer/src/editor/noteUndoKeys");
const { forNote } = await import("../../src/renderer/src/editor/noteUndoOwners");
const { undoStackOf } = await import("../../src/renderer/src/editor/editorUndo");
const { registerMindEditor } = await import("../../src/renderer/src/editor/openEditors");
const { noteHandle } = await import("../../src/renderer/src/commands/handles");
const { pressesShortcut } = await import("../../src/renderer/src/commands/keymap");
const { clearFieldUndoPending, editCommands, markFieldUndoPending, placeAt } = await import(
  "../../src/renderer/src/commands/edit"
);
const { keepUndoInItsBox } = await import("../../src/renderer/src/commands/fieldUndo");
const { commands } = await import("../../src/renderer/src/commands/registry");
const { useUndo } = await import("../../src/renderer/src/undo");

beforeEach(() => {
  stubEditorDom();
  vi.stubGlobal("HTMLInputElement", window.HTMLInputElement);
  vi.stubGlobal("HTMLTextAreaElement", window.HTMLTextAreaElement);
  vi.stubGlobal("navigator", {
    platform: "Linux x86_64",
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140",
  });
  useUndo.setState({ done: [], undone: [], aside: [], line: null, running: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function noteWith(words: string) {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: new Y.Doc(), field: MIND_CONTENT_FIELD }),
      NoteUndoKeys,
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  editor.view.dispatch(editor.state.tr.insertText(words, 1));
  return editor;
}

/** A key as the window reads it on Linux, given to the Note: whether the Note took it. */
function press(editor: InstanceType<typeof Editor>, key: "z" | "Z" | "y", shift = false): boolean {
  let prevented = false;
  const event = {
    type: "keydown",
    key,
    keyCode: key === "y" ? 89 : 90,
    ctrlKey: true,
    shiftKey: shift,
    altKey: false,
    metaKey: false,
    preventDefault() {
      prevented = true;
    },
    getModifierState: () => false,
  };
  const handled = editor.view.someProp("handleKeyDown", (handle) =>
    handle(editor.view, event as never),
  );
  return Boolean(handled) || prevented;
}

/** One change on the app's Undo, either Library-wide (no `mindId`) or owned by a Note (`mindId`). */
function appChange(log: string[], label: string, mindId?: string) {
  const change = {
    said: (t: (key: "aiText.markedAsMine") => string) => t("aiText.markedAsMine"),
    undo: async () => {
      log.push(`${label} undone`);
    },
    redo: async () => {
      log.push(`${label} redone`);
    },
  };
  useUndo.getState().push(mindId !== undefined ? forNote(mindId, change) : change);
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Undo and Redo keys in a Note's text", () => {
  // protects=⌘Z and ⇧⌘Z / Ctrl+Y in a Note stay in that Note and never fall through to Library changes when the Note has nothing left to undo or redo (#4166); fails_when=pressing Undo or Redo past the Note's own history undoes or redoes a Library change; no_claim=a Comparison's column changes, which tests/renderer/comparisonRows.test.ts holds.
  test.each(["English words", "中文的字"])(
    "undoes and redoes the Note's step and never falls through to a Library change: %s",
    async (words) => {
      const log: string[] = [];
      const editor = noteWith(words);
      const unregister = registerMindEditor("mind-1", editor);
      try {
        appChange(log, "library");

        expect(press(editor, "z")).toBe(true);
        expect(editor.getText()).toBe("");
        await settled();
        expect(log).toEqual([]);

        // Nothing left in the Note: extra Undo must do nothing, never touching the Library change.
        expect(press(editor, "z")).toBe(true);
        await settled();
        expect(log).toEqual([]);

        expect(press(editor, "Z", true)).toBe(true);
        expect(editor.getText().trim()).toBe(words);
        await settled();
        expect(log).toEqual([]);

        // Nothing left to redo in the Note: extra Redo must also leave the Library untouched.
        expect(press(editor, "Z", true)).toBe(true);
        expect(press(editor, "y")).toBe(true);
        await settled();
        expect(log).toEqual([]);

        // Undo again, then Ctrl+Y redoes the Note step and still never touches the Library.
        expect(press(editor, "z")).toBe(true);
        expect(editor.getText()).toBe("");
        expect(press(editor, "y")).toBe(true);
        expect(editor.getText().trim()).toBe(words);
        expect(press(editor, "y")).toBe(true);
        await settled();
        expect(log).toEqual([]);
      } finally {
        unregister();
        editor.destroy();
      }
    },
  );

  // protects=a core-applied AI/agent change owned by this Note (`mindId`) still undoes and redoes from this Note once its Yjs stack is empty, while Library and other-Note changes are skipped (#3839, #4166); fails_when=Note-owned core changes are unreachable or another Note's / Library changes leak in.
  test("reaches this Note's own core-backed change, never another Note's or a Library change", async () => {
    const log: string[] = [];
    const editor = noteWith("Seed");
    const unregister = registerMindEditor("mind-1", editor);
    try {
      appChange(log, "library");
      appChange(log, "other-note", "mind-2");
      appChange(log, "this-note", "mind-1");

      // First Undo takes back the Note's own Yjs step.
      expect(press(editor, "z")).toBe(true);
      expect(editor.getText()).toBe("");
      await settled();
      expect(log).toEqual([]);

      // Second Undo reaches this Note's core-backed change.
      expect(press(editor, "z")).toBe(true);
      await vi.waitFor(() => expect(log).toEqual(["this-note undone"]));

      // Third Undo must stop — neither other-note nor library may be undone from mind-1.
      expect(press(editor, "z")).toBe(true);
      await settled();
      expect(log).toEqual(["this-note undone"]);

      // Redo brings back this Note's core-backed change first (LIFO, undone last), then the Note's Yjs step.
      expect(press(editor, "Z", true)).toBe(true);
      await vi.waitFor(() => expect(log).toEqual(["this-note undone", "this-note redone"]));
      expect(editor.getText()).toBe("");
      expect(press(editor, "Z", true)).toBe(true);
      expect(editor.getText().trim()).toBe("Seed");

      // Further Redo does nothing.
      expect(press(editor, "Z", true)).toBe(true);
      await settled();
      expect(log).toEqual(["this-note undone", "this-note redone"]);
    } finally {
      unregister();
      editor.destroy();
    }
  });

  // protects=a second Redo pressed while a Note's core-backed Redo is still in flight waits for the core Redo to settle before redoing the Note's own Yjs step; fails_when=the rapid second Redo runs editor.redo ahead of the in-flight core Redo
  test("rapid Redo waits for an in-flight core-backed Redo before redoing the Note's Yjs step", async () => {
    const order: string[] = [];
    const deferred = Promise.withResolvers<void>();
    const editor = noteWith("Seed");
    const unregister = registerMindEditor("mind-1", editor);
    try {
      useUndo.getState().push(
        forNote("mind-1", {
          said: (t) => t("aiText.markedAsMine"),
          undo: async () => {
            order.push("core-undo");
          },
          redo: async () => {
            order.push("core-redo-start");
            await deferred.promise;
            order.push("core-redo-end");
          },
        }),
      );

      expect(press(editor, "z")).toBe(true);
      expect(editor.getText()).toBe("");
      expect(press(editor, "z")).toBe(true);
      await vi.waitFor(() => expect(order).toEqual(["core-undo"]));

      // Press Redo twice rapidly while core redo is still pending.
      expect(press(editor, "Z", true)).toBe(true);
      await vi.waitFor(() => expect(order).toEqual(["core-undo", "core-redo-start"]));
      expect(press(editor, "Z", true)).toBe(true);
      // Yjs step must NOT have redone yet while core redo is in flight.
      expect(editor.getText()).toBe("");

      deferred.resolve();
      await vi.waitFor(() => expect(editor.getText().trim()).toBe("Seed"));
      expect(order).toEqual(["core-undo", "core-redo-start", "core-redo-end"]);
    } finally {
      unregister();
      editor.destroy();
    }
  });

  // protects=three rapid Redo presses across two core-backed changes and one Yjs text step select each core change once (never queuing the same core change twice) and restore all three steps in LIFO order; fails_when=the third press queues the second core change again and drops the Yjs redo
  test("rapid Redo across two core changes and one Yjs step restores all three without duplicate queuing", async () => {
    const order: string[] = [];
    const first = Promise.withResolvers<void>();
    const editor = noteWith("Seed");
    const unregister = registerMindEditor("mind-1", editor);
    try {
      useUndo.getState().push(
        forNote("mind-1", {
          said: (t) => t("aiText.markedAsMine"),
          undo: async () => {
            order.push("undo-B");
          },
          redo: async () => {
            order.push("redo-B");
          },
        }),
      );
      useUndo.getState().push(
        forNote("mind-1", {
          said: (t) => t("aiText.markedAsMine"),
          undo: async () => {
            order.push("undo-A");
          },
          redo: async () => {
            order.push("redo-A-start");
            await first.promise;
            order.push("redo-A-end");
          },
        }),
      );

      // Undo Yjs step, then core A, then core B.
      expect(press(editor, "z")).toBe(true);
      expect(editor.getText()).toBe("");
      expect(press(editor, "z")).toBe(true);
      expect(press(editor, "z")).toBe(true);
      await vi.waitFor(() => expect(order).toEqual(["undo-A", "undo-B"]));

      // Three rapid Redo presses while redo-B/redo-A are queued: must redo B, then A, then Yjs "Seed".
      expect(press(editor, "Z", true)).toBe(true);
      expect(press(editor, "Z", true)).toBe(true);
      expect(press(editor, "Z", true)).toBe(true);
      await vi.waitFor(() => expect(order).toEqual(["undo-A", "undo-B", "redo-B", "redo-A-start"]));
      expect(editor.getText()).toBe("");

      first.resolve();
      await vi.waitFor(() => expect(editor.getText().trim()).toBe("Seed"));
      expect(order).toEqual(["undo-A", "undo-B", "redo-B", "redo-A-start", "redo-A-end"]);
    } finally {
      unregister();
      editor.destroy();
    }
  });

  // protects=an IME composition spanning longer than Yjs's 500 ms captureTimeout lands as one step in the Note's history, so one Undo removes the committed Chinese text cleanly instead of reverting to raw pinyin preedit (#4166); fails_when=Undo after committing Chinese text restores intermediate preedit characters.
  test("IME composition across pauses longer than captureTimeout undoes in one step", () => {
    const editor = noteWith("港口公布高潮时间。");
    const stack = undoStackOf(editor);
    if (!stack) throw new Error("Missing Note undo stack.");
    try {
      stack.stopCapturing();
      const base = editor.state.doc.content.size - 1;

      // Step 1: preedit "mei" with composition id 7.
      editor.view.dispatch(editor.state.tr.insertText("mei", base).setMeta("composition", 7));
      expect(editor.getText()).toBe("港口公布高潮时间。mei");

      // Simulate a 650 ms pause while picking pinyin / candidate (> 500 ms Yjs captureTimeout).
      stack.lastChange = Date.now() - 650;
      editor.view.dispatch(
        editor.state.tr.insertText("meitian", base, base + 3).setMeta("composition", 7),
      );
      expect(editor.getText()).toBe("港口公布高潮时间。meitian");

      // Another 650 ms pause before committing "每天".
      stack.lastChange = Date.now() - 650;
      editor.view.dispatch(
        editor.state.tr.insertText("每天", base, base + 7).setMeta("composition", 7),
      );
      expect(editor.getText()).toBe("港口公布高潮时间。每天");

      // One Undo must remove "每天" completely, never reverting to "meitian".
      expect(press(editor, "z")).toBe(true);
      expect(editor.getText()).toBe("港口公布高潮时间。");

      // One Redo brings "每天" back.
      expect(press(editor, "Z", true)).toBe(true);
      expect(editor.getText()).toBe("港口公布高潮时间。每天");
    } finally {
      editor.destroy();
    }
  });

  // protects=Undo stays routed to each focused text place (conversation input, rename field, search field, palette from a Note) without leaking to Library Undo, while Library focus still runs Library Undo (#4166); fails_when=any text input or Note-opened palette falls through to Library Undo, or Library Undo stops working outside text.
  test("the window's own Undo changes the focused text box alone, never a Note, a footnote or another box", () => {
    const [note, slide, box, other] = [
      document.createElement("div"),
      document.createElement("div"),
      document.createElement("textarea"),
      document.createElement("input"),
    ];
    note.className = "tiptap ProseMirror";
    slide.className = "slide-text-editing";
    document.body.append(note, slide, box, other);
    const previousActive = Object.getOwnPropertyDescriptor(document, "activeElement");
    const refused = (target: Element, focused: Element, inputType = "historyUndo") => {
      Object.defineProperty(document, "activeElement", { configurable: true, value: focused });
      const event = new window.Event("beforeinput", { bubbles: true, cancelable: true });
      Object.assign(event, { inputType });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const stop = keepUndoInItsBox();
    try {
      expect(refused(box, box)).toBe(false);
      expect(refused(other, box)).toBe(true);
      expect(refused(note, box)).toBe(true);
      expect(refused(note, note, "historyRedo")).toBe(true);
      // A slide's text has no other history (#5188).
      expect(refused(slide, slide)).toBe(false);
      expect(refused(slide, box)).toBe(true);
      expect(refused(note, note, "insertText")).toBe(false);
    } finally {
      stop();
      if (previousActive) Object.defineProperty(document, "activeElement", previousActive);
      else Reflect.deleteProperty(document, "activeElement");
      for (const each of [note, slide, box, other]) each.remove();
    }
  });

  test("undo routing isolates text inputs and palette-from-Note while keeping Library Undo outside text", async () => {
    const log: string[] = [];
    const editor = noteWith("Hello");
    const unregister = registerMindEditor("mind-1", editor);
    const undoCommand = editCommands.find((command) => command.id === "edit.undo");
    if (!undoCommand) throw new Error("Missing edit.undo command.");
    const execCalls: string[] = [];
    const previousExec = document.execCommand;
    const previousActive = Object.getOwnPropertyDescriptor(document, "activeElement");
    let active: Element | null = document.body;
    Object.defineProperty(document, "activeElement", {
      configurable: true,
      get: () => active,
    });
    document.execCommand = ((command: string) => {
      execCalls.push(command);
      return true;
    }) as typeof document.execCommand;

    const composer = document.createElement("textarea");
    const rename = document.createElement("input");
    rename.type = "text";
    const search = document.createElement("input");
    search.type = "search";
    const button = document.createElement("button");
    document.body.append(composer, rename, search, button);
    try {
      appChange(log, "library");

      // Conversation input, rename field, search field: routed to "field", never Library Undo.
      for (const field of [composer, rename, search]) {
        active = field;
        expect(placeAt(field, "undo")).toBe("field");
        await undoCommand.run({ focus: null, selection: [], surface: "mind" });
      }
      expect(execCalls).toEqual(["undo", "undo", "undo"]);
      expect(log).toEqual([]);

      // Command palette opened while a Note had focus: routes to the Note, never Library Undo.
      active = search;
      noteHandle.current = { editor, mindId: "mind-1", doc: new Y.Doc(), place: "note" };
      try {
        await undoCommand.run({ focus: null, selection: [], surface: "palette", place: "note" });
        expect(editor.getText()).toBe("");
        expect(log).toEqual([]);

        // Second Undo from palette with Note empty: still does nothing, never Library Undo.
        await undoCommand.run({ focus: null, selection: [], surface: "palette", place: "note" });
        await settled();
        expect(log).toEqual([]);

        // Even with no noteHandle available, place === "note" never falls through to Library Undo.
        noteHandle.current = null;
        await undoCommand.run({ focus: null, selection: [], surface: "palette", place: "note" });
        await settled();
        expect(log).toEqual([]);
      } finally {
        noteHandle.current = null;
      }

      // Non-text focus (Library button / document.body): Library Undo runs as before.
      active = button;
      expect(placeAt(button, "undo")).toBeNull();
      await undoCommand.run({ focus: null, selection: [], surface: "library" });
      expect(log).toEqual(["library undone"]);
    } finally {
      document.execCommand = previousExec;
      if (previousActive) Object.defineProperty(document, "activeElement", previousActive);
      else Reflect.deleteProperty(document, "activeElement");
      composer.remove();
      rename.remove();
      search.remove();
      button.remove();
      unregister();
      editor.destroy();
    }
  });

  // protects=Ctrl+Y off Mac matches edit.redo in the shared shortcut helper, and an empty, non-composing Note input routes Edit menu Undo/Redo to its Note while typed or composing input keeps field Undo (#3839); fails_when=Ctrl+Y is missed in NoteAsk or Edit menu Undo leaves the empty Note input dead
  test("Ctrl+Y matches edit.redo off Mac, and empty Note input routes Edit commands to its Note", () => {
    const unregisterCommands = editCommands.map((command) => commands.register(command));
    const editor = noteWith("Hello");
    const unregister = registerMindEditor("mind-1", editor);
    const input = document.createElement("textarea");
    input.setAttribute("data-note-ask-input", "mind-1");
    document.body.appendChild(input);
    const previousActive = Object.getOwnPropertyDescriptor(document, "activeElement");
    Object.defineProperty(document, "activeElement", {
      configurable: true,
      get: () => input,
    });
    try {
      expect(
        pressesShortcut("edit.redo", {
          key: "y",
          code: "KeyY",
          metaKey: false,
          ctrlKey: true,
          shiftKey: false,
          altKey: false,
        }),
      ).toBe(true);
      const undoCommand = editCommands.find((command) => command.id === "edit.undo");
      if (!undoCommand) throw new Error("Missing edit.undo command.");
      const context = { focus: null, selection: [], surface: "mind" as const };

      input.value = "";
      expect(placeAt(input)).toBe("note");
      undoCommand.run(context);
      expect(editor.getText()).toBe("");

      editor.commands.redo();
      expect(editor.getText().trim()).toBe("Hello");

      input.value = "draft";
      expect(placeAt(input)).toBe("field");

      input.value = "";
      input.setAttribute("data-composing", "");
      expect(placeAt(input)).toBe("field");
      input.removeAttribute("data-composing");

      // Redo belongs to whatever the last undo acted on (#3839).
      const redoCommand = editCommands.find((command) => command.id === "edit.redo");
      if (!redoCommand) throw new Error("Missing edit.redo command.");
      const execCalls: string[] = [];
      const previousExec = document.execCommand;
      document.execCommand = ((command: string) => {
        execCalls.push(command);
        if (command === "undo" && input.value === "draft") input.value = "";
        else if (command === "redo" && input.value === "") input.value = "draft";
        return true;
      }) as typeof document.execCommand;
      try {
        // Order A: Note has an undone edit; typing in input and undoing back to empty keeps Redo on the input.
        undoCommand.run(context);
        expect(editor.getText()).toBe("");
        input.value = "draft";
        expect(placeAt(input, "undo")).toBe("field");
        undoCommand.run(context);
        expect(input.value).toBe("");
        expect(placeAt(input, "redo")).toBe("field");
        redoCommand.run(context);
        expect(input.value).toBe("draft");
        expect(editor.getText()).toBe("");

        // Order B: undo input back to empty, then undo again (acts on Note); Redo now belongs to the Note.
        editor.commands.redo();
        expect(editor.getText().trim()).toBe("Hello");
        input.value = "draft";
        undoCommand.run(context);
        expect(input.value).toBe("");
        expect(placeAt(input, "redo")).toBe("field");
        undoCommand.run(context);
        expect(editor.getText()).toBe("");
        expect(placeAt(input, "redo")).toBe("note");
        execCalls.length = 0;
        redoCommand.run(context);
        expect(editor.getText().trim()).toBe("Hello");
        expect(input.value).toBe("");
        expect(execCalls).toEqual([]);

        // Clearing pending field undo (e.g. blur or non-undo input) returns Redo to the Note.
        markFieldUndoPending(input);
        expect(placeAt(input, "redo")).toBe("field");
        clearFieldUndoPending(input);
        expect(placeAt(input, "redo")).toBe("note");
      } finally {
        document.execCommand = previousExec;
      }
    } finally {
      if (previousActive) Object.defineProperty(document, "activeElement", previousActive);
      else Reflect.deleteProperty(document, "activeElement");
      input.remove();
      unregister();
      for (const stop of unregisterCommands) stop();
      editor.destroy();
    }
  });
});

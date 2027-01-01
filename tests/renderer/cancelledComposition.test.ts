/**
 * A composition the User cancels, such as pinyin ended with Esc, in an editor bound to the Note's
 * Yjs document beside another window's, as in the app (#4105): it leaves the Note, its Undo and
 * Redo, and the app's Undo offer as they were, and gives back words it was typed over. A kept
 * composition is one step, as before.
 */
import type { Editor, JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { NodeSelection, type PluginView, TextSelection, type Transaction } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core";
import { asOneStep, offerEditorUndo, undoStackOf } from "../../src/renderer/src/editor/editorUndo";
import { drawHistory, keepHistory } from "../../src/renderer/src/editor/keptHistories";
import { NoteUndoKeys, redoInNote, undoInNote } from "../../src/renderer/src/editor/noteUndoKeys";
import { useUndo } from "../../src/renderer/src/undo";
import { boundEditorTo, editorExtensions, headlessEditor } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

vi.mock("../../src/renderer/src/core", () => {
  const nothing = new Proxy({}, { get: () => () => () => undefined });
  return { core: nothing, files: nothing };
});

const FROM_HUB = Symbol("hub");

beforeAll(stubEditorDom);
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => useUndo.setState({ done: [], undone: [], aside: [], line: null, running: null }));

/** The Note in the core and two windows kept in step through it, its content written by theirs. */
type Block = string | readonly (readonly string[])[];

/** A paragraph of `words`, or a table of `rows` of cells. */
const contentOf = (blocks: readonly Block[]) => ({
  type: "doc",
  content: blocks.map((block) =>
    typeof block === "string"
      ? paragraph(block)
      : {
          type: "table",
          content: block.map((row) => ({
            type: "tableRow",
            content: row.map((cell) => ({ type: "tableCell", content: [paragraph(cell)] })),
          })),
        },
  ),
});
const paragraph = (words: string) => ({
  type: "paragraph",
  ...(words && { content: [{ type: "text", text: words }] }),
});

function note(blocks: readonly Block[]) {
  const core = new Y.Doc();
  const docs = [new Y.Doc(), new Y.Doc()] as const;
  const all = [core, ...docs];
  for (const doc of all) {
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_HUB) return;
      for (const other of all) if (other !== doc) Y.applyUpdate(other, update, FROM_HUB);
    });
  }
  const editor = boundEditorTo(docs[0], [NoteUndoKeys], true);
  const other = boundEditorTo(docs[1]);
  other.commands.setContent(contentOf(blocks));
  return { editor, other, core };
}

const read = (editor: Editor) => {
  const lines: string[] = [];
  editor.state.doc.descendants((node) => {
    if (!node.isTextblock) return true;
    lines.push(node.textContent);
    return false;
  });
  return lines;
};

/** Where `words` are in the Note, `offset` characters into them. */
function at(editor: Editor, words: string, offset = words.length): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isTextblock) return found < 0;
    const index = node.textContent.indexOf(words);
    if (index >= 0) found = pos + 1 + index + offset;
    return false;
  });
  if (found < 0) throw new Error(`"${words}" isn't in the Note.`);
  return found;
}

function select(editor: Editor, from: number, to = from): void {
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
}

/** As 650 ms passing would: the history's clock is out of a fake timer's reach. */
function pause(editor: Editor): void {
  const history = undoStackOf(editor);
  if (history && history.lastChange > 0) history.lastChange -= 650;
}

let compositions = 100;

/** Hands the editor's plugins a composition event, as the view would. */
function dom(editor: Editor, type: "compositionstart" | "compositionend", data: string): void {
  for (const plugin of editor.state.plugins) {
    plugin.props.handleDOMEvents?.[type]?.call(plugin, editor.view, {
      type,
      data,
    } as CompositionEvent);
  }
}

/** Hands the editor's plugins Backspace's press, as the view would. */
function pressBackspace(editor: Editor): void {
  for (const plugin of editor.state.plugins) {
    plugin.props.handleDOMEvents?.keydown?.call(plugin, editor.view, {
      type: "keydown",
      key: "Backspace",
    } as KeyboardEvent);
  }
}

function pressCompositionKey(editor: Editor): void {
  const event = {
    type: "keydown",
    key: "Process",
    code: "KeyC",
    keyCode: 229,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
  } as KeyboardEvent;
  for (const plugin of editor.state.plugins) {
    const key = Reflect.get(plugin, "key");
    if (
      typeof key === "string" &&
      (key.startsWith("compositionHistory$") || key.startsWith("compositionSelection$"))
    )
      plugin.props.handleDOMEvents?.keydown?.call(plugin, editor.view, event);
  }
}

function finishWritingKey(editor: Editor, event: "keyup" | "pointerdown"): void {
  for (const plugin of editor.state.plugins) {
    const key = Reflect.get(plugin, "key");
    if (typeof key !== "string" || !key.startsWith("compositionHistory$")) continue;
    if (event === "keyup")
      plugin.props.handleDOMEvents?.keyup?.call(plugin, editor.view, {
        type: "keyup",
        key: "Process",
        code: "KeyC",
        keyCode: 229,
      } as KeyboardEvent);
    else
      plugin.props.handleDOMEvents?.pointerdown?.call(plugin, editor.view, {
        type: "pointerdown",
      } as PointerEvent);
  }
}

/**
 * An input method's composition as ProseMirror reads it from Chromium: its start, then each shown
 * text replacing the last (the first replacing the selection), a pause before each.
 */
function compose(editor: Editor) {
  const id = ++compositions;
  dom(editor, "compositionstart", "");
  // ProseMirror's own start deletes a selection across blocks, before any composed text.
  const { selection } = editor.state;
  if (!selection.$from.node(selection.$from.sharedDepth(selection.to)).inlineContent) {
    editor.view.dispatch(editor.state.tr.deleteSelection());
  }
  let shown = "";
  const show = (text: string) => {
    pause(editor);
    const { from, to } = editor.state.selection;
    const start = from - shown.length;
    const tr = text
      ? editor.state.tr.insertText(text, start, shown ? from : to)
      : editor.state.tr.delete(start, shown ? from : to);
    editor.view.dispatch(tr.setMeta("composition", id));
    shown = text;
  };
  /** Ends it with `data`, then waits as the editor does for ProseMirror's last write of it. */
  const end = async (data: string) => {
    dom(editor, "compositionend", data);
    await new Promise((done) => setTimeout(done, 60));
  };
  return {
    show(...texts: string[]) {
      for (const text of texts) show(text);
    },
    /** Esc: the shown text goes and the composition ends with nothing. */
    async cancel() {
      if (shown) show("");
      await end("");
    },
    /** Esc once the shown text is gone already, as with its paragraph. */
    cancelWithNothingShown: () => end(""),
    /** Esc, with nothing after it waited for. */
    cancelAtOnce() {
      if (shown) show("");
      dom(editor, "compositionend", "");
    },
    /** Backspace until no letter is left, which ends it with nothing too. */
    async backspace() {
      while (shown) show(shown.slice(0, -1));
      await end("");
    },
    async keep(text: string) {
      show(text);
      await end(text);
    },
  };
}

const selected = (editor: Editor) =>
  editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to);

const steps = (editor: Editor) => {
  const history = undoStackOf(editor);
  return { undo: history?.undoStack.length ?? 0, redo: history?.redoStack.length ?? 0 };
};

/** Types `words` at `pos` as one step of this window's, then lets its capture window pass. */
function type(editor: Editor, pos: number, words: string): void {
  asOneStep(editor, () => editor.commands.insertContentAt(pos, words));
  pause(editor);
}

const PLACES = {
  "at the start of a paragraph": { blocks: ["Tide turns.", "Other."], pos: "Tide", offset: 0 },
  "in the middle of a paragraph": { blocks: ["Tide turns.", "Other."], pos: "Tide", offset: 2 },
  "at the end of a paragraph": {
    blocks: ["Tide turns.", "Other."],
    pos: "Tide turns.",
    offset: 11,
  },
  "in an empty paragraph": { blocks: ["Tide turns.", "", "Other."], pos: "", offset: 0 },
  "in a table cell": { blocks: [[["Cell", "Two"]], "Other."], pos: "Cell", offset: 4 },
} as const;

/** The caret's place: an empty paragraph is the first one with no text. */
function placeOf(editor: Editor, place: (typeof PLACES)[keyof typeof PLACES]): number {
  if (place.pos) return at(editor, place.pos, place.offset);
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.type.name === "paragraph" && node.content.size === 0) found = pos + 1;
    return found < 0;
  });
  return found;
}

describe.each(Object.entries(PLACES))("a composition %s", (_, place) => {
  it("cancelled with nothing to Undo leaves the Note and its history as they were", async () => {
    const { editor, other } = note(place.blocks);
    const before = read(editor);
    select(editor, placeOf(editor, place));
    const was = steps(editor);
    const ime = compose(editor);
    ime.show("c", "chao", "chaoxi");
    await ime.cancel();
    expect(read(editor)).toEqual(before);
    expect(read(other)).toEqual(before);
    expect(steps(editor)).toEqual(was);
  });

  it("cancelled after an Undo: Undo gains no step and Redo still brings the undone words back", async () => {
    const { editor, other } = note(place.blocks);
    const before = read(editor);
    type(editor, at(editor, "Other.", 0), "Draft ");
    undoInNote(editor);
    expect(read(editor)).toEqual(before);
    select(editor, placeOf(editor, place));
    const ime = compose(editor);
    ime.show("c", "chao");
    other.commands.insertContentAt(at(other, "Other."), " Theirs.");
    ime.show("chaoxi");
    await ime.cancel();
    const theirs = before.map((line) => (line === "Other." ? "Other. Theirs." : line));
    expect(read(editor)).toEqual(theirs);
    redoInNote(editor);
    expect(read(editor)).toEqual(
      theirs.map((l) => (l === "Other. Theirs." ? "Draft Other. Theirs." : l)),
    );
    undoInNote(editor);
    expect(read(other)).toEqual(theirs);
  });

  it("kept: one step, which Undo takes back whole", async () => {
    const { editor } = note(place.blocks);
    const before = read(editor);
    select(editor, placeOf(editor, place));
    const ime = compose(editor);
    ime.show("c", "chao", "chaoxi");
    await ime.keep("潮汐");
    expect(read(editor).join("")).toContain("潮汐");
    undoInNote(editor);
    expect(read(editor)).toEqual(before);
  });
});

describe("a composition taken back with Backspace to no letter", () => {
  it("leaves the Note and its history as they were, and Redo brings back the undone words", async () => {
    const { editor } = note(["Tide turns.", "Other."]);
    type(editor, at(editor, "Other."), " Draft");
    undoInNote(editor);
    select(editor, at(editor, "Tide turns."));
    const was = steps(editor);
    const ime = compose(editor);
    ime.show("c", "ch", "chao");
    await ime.backspace();
    expect(read(editor)).toEqual(["Tide turns.", "Other."]);
    expect(steps(editor)).toEqual(was);
    redoInNote(editor);
    expect(read(editor)).toEqual(["Tide turns.", "Other. Draft"]);
  });
});

describe("Redo pressed at once after Esc", () => {
  it("brings back the undone words", () => {
    const { editor } = note(["Tide turns.", "Other."]);
    type(editor, at(editor, "Other."), " Draft");
    undoInNote(editor);
    select(editor, at(editor, "Tide turns."));
    const ime = compose(editor);
    ime.show("c", "chao");
    ime.cancelAtOnce();
    redoInNote(editor);
    expect(read(editor)).toEqual(["Tide turns.", "Other. Draft"]);
  });
});

describe("typing at once after a cancelled composition", () => {
  it("is a step of its own, apart from the one before the composition", async () => {
    const { editor } = note(["Tide turns.", "Other."]);
    asOneStep(editor, () => editor.commands.insertContentAt(at(editor, "Other."), " Draft"));
    select(editor, at(editor, "Tide turns."));
    const ime = compose(editor);
    ime.show("c", "chao");
    await ime.cancel();
    editor.commands.insertContentAt(at(editor, "Tide turns."), " Now");
    undoInNote(editor);
    expect(read(editor)).toEqual(["Tide turns.", "Other. Draft"]);
  });
});

describe("Backspace pressed at once after Esc", () => {
  /** Types " Draft" as a step, composes after or over `words` and cancels, then presses Backspace. */
  async function backspaceAtOnce(words: string, over: boolean) {
    const { editor } = note(["Tide turns.", "Other."]);
    type(editor, at(editor, "Other."), " Draft");
    select(editor, at(editor, words, over ? 0 : words.length), at(editor, words));
    const ime = compose(editor);
    ime.show("c", "chao");
    ime.cancelAtOnce();
    pressBackspace(editor);
    const { from: start, to: end } = editor.state.selection;
    editor.view.dispatch(editor.state.tr.delete(start === end ? end - 1 : start, end));
    await new Promise((done) => setTimeout(done, 60));
    return editor;
  }

  it("is a step of its own, which Undo takes back and Redo does again", async () => {
    const editor = await backspaceAtOnce("Tide turns.", false);
    expect(read(editor)).toEqual(["Tide turns", "Other. Draft"]);
    undoInNote(editor);
    expect(read(editor)).toEqual(["Tide turns.", "Other. Draft"]);
    redoInNote(editor);
    expect(read(editor)).toEqual(["Tide turns", "Other. Draft"]);
  });

  it("over the words given back takes them alone, which Undo puts back", async () => {
    const editor = await backspaceAtOnce("Tide", true);
    expect(read(editor)).toEqual([" turns.", "Other. Draft"]);
    undoInNote(editor);
    expect(read(editor)).toEqual(["Tide turns.", "Other. Draft"]);
  });
});

describe("a change from another window in the same paragraph", () => {
  it("stays through a cancelled composition, which leaves no step and keeps Redo", async () => {
    const { editor, other } = note(["Tide turns.", "Other."]);
    type(editor, at(editor, "Other."), " Draft");
    undoInNote(editor);
    select(editor, at(editor, "Tide turns."));
    const was = steps(editor);
    const ime = compose(editor);
    ime.show("c", "chao");
    other.commands.insertContentAt(at(other, "Tide", 0), "Big ");
    ime.show("chaoxi");
    await ime.cancel();
    expect(read(editor)).toEqual(["Big Tide turns.", "Other."]);
    expect(steps(editor)).toEqual(was);
    redoInNote(editor);
    expect(read(other)).toEqual(["Big Tide turns.", "Other. Draft"]);
  });

  it("stays when a kept composition is taken back", async () => {
    const { editor, other } = note(["Tide turns.", "Other."]);
    select(editor, at(editor, "Tide turns."));
    const ime = compose(editor);
    ime.show("c", "chao");
    other.commands.insertContentAt(at(other, "Tide", 0), "Big ");
    await ime.keep("潮");
    expect(read(editor)).toEqual(["Big Tide turns.潮", "Other."]);
    undoInNote(editor);
    expect(read(other)).toEqual(["Big Tide turns.", "Other."]);
  });
});

describe("a composition over selected words", () => {
  it("cancelled gives the selected words back, with nothing to Undo or Redo", async () => {
    const { editor } = note(["Tide turns.", "Other."]);
    select(editor, at(editor, "Tide", 0), at(editor, "Tide"));
    const was = steps(editor);
    const ime = compose(editor);
    ime.show("c", "chao");
    await ime.cancel();
    expect(read(editor)).toEqual(["Tide turns.", "Other."]);
    expect(steps(editor)).toEqual(was);
    expect(selected(editor)).toBe("Tide");
  });

  it("taken back with Backspace to no letter gives them back too, still selected, and keeps Redo", async () => {
    const { editor } = note(["Tide turns.", "Other."]);
    type(editor, at(editor, "Other."), " Draft");
    undoInNote(editor);
    select(editor, at(editor, "Tide", 0), at(editor, "Tide"));
    const was = steps(editor);
    const ime = compose(editor);
    ime.show("c", "ch", "cha");
    await ime.backspace();
    expect(read(editor)).toEqual(["Tide turns.", "Other."]);
    expect(steps(editor)).toEqual(was);
    expect(selected(editor)).toBe("Tide");
    redoInNote(editor);
    expect(read(editor)).toEqual(["Tide turns.", "Other. Draft"]);
  });

  it("cancelled once Redo's words are gone gives them back with no Redo to take them again", async () => {
    const { editor, other } = note(["Tide turns.", "Other.", "Third."]);
    type(editor, at(editor, "Other."), " Draft");
    undoInNote(editor);
    select(editor, at(editor, "Tide", 0), at(editor, "Tide"));
    const ime = compose(editor);
    ime.show("c", "chao");
    other.commands.deleteRange({ from: at(other, "Other.", 0) - 1, to: at(other, "Other.") + 1 });
    await ime.cancel();
    expect(read(editor)).toEqual(["Tide turns.", "Third."]);
    expect(selected(editor)).toBe("Tide");
    expect(steps(editor).redo).toBe(0);
    redoInNote(editor);
    expect(read(other)).toEqual(["Tide turns.", "Third."]);
  });

  it("kept replaces them in one step, which Undo takes back", async () => {
    const { editor } = note(["Tide turns.", "Other."]);
    select(editor, at(editor, "Tide", 0), at(editor, "Tide"));
    const ime = compose(editor);
    ime.show("c", "chao");
    await ime.keep("潮");
    expect(read(editor)).toEqual(["潮 turns.", "Other."]);
    undoInNote(editor);
    expect(read(editor)).toEqual(["Tide turns.", "Other."]);
  });

  it("kept with letters that were among them keeps those letters", async () => {
    const { editor } = note(["Tide turns.", "Other."]);
    select(editor, at(editor, "Tide", 0), at(editor, "Tide"));
    const ime = compose(editor);
    ime.show("ti");
    await ime.keep("T");
    expect(read(editor)).toEqual(["T turns.", "Other."]);
  });
});

describe("a composition over selected words in a paragraph another window deletes", () => {
  it("cancelled leaves this window's earlier step, with its Undo and Redo", async () => {
    const { editor, other } = note(["Tide turns.", "Other."]);
    type(editor, at(editor, "Other."), " Keep my work");
    select(editor, at(editor, "Tide", 0), at(editor, "Tide"));
    const ime = compose(editor);
    ime.show("c", "chao");
    other.commands.deleteRange({
      from: at(other, "chao turns.", 0) - 1,
      to: at(other, "chao turns.") + 1,
    });
    await ime.cancelWithNothingShown();
    expect(read(editor)).toEqual(["Other. Keep my work"]);
    expect(read(other)).toEqual(["Other. Keep my work"]);
    undoInNote(editor);
    expect(read(other)).toEqual(["Other."]);
    redoInNote(editor);
    expect(read(other)).toEqual(["Other. Keep my work"]);
  });
});

describe("a composition over words selected across two paragraphs", () => {
  it("cancelled gives back the words and the paragraph break, still selected, whoever wrote them", async () => {
    const { editor, other } = note(["One Tide", "Other turns."]);
    type(editor, at(editor, "Other turns."), " mine");
    other.commands.insertContentAt(at(other, "Other turns. mine"), " theirs");
    const from = at(editor, "Tide", 0);
    const to = at(editor, "Other");
    select(editor, from, to);
    const was = steps(editor);
    const ime = compose(editor);
    ime.show("c", "chao");
    await ime.cancel();
    expect(read(editor)).toEqual(["One Tide", "Other turns. mine theirs"]);
    expect(read(other)).toEqual(["One Tide", "Other turns. mine theirs"]);
    expect(steps(editor)).toEqual(was);
    expect([editor.state.selection.from, editor.state.selection.to]).toEqual([from, to]);
  });

  it("kept is one step with them, which Undo takes back whole", async () => {
    const { editor } = note(["One Tide", "Other turns."]);
    select(editor, at(editor, "Tide", 0), at(editor, "Other"));
    const ime = compose(editor);
    ime.show("c", "chao");
    await ime.keep("潮");
    expect(read(editor)).toEqual(["One 潮 turns."]);
    undoInNote(editor);
    expect(read(editor)).toEqual(["One Tide", "Other turns."]);
  });
});

describe("the app's Undo offer for the Note's last edit", () => {
  const offered = () => {
    const { editor, other } = note(["Tide turns.", "Other."]);
    type(editor, at(editor, "Other."), " Earlier.");
    offerEditorUndo(editor, (t) => t("aiText.markedAsMine"));
    expect(useUndo.getState().done).toHaveLength(1);
    select(editor, at(editor, "Tide turns."));
    return { editor, other };
  };

  it("survives a cancelled composition, and still takes the edit back", async () => {
    const { editor } = offered();
    const ime = compose(editor);
    ime.show("c", "chao");
    await ime.cancel();
    const [offer] = useUndo.getState().done;
    expect(offer).toBeDefined();
    if (offer) await useUndo.getState().undo(offer);
    expect(read(editor)).toEqual(["Tide turns.", "Other."]);
  });

  it("survives a cancelled composition while another window types", async () => {
    const { editor, other } = offered();
    const ime = compose(editor);
    ime.show("c");
    other.commands.insertContentAt(at(other, "Tide", 0), "Big ");
    ime.show("chao");
    await ime.cancel();
    expect(useUndo.getState().done).toHaveLength(1);
  });

  it("is withdrawn by a kept one", async () => {
    const { editor } = offered();
    const ime = compose(editor);
    ime.show("c", "chao");
    await ime.keep("潮");
    expect(useUndo.getState().done).toEqual([]);
  });
});

describe("Redo put back after a cancelled composition", () => {
  const CITED = {
    type: "paragraph",
    content: [
      { type: "text", text: "Rates rose ", marks: [{ type: "bold" }] },
      { type: "citation", attrs: { documentId: "doc-1", quote: "Rates rose in May." } },
    ],
  };
  const ROW = {
    type: "tableRow",
    content: ["C", "D"].map((cell) => ({ type: "tableCell", content: [paragraph(cell)] })),
  };

  it("brings back a whole paragraph with a Citation and a table row, with their marks, after edits around them", async () => {
    const { editor, other } = note(["Before.", [["Ann", "Bob"]], "After."]);
    asOneStep(editor, () => {
      const { schema, doc } = editor.state;
      let tableEnd = -1;
      doc.descendants((node, pos) => {
        if (node.type.name === "table") tableEnd = pos + node.nodeSize - 1;
        return tableEnd < 0;
      });
      const tr = editor.state.tr.insert(tableEnd, schema.nodeFromJSON(ROW));
      tr.insert(at(editor, "Before.") + 1, schema.nodeFromJSON(CITED));
      editor.view.dispatch(tr);
    });
    pause(editor);
    const made: JSONContent = editor.getJSON();
    undoInNote(editor);
    expect(read(editor)).toEqual(["Before.", "Ann", "Bob", "After."]);

    select(editor, at(editor, "After."));
    const ime = compose(editor);
    ime.show("c", "chao");
    await ime.cancel();
    other.commands.insertContentAt(at(other, "Before."), " More.");
    other.commands.insertContentAt(at(other, "After.", 0), "Theirs. ");
    other.commands.deleteRange({ from: at(other, "After.", 0), to: at(other, "After.", 3) });

    redoInNote(editor);
    const json: JSONContent = editor.getJSON();
    const [, cited, table] = json.content ?? [];
    expect(cited).toMatchObject(CITED);
    expect(cited?.content?.[1]?.attrs).toEqual(made.content?.[1]?.content?.[1]?.attrs);
    expect(table?.content?.[1]).toMatchObject(ROW);
    expect(read(other)).toEqual([
      "Before. More.",
      "Rates rose ",
      "Ann",
      "Bob",
      "C",
      "D",
      "Theirs. er.",
    ]);
  });
});

/** An editor drawing the Undo history its tab keeps, as ../../src/renderer/src/tabCopies does. */
function tabEditor(doc: Y.Doc, history: Y.UndoManager) {
  const editor = headlessEditor(
    [
      ...editorExtensions(),
      NoteUndoKeys,
      Collaboration.configure({
        document: doc,
        field: MIND_CONTENT_FIELD,
        yUndoOptions: { undoManager: history },
      }),
    ],
    true,
  );
  const sync = editor.state.plugins.find((plugin) => plugin.spec.key === ySyncPluginKey);
  const view = {
    get state() {
      return editor.state;
    },
    dispatch: (transaction: Transaction) => editor.view.dispatch(transaction),
    hasFocus: () => false,
  } as unknown as EditorView;
  let binding: PluginView | undefined;
  editor.on("transaction", () => binding?.update?.(view, editor.state));
  binding = sync?.spec.view?.(view);
  const drawn = drawHistory(history, editor);
  const close = () => {
    drawn();
    binding?.destroy?.();
    binding = undefined;
    if (!editor.isDestroyed) editor.destroy();
  };
  onTestFinished(close);
  return { editor, close };
}

/** A Note open in a tab whose history the tab keeps, its first lines in no step. */
function tabNote(mindId: string, lines: readonly Block[]) {
  const doc = new Y.Doc();
  const history = new Y.UndoManager(doc.getXmlFragment(MIND_CONTENT_FIELD), {
    trackedOrigins: new Set([ySyncPluginKey]),
  });
  onTestFinished(keepHistory(history, "tab", mindId));
  const shown = tabEditor(doc, history);
  shown.editor.commands.setContent(contentOf(lines));
  history.clear();
  return { doc, history, ...shown };
}

describe("a composition open as its Note closes or another Note opens", () => {
  it("leaves nothing open on the Note's history, and the next Note's history is its own", async () => {
    const a = tabNote("note-a", ["Tide turns.", "Other."]);
    type(a.editor, at(a.editor, "Other."), " Draft");
    undoInNote(a.editor);
    select(a.editor, at(a.editor, "Tide turns."));
    compose(a.editor).show("c", "chao");
    a.close();
    expect(a.history.redoStack).toHaveLength(0);
    const kept = a.history.undoStack.length;

    const b = tabNote("note-b", ["Bay.", "Shore."]);
    type(b.editor, at(b.editor, "Shore."), " Sand");
    undoInNote(b.editor);
    select(b.editor, at(b.editor, "Bay."));
    const ime = compose(b.editor);
    ime.show("c", "chao");
    await ime.cancel();
    expect(b.history.redoStack).toHaveLength(1);
    redoInNote(b.editor);
    expect(read(b.editor)).toEqual(["Bay.", "Shore. Sand"]);
    expect(a.history.undoStack).toHaveLength(kept);
    expect(a.history.redoStack).toHaveLength(0);

    const again = tabEditor(a.doc, a.history).editor;
    type(again, at(again, "Other."), " Later");
    offerEditorUndo(again, (t) => t("aiText.markedAsMine"));
    expect(useUndo.getState().done).toHaveLength(1);
    type(again, at(again, "Tide turns."), " Then");
    expect(useUndo.getState().done).toEqual([]);
  });
});

async function roundTripComposition(editor: Editor, before: JSONContent): Promise<void> {
  const after = editor.getJSON();
  await undoInNote(editor);
  expect(editor.getJSON()).toEqual(before);
  await redoInNote(editor);
  expect(editor.getJSON()).toEqual(after);
  await undoInNote(editor);
}

describe("a composition over a Document chip", () => {
  for (const selection of ["node", "text"] as const)
    for (const ending of ["keep", "cancel"] as const)
      it(`${selection} selection ${ending} replaces only the selected chip`, async () => {
        const { editor } = note(["Before.", "After."]);
        editor.commands.insertContentAt(at(editor, "Before."), {
          type: "documentChip",
          attrs: { documentId: "doc", name: "Tides" },
        });
        const history = undoStackOf(editor);
        if (history instanceof Y.UndoManager) history.clear();
        const before = editor.getJSON();
        let chip = -1;
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === "documentChip") chip = pos;
        });
        expect(chip).toBeGreaterThanOrEqual(0);
        editor.view.dispatch(
          editor.state.tr.setSelection(
            selection === "node"
              ? NodeSelection.create(editor.state.doc, chip)
              : TextSelection.create(editor.state.doc, chip, chip + 1),
          ),
        );
        const ime = compose(editor);
        expect(editor.state.selection.empty).toBe(true);
        expect(JSON.stringify(editor.getJSON())).not.toContain("documentChip");
        ime.show("chao");
        if (ending === "keep") {
          await ime.keep("潮汐");
          expect(read(editor)).toEqual(["Before.潮汐", "After."]);
          await roundTripComposition(editor, before);
        } else await ime.cancel();
        expect(editor.getJSON()).toEqual(before);
      });

  it("leaves the preceding edit available to Undo after cancellation", async () => {
    const { editor } = note(["Before.", "After."]);
    editor.commands.insertContentAt(at(editor, "Before."), {
      type: "documentChip",
      attrs: { documentId: "doc", name: "Tides" },
    });
    const history = undoStackOf(editor);
    if (history instanceof Y.UndoManager) history.clear();
    type(editor, at(editor, "After."), " Draft");
    const before = editor.getJSON();
    let chip = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "documentChip") chip = pos;
    });
    expect(chip).toBeGreaterThanOrEqual(0);
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, chip)),
    );
    const ime = compose(editor);
    ime.show("chao");
    await ime.cancel();
    expect(editor.getJSON()).toEqual(before);
    await undoInNote(editor);
    expect(read(editor)).toEqual(["Before.", "After."]);
    expect(JSON.stringify(editor.getJSON())).toContain("documentChip");
    await redoInNote(editor);
    expect(editor.getJSON()).toEqual(before);
  });
});

describe("a composition over a Block", () => {
  const blocks: JSONContent[] = [
    {
      type: "picture",
      attrs: { id: "picture", src: "data:image/png;base64,AA==", alt: "Picture" },
    },
    {
      type: "bulletList",
      attrs: { id: "list" },
      content: [{ type: "listItem", content: [paragraph("List words.")] }],
    },
  ];
  for (const block of blocks)
    for (const ending of ["keep", "cancel"] as const)
      it(`${block.type} ${ending} keeps other Blocks`, async () => {
        const { editor } = note(["Before.", "After."]);
        editor.commands.insertContentAt(at(editor, "Before.") + 1, block);
        const history = undoStackOf(editor);
        if (history instanceof Y.UndoManager) history.clear();
        const before = editor.getJSON();
        let pos = -1;
        editor.state.doc.descendants((node, at) => {
          if (node.type.name === block.type) pos = at;
        });
        expect(pos).toBeGreaterThanOrEqual(0);
        editor.view.dispatch(
          editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)),
        );
        pressCompositionKey(editor);
        const ime = compose(editor);
        expect(editor.state.selection.empty).toBe(true);
        expect(JSON.stringify(editor.getJSON())).not.toContain(`"type":"${block.type}"`);
        ime.show("chao");
        if (ending === "keep") {
          await ime.keep("潮汐");
          expect(read(editor)).toEqual(["Before.", "潮汐", "After."]);
          await roundTripComposition(editor, before);
        } else await ime.cancel();
        expect(editor.getJSON()).toEqual(before);
      });

  it("keeps another window's words when a selected Block's composition is cancelled", async () => {
    const { editor, other } = note(["Before.", "After."]);
    const picture = blocks[0];
    if (!picture) throw new Error("The picture is missing.");
    editor.commands.insertContentAt(at(editor, "Before.") + 1, picture);
    const history = undoStackOf(editor);
    if (history instanceof Y.UndoManager) history.clear();
    let pos = -1;
    editor.state.doc.descendants((node, at) => {
      if (node.type.name === "picture") pos = at;
    });
    expect(pos).toBeGreaterThanOrEqual(0);
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    pressCompositionKey(editor);
    const ime = compose(editor);
    ime.show("chao");
    other.commands.insertContentAt(at(other, "chao", 0), "Theirs. ");
    await ime.cancel();
    expect(JSON.stringify(editor.getJSON())).toContain('"type":"picture"');
    expect(read(editor)).toEqual(["Before.", "Theirs. ", "After."]);
    expect(read(other)).toEqual(read(editor));
  });

  for (const container of ["list", "table"] as const)
    for (const ending of ["keep", "cancel"] as const)
      it(`${ending} a selected picture inside a ${container}`, async () => {
        const { editor, other } = note(["Before.", "After."]);
        const picture = blocks[0];
        if (!picture) throw new Error("The picture is missing.");
        const inside = [paragraph("Inside before."), picture, paragraph("Inside after.")];
        const nested =
          container === "list"
            ? { type: "bulletList", content: [{ type: "listItem", content: inside }] }
            : {
                type: "table",
                content: [{ type: "tableRow", content: [{ type: "tableCell", content: inside }] }],
              };
        other.commands.setContent({
          type: "doc",
          content: [paragraph("Before."), nested, paragraph("After.")],
        });
        const before = editor.getJSON();
        let pos = -1;
        editor.state.doc.descendants((node, at) => {
          if (node.type.name === "picture") pos = at;
        });
        expect(pos).toBeGreaterThanOrEqual(0);
        editor.view.dispatch(
          editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)),
        );
        pressCompositionKey(editor);
        const ime = compose(editor);
        ime.show("chao");
        if (ending === "keep") {
          await ime.keep("潮汐");
          expect(read(editor)).toEqual([
            "Before.",
            "Inside before.",
            "潮汐",
            "Inside after.",
            "After.",
          ]);
          await roundTripComposition(editor, before);
        } else await ime.cancel();
        expect(editor.getJSON()).toEqual(before);
      });
});

describe("a writing key before composition", () => {
  for (const punctuation of [true, false])
    for (const end of ["keyup", "pointerdown"] as const)
      it(`${punctuation ? "keeps punctuation" : "restores the picture"} on ${end} when the key is not followed by composition`, async () => {
        const { editor } = note(["Before.", "After."]);
        editor.commands.insertContentAt(at(editor, "Before.") + 1, {
          type: "picture",
          attrs: { src: "data:image/png;base64,AA==", alt: "Picture" },
        });
        const history = undoStackOf(editor);
        if (history instanceof Y.UndoManager) history.clear();
        const before = editor.getJSON();
        let pos = -1;
        editor.state.doc.descendants((node, at) => {
          if (node.type.name === "picture") pos = at;
        });
        expect(pos).toBeGreaterThanOrEqual(0);
        editor.view.dispatch(
          editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)),
        );
        pressCompositionKey(editor);
        if (punctuation) editor.commands.insertContent("，");
        finishWritingKey(editor, end);
        select(editor, at(editor, "After."));
        const beforeComposition = editor.getJSON();
        if (!punctuation) expect(beforeComposition).toEqual(before);
        const ime = compose(editor);
        ime.show("chao");
        if (punctuation) {
          await ime.keep("潮汐");
          await undoInNote(editor);
          expect(editor.getJSON()).toEqual(beforeComposition);
          await undoInNote(editor);
        } else await ime.cancel();
        expect(editor.getJSON()).toEqual(before);
      });

  for (const ending of ["keep", "cancel"] as const)
    it(`${ending} keeps the replacement in the composition's history step`, async () => {
      const { editor, other } = note(["Before.", "After."]);
      editor.commands.insertContentAt(at(editor, "Before.") + 1, {
        type: "picture",
        attrs: { src: "data:image/png;base64,AA==", alt: "Picture" },
      });
      const history = undoStackOf(editor);
      if (history instanceof Y.UndoManager) history.clear();
      const before = editor.getJSON();
      let pos = -1;
      editor.state.doc.descendants((node, at) => {
        if (node.type.name === "picture") pos = at;
      });
      expect(pos).toBeGreaterThanOrEqual(0);
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)),
      );
      pressCompositionKey(editor);
      await Promise.resolve();
      const ime = compose(editor);
      ime.show("c", "ch", "chao", "chaoxi");
      if (ending === "keep") {
        await ime.keep("潮汐");
        expect(read(editor)).toEqual(["Before.", "潮汐", "After."]);
        await undoInNote(editor);
      } else await ime.cancel();
      expect(editor.getJSON()).toEqual(before);
      expect(other.getJSON()).toEqual(before);
    });

  it("keeps another window's words if the composition is cancelled", async () => {
    const { editor, other } = note(["Before.", "After."]);
    editor.commands.insertContentAt(at(editor, "Before.") + 1, {
      type: "picture",
      attrs: { src: "data:image/png;base64,AA==", alt: "Picture" },
    });
    let pos = -1;
    editor.state.doc.descendants((node, at) => {
      if (node.type.name === "picture") pos = at;
    });
    expect(pos).toBeGreaterThanOrEqual(0);
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    pressCompositionKey(editor);
    await Promise.resolve();
    const ime = compose(editor);
    ime.show("c", "chao");
    other.commands.insertContentAt(at(other, "chao", 0), "Theirs. ");
    await ime.cancel();
    expect(JSON.stringify(editor.getJSON())).toContain('"type":"picture"');
    expect(read(editor)).toEqual(["Before.", "Theirs. ", "After."]);
    expect(read(other)).toEqual(read(editor));
  });
});

describe("composing again after cancellation", () => {
  for (const withKey of [false, true])
    it(`composes after cancelling on a picture ${withKey ? "with" : "without"} a preceding key`, async () => {
      const { editor } = note(["Before.", "After."]);
      editor.commands.insertContentAt(at(editor, "Before.") + 1, {
        type: "picture",
        attrs: { src: "data:image/png;base64,AA==", alt: "Picture" },
      });
      const history = undoStackOf(editor);
      if (history instanceof Y.UndoManager) history.clear();
      const before = editor.getJSON();
      let pos = -1;
      editor.state.doc.descendants((node, at) => {
        if (node.type.name === "picture") pos = at;
      });
      expect(pos).toBeGreaterThanOrEqual(0);
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)),
      );
      if (withKey) pressCompositionKey(editor);
      const first = compose(editor);
      first.show("chao");
      await first.cancel();
      expect(editor.getJSON()).toEqual(before);
      expect(editor.state.selection).toBeInstanceOf(withKey ? NodeSelection : TextSelection);
      if (withKey) pressCompositionKey(editor);
      const second = compose(editor);
      second.show("hai");
      await second.keep("海");
      expect(read(editor)).toEqual(withKey ? ["Before.", "海", "After."] : ["Before.", "海After."]);
      await undoInNote(editor);
      expect(editor.getJSON()).toEqual(before);
    });

  it("replaces a text-selected chip after cancelling and composing again", async () => {
    const { editor } = note(["Before.", "After."]);
    editor.commands.insertContentAt(at(editor, "Before."), {
      type: "documentChip",
      attrs: { documentId: "doc", name: "Tides" },
    });
    const history = undoStackOf(editor);
    if (history instanceof Y.UndoManager) history.clear();
    const before = editor.getJSON();
    let chip = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "documentChip") chip = pos;
    });
    expect(chip).toBeGreaterThanOrEqual(0);
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, chip, chip + 1)),
    );
    pressCompositionKey(editor);
    const first = compose(editor);
    first.show("chao");
    await first.cancel();
    expect(editor.getJSON()).toEqual(before);
    expect(editor.state.selection).toBeInstanceOf(TextSelection);
    expect(editor.state.selection.empty).toBe(false);
    pressCompositionKey(editor);
    const second = compose(editor);
    second.show("hai");
    await second.keep("海");
    expect(read(editor)).toEqual(["Before.海", "After."]);
    await undoInNote(editor);
    expect(editor.getJSON()).toEqual(before);
  });
});

describe("selections left to the editor's existing composition handling", () => {
  for (const kind of ["equation", "table", "table-block"] as const)
    it(`${kind === "equation" ? "prepares" : "leaves"} ${kind}`, () => {
      const { editor, other } =
        kind !== "equation" ? note([[["One", "Two"]], "After."]) : note(["Before.", "After."]);
      if (kind === "equation") {
        other.commands.insertContentAt(at(other, "Before.") + 1, {
          type: "blockMath",
          attrs: { latex: "a+b" },
        });
        let pos = -1;
        editor.state.doc.descendants((node, at) => {
          if (node.type.name === "blockMath") pos = at;
        });
        expect(pos).toBeGreaterThanOrEqual(0);
        editor.view.dispatch(
          editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)),
        );
      } else if (kind === "table-block") {
        let pos = -1;
        editor.state.doc.descendants((node, at) => {
          if (node.type.name === "table") pos = at;
        });
        expect(pos).toBeGreaterThanOrEqual(0);
        editor.view.dispatch(
          editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)),
        );
        expect(editor.state.selection).toBeInstanceOf(CellSelection);
      } else {
        const cells: number[] = [];
        editor.state.doc.descendants((node, at) => {
          if (node.type.name === "tableCell") cells.push(at);
        });
        const first = cells[0];
        const last = cells.at(-1);
        if (first === undefined || last === undefined)
          throw new Error("The table cells are missing.");
        editor.view.dispatch(
          editor.state.tr.setSelection(CellSelection.create(editor.state.doc, first, last)),
        );
      }
      const before = editor.getJSON();
      const selection = editor.state.selection;
      dom(editor, "compositionstart", "");
      if (kind === "equation") {
        expect(editor.state.selection).toBeInstanceOf(TextSelection);
        expect(editor.getJSON()).toEqual(before);
      } else {
        expect(editor.state.selection.eq(selection)).toBe(true);
        expect(editor.getJSON()).toEqual(before);
      }
      dom(editor, "compositionend", "");
    });
});

describe("a composition cancelled before any candidate", () => {
  for (const kind of ["documentChip", "picture"] as const)
    it(`restores a selected ${kind}`, async () => {
      const { editor } = note(["Before.", "After."]);
      const content =
        kind === "documentChip"
          ? { type: kind, attrs: { documentId: "doc", name: "Tides" } }
          : { type: kind, attrs: { src: "data:image/png;base64,AA==", alt: "Picture" } };
      editor.commands.insertContentAt(
        at(editor, "Before.") + (kind === "picture" ? 1 : 0),
        content,
      );
      const before = editor.getJSON();
      let pos = -1;
      editor.state.doc.descendants((node, at) => {
        if (node.type.name === kind) pos = at;
      });
      expect(pos).toBeGreaterThanOrEqual(0);
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)),
      );
      const ime = compose(editor);
      await ime.cancelWithNothingShown();
      expect(editor.getJSON()).toEqual(before);
    });
});

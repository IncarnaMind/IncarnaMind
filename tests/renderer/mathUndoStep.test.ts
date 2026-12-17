/**
 * One visit to a formula's LaTeX field is one Undo step (#4105): `/math` and `/inline-math`, and a
 * formula already in the Note, in an editor bound to the Note's Yjs document beside another
 * window's, as in the app.
 */
import type { Editor, Extensions } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type PluginView, Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core";
import { BlockCommands } from "../../src/renderer/src/editor/blockCommands";
import {
  asOneStep,
  followSteps,
  offerEditorUndo,
  undoStackOf,
} from "../../src/renderer/src/editor/editorUndo";
import { drawHistory, keepHistory } from "../../src/renderer/src/editor/keptHistories";
import { MathEditing } from "../../src/renderer/src/editor/MathEditor";
import {
  fieldKey,
  MathField,
  type MathVisit,
  mathAt,
} from "../../src/renderer/src/editor/mathVisit";
import { noteSlashItems } from "../../src/renderer/src/editor/slashItems";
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

/** The Note's lines as the User reads them: a block formula as `$$…$$`, an inline one as `[…]`. */
function read(editor: Editor): string[] {
  const lines: string[] = [];
  editor.state.doc.forEach((block) => {
    if (block.type.name === "blockMath") {
      lines.push(`$$${block.attrs.latex}$$`);
      return;
    }
    let line = "";
    block.forEach((child: ProseMirrorNode) => {
      line += child.type.name === "inlineMath" ? `[${child.attrs.latex}]` : child.text;
    });
    lines.push(line);
  });
  return lines;
}

/** A paragraph of `words`, or a block formula for `$$…$$`. */
function block(words: string): Y.XmlElement {
  const formula = /^\$\$(.*)\$\$$/.exec(words);
  if (formula) {
    const element = new Y.XmlElement("blockMath");
    element.setAttribute("latex", formula[1] ?? "");
    return element;
  }
  const text = new Y.XmlText();
  text.insert(0, words);
  const element = new Y.XmlElement("paragraph");
  element.insert(0, [text]);
  return element;
}

/** The Note in the core and two windows, kept in step through it, each window's copy bound. */
function windows(lines: readonly string[]) {
  const core = new Y.Doc();
  core.getXmlFragment(MIND_CONTENT_FIELD).insert(0, lines.map(block));
  const docs = [new Y.Doc(), new Y.Doc()] as const;
  const all = [core, ...docs];
  for (const doc of docs) Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), FROM_HUB);
  for (const doc of all) {
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_HUB) return;
      for (const other of all) if (other !== doc) Y.applyUpdate(other, update, FROM_HUB);
    });
  }
  return docs;
}

/** An editor of the Note whose formula field, once opened, is `opened()`, as the app's is. */
function withField(make: (extra: Extensions) => Editor) {
  let field: MathField | null = null;
  let closed = false;
  const editor: Editor = make([
    BlockCommands,
    MathEditing.configure({
      onEdit: (pos: number, visit?: MathVisit) => {
        const opened = new MathField(editor, pos, visit);
        field = opened;
        closed = false;
        const follow = ({ transaction }: { transaction: Transaction }) => {
          if (opened.follow(transaction)) return;
          closed = true;
          opened.end();
          editor.off("transaction", follow);
        };
        editor.on("transaction", follow);
      },
    }),
  ]);
  const opened = (): MathField => {
    if (!field) throw new Error("No formula's field is open.");
    return field;
  };
  return { editor, opened, closed: () => closed };
}

function note(lines: readonly string[]) {
  const [mine, theirs] = windows(lines);
  const { editor, opened, closed } = withField((extra) => boundEditorTo(mine, extra));
  return { editor, other: boundEditorTo(theirs), opened, closed };
}

/** Where `words` end in the Note. */
function endOf(editor: Editor, words: string): number {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text?.includes(words)) {
      at = pos + (node.text.indexOf(words) + words.length);
    }
    return at < 0;
  });
  if (at < 0) throw new Error(`The Note has no "${words}".`);
  return at;
}

/** Chooses the slash item `id` for the query `typed`, the caret just after it. */
function slash(editor: Editor, id: "math" | "inline-math", typed: string): void {
  const to = endOf(editor, typed);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, to)));
  const item = noteSlashItems.find((each) => each.id === id);
  item?.run(editor, { from: to - typed.length, to });
}

/** As 650 ms passing would: the history's clock is the one Yjs read at load, out of a fake timer's reach. */
function pause(editor: Editor): void {
  const history = undoStackOf(editor);
  if (history && history.lastChange > 0) history.lastChange -= 650;
}

/** Types `latex` into the open field a character at a time, pausing between them. */
function typeInField(editor: Editor, field: MathField, latex: string, from = ""): void {
  let value = from;
  for (const character of latex) {
    pause(editor);
    value += character;
    field.write(value);
  }
}

function formulaPos(editor: Editor): number {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (at < 0 && mathAt(editor.state.doc, pos)) at = pos;
    return at < 0;
  });
  return at;
}

const steps = (editor: Editor) => {
  const history = undoStackOf(editor);
  return { undo: history?.undoStack.length ?? 0, redo: history?.redoStack.length ?? 0 };
};

const KINDS = {
  "/math": {
    id: "math",
    before: ["Tide /math", "Other."],
    typed: "/math",
    made: ["Tide ", "$$x^2$$", "Other."],
  },
  "/inline-math in the middle of a sentence": {
    id: "inline-math",
    before: ["Tide /inline-math turns.", "Other."],
    typed: "/inline-math",
    made: ["Tide [x^2] turns.", "Other."],
  },
} as const;

describe.each(Object.entries(KINDS))("a formula made with %s", (_, kind) => {
  it("is one Undo step with the query it replaced, and Redo brings it back whole", () => {
    const { editor, opened } = note(kind.before);
    slash(editor, kind.id, kind.typed);
    pause(editor);
    typeInField(editor, opened(), "x^2");
    opened().submit("x^2", true);
    opened().end();
    expect(read(editor)).toEqual(kind.made);
    const after = formulaPos(editor) + (editor.state.doc.nodeAt(formulaPos(editor))?.nodeSize ?? 0);
    expect(editor.state.selection.from).toBe(Selection.near(editor.state.doc.resolve(after)).from);
    editor.commands.undo();
    expect(read(editor)).toEqual(kind.before);
    editor.commands.redo();
    expect(read(editor)).toEqual(kind.made);
  });

  it.each([
    ["Esc", (field: MathField) => field.cancel()],
    ["Enter with an empty field", (field: MathField) => field.submit("", true)],
    ["a press elsewhere with an empty field", (field: MathField) => field.submit("", false)],
  ] as const)("%s puts the query back as typed, leaving no Undo or Redo step", (_, end) => {
    const { editor, opened } = note(kind.before);
    pause(editor);
    const before = steps(editor);
    slash(editor, kind.id, kind.typed);
    pause(editor);
    typeInField(editor, opened(), "x");
    pause(editor);
    opened().write("");
    end(opened());
    opened().end();
    expect(read(editor)).toEqual(kind.before);
    expect(steps(editor)).toEqual(before);
    expect(editor.state.selection.from).toBe(endOf(editor, kind.typed));
  });

  it("Esc after typing puts the query back too", () => {
    const { editor, opened } = note(kind.before);
    const before = steps(editor);
    slash(editor, kind.id, kind.typed);
    typeInField(editor, opened(), "x^2");
    opened().cancel();
    expect(read(editor)).toEqual(kind.before);
    expect(steps(editor)).toEqual(before);
    expect(editor.state.selection.from).toBe(endOf(editor, kind.typed));
  });

  it("a press elsewhere with text in the field keeps the formula, in one step", () => {
    const { editor, opened } = note(kind.before);
    slash(editor, kind.id, kind.typed);
    typeInField(editor, opened(), "x^2");
    opened().submit("x^2", false);
    opened().end();
    expect(read(editor)).toEqual(kind.made);
    editor.commands.undo();
    expect(read(editor)).toEqual(kind.before);
  });

  describe("while another window types in another paragraph", () => {
    const typeElsewhere = (other: Editor) => {
      other.commands.insertContentAt(endOf(other, "Other."), " Theirs.");
    };
    const withTheirs = (lines: readonly string[]) =>
      lines.map((line) => (line === "Other." ? "Other. Theirs." : line));

    it("submit and Undo leave their words", () => {
      const { editor, other, opened } = note(kind.before);
      slash(editor, kind.id, kind.typed);
      typeInField(editor, opened(), "x^");
      typeElsewhere(other);
      typeInField(editor, opened(), "2", "x^");
      opened().submit("x^2", true);
      opened().end();
      editor.commands.undo();
      expect(read(editor)).toEqual(withTheirs(kind.before));
      expect(read(other)).toEqual(withTheirs(kind.before));
      editor.commands.redo();
      expect(read(other)).toEqual(withTheirs(kind.made));
    });

    it("Esc leaves their words", () => {
      const { editor, other, opened } = note(kind.before);
      const before = steps(editor);
      slash(editor, kind.id, kind.typed);
      typeInField(editor, opened(), "x^");
      typeElsewhere(other);
      opened().cancel();
      expect(read(other)).toEqual(withTheirs(kind.before));
      expect(steps(editor)).toEqual(before);
    });
  });

  it("deleted by another window while the field is open, the field closes and Undo leaves no empty formula", () => {
    const { editor, other, opened, closed } = note(kind.before);
    slash(editor, kind.id, kind.typed);
    typeInField(editor, opened(), "x");
    const at = formulaPos(other);
    other.view.dispatch(
      other.state.tr.delete(at, at + (other.state.doc.nodeAt(at)?.nodeSize ?? 1)),
    );
    expect(closed()).toBe(true);
    editor.commands.undo();
    for (const window of [editor, other]) {
      expect(formulaPos(window)).toBe(-1);
      expect(read(window)[0]).toContain(kind.typed);
    }
    expect(read(editor)).toEqual(read(other));
  });

  it("with another step of this editor while the field is open, that step stays and Esc only takes the formula away", () => {
    const { editor, opened } = note(kind.before);
    slash(editor, kind.id, kind.typed);
    typeInField(editor, opened(), "x");
    asOneStep(editor, () => editor.commands.insertContentAt(endOf(editor, "Other."), " Mine."));
    const mine = undoStackOf(editor)?.undoStack.at(-1);
    typeInField(editor, opened(), "^2", "x");
    opened().cancel();
    expect(read(editor)).toEqual([kind.before[0].replace(kind.typed, ""), "Other. Mine."]);
    expect(undoStackOf(editor)?.undoStack).toContain(mine);
  });

  it("with words typed in the Note at once after the field writes, Esc keeps them", () => {
    const { editor, other, opened } = note(kind.before);
    slash(editor, kind.id, kind.typed);
    typeInField(editor, opened(), "x");
    editor.commands.insertContentAt(endOf(editor, "Other."), " Mine.");
    opened().cancel();
    expect(read(editor)).toEqual([kind.before[0].replace(kind.typed, ""), "Other. Mine."]);
    expect(read(other)).toEqual(read(editor));
  });
});

describe("a formula already in the Note", () => {
  const BEFORE = ["Tide", "$$a+b$$", "Other."];
  const open = (lines = BEFORE) => {
    const opened = note(lines);
    opened.editor.commands.editMath(formulaPos(opened.editor));
    pause(opened.editor);
    return opened;
  };

  it("edited with pauses, then Enter: one Undo gives back the old formula", () => {
    const { editor, opened } = open();
    typeInField(editor, opened(), "^2", "a+b");
    opened().submit("a+b^2", true);
    opened().end();
    expect(read(editor)).toEqual(["Tide", "$$a+b^2$$", "Other."]);
    editor.commands.undo();
    expect(read(editor)).toEqual(BEFORE);
    editor.commands.redo();
    expect(read(editor)).toEqual(["Tide", "$$a+b^2$$", "Other."]);
  });

  it("edited, then Esc: the old formula is back and no step is left", () => {
    const { editor, opened } = open();
    const before = steps(editor);
    typeInField(editor, opened(), "^2", "a+b");
    opened().cancel();
    expect(read(editor)).toEqual(BEFORE);
    expect(steps(editor)).toEqual(before);
    const after = formulaPos(editor) + (editor.state.doc.nodeAt(formulaPos(editor))?.nodeSize ?? 0);
    expect(editor.state.selection.from).toBe(Selection.near(editor.state.doc.resolve(after)).from);
  });

  it("opened and closed with Esc untouched leaves no step", () => {
    const { editor, opened } = open();
    const before = steps(editor);
    opened().cancel();
    expect(read(editor)).toEqual(BEFORE);
    expect(steps(editor)).toEqual(before);
  });

  it("emptied, then Enter: the formula goes, and one Undo brings it back with its old text", () => {
    const { editor, opened } = open();
    typeInField(editor, opened(), "", "a+b");
    pause(editor);
    opened().write("a+");
    pause(editor);
    opened().write("");
    pause(editor);
    opened().submit("", true);
    opened().end();
    expect(read(editor)).toEqual(["Tide", "Other."]);
    editor.commands.undo();
    expect(read(editor)).toEqual(BEFORE);
  });

  it("edited while another window types in another paragraph: Esc and Undo leave their words", () => {
    const { editor, other, opened } = open();
    typeInField(editor, opened(), "^", "a+b");
    other.commands.insertContentAt(endOf(other, "Other."), " Theirs.");
    opened().cancel();
    expect(read(other)).toEqual(["Tide", "$$a+b$$", "Other. Theirs."]);
  });

  it("with another step of this editor while the field is open, that step stays and Esc puts the formula back", () => {
    const { editor, opened } = open();
    typeInField(editor, opened(), "^", "a+b");
    asOneStep(editor, () => editor.commands.insertContentAt(endOf(editor, "Other."), " Mine."));
    const mine = undoStackOf(editor)?.undoStack.at(-1);
    typeInField(editor, opened(), "2", "a+b^");
    opened().cancel();
    expect(read(editor)).toEqual(["Tide", "$$a+b$$", "Other. Mine."]);
    expect(undoStackOf(editor)?.undoStack).toContain(mine);
  });

  it("with words typed in the Note at once after the field writes, Esc keeps them", () => {
    const { editor, other, opened } = open();
    typeInField(editor, opened(), "^2", "a+b");
    editor.commands.insertContentAt(endOf(editor, "Other."), " Mine.");
    opened().cancel();
    expect(read(editor)).toEqual(["Tide", "$$a+b$$", "Other. Mine."]);
    expect(read(other)).toEqual(read(editor));
  });
});

/** An editor bound to `doc` with the Undo history its tab keeps, as ../../src/renderer/src/tabCopies does. */
function tabEditor(doc: Y.Doc, history: Y.UndoManager, extra: Extensions) {
  const editor = headlessEditor([
    ...editorExtensions(),
    ...extra,
    Collaboration.configure({
      document: doc,
      field: MIND_CONTENT_FIELD,
      yUndoOptions: { undoManager: history },
    }),
  ]);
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
  onTestFinished(() => binding?.destroy?.());
  return { editor, end: () => binding?.destroy?.() };
}

/** The Undo history a tab keeps for the Note, through every editor drawn in it. */
function tabHistory(doc: Y.Doc): Y.UndoManager {
  const history = new Y.UndoManager(doc.getXmlFragment(MIND_CONTENT_FIELD), {
    trackedOrigins: new Set([ySyncPluginKey]),
  });
  onTestFinished(keepHistory(history, "tab", "note"));
  return history;
}

it("after submit, the tab closed and opened again: Undo still takes the one step back", () => {
  const [doc] = windows(KINDS["/math"].before);
  const history = tabHistory(doc);
  let shown: { editor: Editor; end: () => void } | null = null;
  const { editor, opened } = withField((extra) => {
    shown = tabEditor(doc, history, extra);
    return shown.editor;
  });
  slash(editor, "math", "/math");
  typeInField(editor, opened(), "x^2");
  opened().submit("x^2", true);
  opened().end();
  (shown as { end: () => void } | null)?.end();
  editor.destroy();
  const again = tabEditor(doc, history, []).editor;
  expect(read(again)).toEqual(KINDS["/math"].made);
  again.commands.undo();
  expect(read(again)).toEqual(KINDS["/math"].before);
});

describe("the app's Undo and what follows the Note's steps", () => {
  it.each([
    ["Esc", (field: MathField) => field.cancel()],
    ["a press elsewhere with an empty field", (field: MathField) => field.submit("", false)],
  ] as const)("hear a visit taken back with %s, and nothing is offered after it", (_, end) => {
    const [doc] = windows(KINDS["/math"].before);
    const history = tabHistory(doc);
    const { editor, opened } = withField((extra) => tabEditor(doc, history, extra).editor);
    onTestFinished(drawHistory(history, editor));
    asOneStep(editor, () => editor.commands.insertContentAt(endOf(editor, "Other."), " Earlier."));
    const earlier = history.undoStack.at(-1);
    if (!earlier) throw new Error("The edit made no step.");
    const followed = followSteps(editor, [earlier]);
    offerEditorUndo(editor, (t) => t("aiText.markedAsMine"));
    expect(useUndo.getState().done).toHaveLength(1);
    pause(editor);
    slash(editor, "math", "/math");
    typeInField(editor, opened(), "x");
    expect(followed?.onTop()).toBe(false);
    end(opened());
    opened().end();
    expect(read(editor)).toEqual(["Tide /math", "Other. Earlier."]);
    expect(useUndo.getState().done).toEqual([]);
    expect(useUndo.getState().undone).toEqual([]);
    expect(followed?.state()).toBe("done");
    expect(followed?.onTop()).toBe(true);
    expect(history.redoStack).toEqual([]);
  });
});

describe("the field's own input method", () => {
  it.each(["Enter", "Escape"])("owns %s while it composes", (key) => {
    expect(fieldKey({ key, shiftKey: false, nativeEvent: { isComposing: true } })).toBeNull();
  });

  it("leaves Enter to submit and Esc to cancel once it is done, and Shift-Enter to the field", () => {
    const done = { shiftKey: false, nativeEvent: { isComposing: false } };
    expect(fieldKey({ ...done, key: "Enter" })).toBe("submit");
    expect(fieldKey({ ...done, key: "Escape" })).toBe("cancel");
    expect(fieldKey({ ...done, key: "Enter", shiftKey: true })).toBeNull();
  });
});

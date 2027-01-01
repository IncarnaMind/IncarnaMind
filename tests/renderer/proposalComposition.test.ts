/**
 * What an input method composes among a pending change's words, in real bound editors (#4392):
 * the composed words never carry the AI's mark, and every decision keeps them, whatever comes
 * between the composition's start and its end: another window typing, an AI write landing, the
 * change decided in another window, a second composition, the editor closing, or no end at all.
 */
import { Editor, type Extensions } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { type PluginView, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import {
  ProposalReview,
  resolveInEditor,
  shownCopySlice,
} from "../../src/renderer/src/editor/proposalReview";
import { markKeyOf } from "../../src/shared/markKeys";
import { diffStateVectors } from "../../src/shared/proposalRollback";
import { recordedTarget, resolveProposals } from "../../src/shared/proposals";
import { editorExtensions, typeText } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

const FROM_HUB = Symbol("hub");
const REQUEST = "req-ai";
const CHANGE = { id: "change-ai", request: REQUEST, target: recordedTarget("22") };
const LATER = { id: "change-later", request: "req-later", target: recordedTarget("") };
const WORD = { id: "word:w:ins#1", request: "word:w:ins#1", target: null };
const AI = { [GENERATED_MARK]: {} };
const AI_LETTERS = /[a-z_]/g;

interface Window {
  editor: Editor;
  close(): void;
}

/** An editor bound to its own copy of the Note, as a window's is; the binding runs by hand. */
function openWindow(doc: Y.Doc): Window {
  const extensions: Extensions = [
    ...editorExtensions(),
    ProposalReview,
    Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
  ];
  const content = { type: "doc", content: [{ type: "paragraph" }] };
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({ element, extensions, content });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  const sync = editor.state.plugins.find((plugin) => plugin.spec.key === ySyncPluginKey);
  const view = {
    get state() {
      return editor.state;
    },
    dispatch: (tr: Transaction) => editor.view.dispatch(tr),
    hasFocus: () => false,
  } as unknown as EditorView;
  let binding: PluginView | undefined;
  editor.on("transaction", () => binding?.update?.(view, editor.state));
  binding = sync?.spec.view?.(view);
  let open = true;
  return {
    editor,
    close() {
      if (!open) return;
      open = false;
      binding?.destroy?.();
      editor.destroy();
      element.remove();
    },
  };
}

function paragraph(id: string, text: string): Y.XmlElement {
  const element = new Y.XmlElement("paragraph");
  element.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  element.insert(0, [new Y.XmlText(text)]);
  return element;
}

const textOf = (blocks: Y.XmlFragment, index: number) =>
  (blocks.get(index) as Y.XmlElement).get(0) as Y.XmlText;

/**
 * The Note "11 22." / "33 44.", with a change the AI wrote waiting: "22" removed, `added` added
 * after it. A change from a Word file has no AI words. Every window syncs with the core and each
 * other at once, as the app's do.
 */
function note(windows = 2, change: typeof CHANGE | typeof WORD = CHANGE, added = "pqr_stu") {
  const core = new Y.Doc();
  const blocks = core.getXmlFragment(MIND_CONTENT_FIELD);
  core.transact(() => blocks.insert(0, [paragraph("a", "11 22."), paragraph("b", "33 44.")]));
  const before = Y.decodeStateVector(Y.encodeStateVector(core));
  core.transact(() => {
    const text = textOf(blocks, 0);
    text.format(3, 2, { [markKeyOf(PROPOSAL_DELETE_MARK, change.id)]: change });
    text.insert(5, added, {
      [markKeyOf(PROPOSAL_INSERT_MARK, change.id)]: change,
      ...(change === CHANGE && AI),
    });
  });
  const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
  const docs = Array.from({ length: windows }, () => new Y.Doc());
  for (const doc of docs) Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), FROM_HUB);
  const all = [core, ...docs];
  for (const doc of all) {
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_HUB) return;
      for (const other of all) if (other !== doc) Y.applyUpdate(other, update, FROM_HUB);
    });
  }
  const opened = docs.map(openWindow);
  return { core, blocks, staged, windows: opened };
}
type Note = ReturnType<typeof note>;

function at(editor: Editor, words: string, offset: number): number {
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

function caret(editor: Editor, words: string, offset: number): void {
  const pos = at(editor, words, offset);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
}

/**
 * An input method's updates at the caret, each replacing the one before, as ProseMirror reads
 * them, after the editor's own handlers saw the composition start.
 */
function compose(editor: Editor, updates: readonly string[], id: number): void {
  const start = { type: "compositionstart" } as CompositionEvent;
  editor.view.someProp("handleDOMEvents", (handlers) => {
    handlers.compositionstart?.(editor.view, start);
  });
  let shown = "";
  for (const update of updates) {
    const to = editor.state.selection.from;
    editor.view.dispatch(
      editor.state.tr.insertText(update, to - shown.length, to).setMeta("composition", id),
    );
    shown = update;
  }
}

async function commit(editor: Editor, committed: string): Promise<void> {
  for (const plugin of editor.state.plugins) {
    plugin.props.handleDOMEvents?.compositionend?.call(plugin, editor.view, {
      data: committed,
    } as CompositionEvent);
  }
  await Promise.resolve();
  await Promise.resolve();
}

/** The names of the marks on `words`, or null when they aren't in the Note. */
function marksOn(editor: Editor, words: string): string[] | null {
  let marks: Set<string> | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (!node.isText) return true;
    const from = at(editor, words, 0);
    if (pos + node.nodeSize <= from || pos >= from + words.length) return false;
    marks ??= new Set();
    for (const mark of node.marks) marks.add(mark.type.name);
    return false;
  });
  return marks ? [...(marks as Set<string>)].sort() : null;
}

type Decision = "Reject item" | "Reject all" | "staged rollback" | "Accept";

function decide(n: Note, decision: Decision, editor: Editor, id = CHANGE.id): void {
  if (decision === "staged rollback") {
    n.core.transact(() =>
      resolveProposals(n.blocks, (ref) => ref.request === REQUEST, "reject", undefined, n.staged),
    );
  } else if (decision === "Reject all") resolveInEditor(editor, "all", "reject");
  else resolveInEditor(editor, new Set([id]), decision === "Accept" ? "accept" : "reject");
}

const COMPOSED = "你好";

/**
 * Starts a composition in the AI's words, lets `interruption` happen before it ends, and
 * returns the window whose Note is read and decided in, and whether the decision already came.
 */
type Interruption = (n: Note, decision: Decision) => Promise<{ reader: Editor; decided: boolean }>;

const startInAiWords = (editor: Editor, id = 1) => {
  caret(editor, "pqr_stu", 3);
  compose(editor, ["N", "NI", COMPOSED], id);
};

const INTERRUPTIONS: Record<string, Interruption> = {
  "another window types": async (n) => {
    const [mine, other] = n.windows.map((each) => each.editor);
    if (!mine || !other) throw new Error("Two windows are open.");
    startInAiWords(mine);
    caret(other, "33 44.", 3);
    typeText(other, "R");
    await commit(mine, COMPOSED);
    return { reader: mine, decided: false };
  },
  "an AI write lands": async (n) => {
    const mine = n.windows[0]?.editor;
    if (!mine) throw new Error("A window is open.");
    startInAiWords(mine);
    n.core.transact(() =>
      textOf(n.blocks, 1).insert(3, "θικ", {
        [markKeyOf(PROPOSAL_INSERT_MARK, LATER.id)]: LATER,
        ...AI,
      }),
    );
    await commit(mine, COMPOSED);
    return { reader: mine, decided: false };
  },
  "the decision arrives from another window": async (n, decision) => {
    const [mine, other] = n.windows.map((each) => each.editor);
    if (!mine || !other) throw new Error("Two windows are open.");
    startInAiWords(mine);
    decide(n, decision, other);
    await commit(mine, COMPOSED);
    return { reader: mine, decided: true };
  },
  "a second composition starts": async (n) => {
    const mine = n.windows[0]?.editor;
    if (!mine) throw new Error("A window is open.");
    startInAiWords(mine);
    caret(mine, "33 44.", 3);
    compose(mine, ["Z", "ZH", "中文"], 2);
    await commit(mine, "中文");
    return { reader: mine, decided: false };
  },
  "the editor closes": async (n) => {
    const [mine, other] = n.windows;
    if (!mine || !other) throw new Error("Two windows are open.");
    startInAiWords(mine.editor);
    mine.close();
    return { reader: other.editor, decided: false };
  },
  "the composition never ends": async (n) => {
    const mine = n.windows[0]?.editor;
    if (!mine) throw new Error("A window is open.");
    startInAiWords(mine);
    return { reader: mine, decided: false };
  },
};

const DECISIONS: Decision[] = ["Reject item", "Reject all", "staged rollback", "Accept"];

/** What the Note must hold after `decision`: the User's words once, and the AI's only on Accept. */
function expectDecided(reader: Editor, decision: Decision): void {
  const text = reader.state.doc.textContent;
  expect(text.split(COMPOSED).length - 1).toBe(1);
  expect(marksOn(reader, COMPOSED)).toEqual([]);
  if (decision === "Accept") {
    expect(text).toContain(`pqr${COMPOSED}_stu`);
    expect(text).not.toContain("22");
  } else {
    expect(text.match(AI_LETTERS) ?? []).toEqual([]);
    expect(text).toContain(`11 22${COMPOSED}.`);
  }
}

describe("composing among a pending change's words (#4392)", () => {
  beforeAll(stubEditorDom);
  afterAll(() => vi.unstubAllGlobals());

  // protects=words an input method composes inside the AI's pending words survive Reject item, Reject all, the staged rollback and Accept when anything comes before the composition ends, and never carry the AI's mark; fails_when=a Reject removes text that carries the Proposal's mark but not the AI's, or a composition inherits GENERATED_MARK
  describe.each(Object.keys(INTERRUPTIONS))("when %s", (name) => {
    it.each(DECISIONS)("%s keeps the composed words", async (decision) => {
      const n = note();
      try {
        const interruption = INTERRUPTIONS[name];
        if (!interruption) throw new Error(name);
        const { reader, decided } = await interruption(n, decision);
        if (!decided) {
          expect(marksOn(reader, COMPOSED)).toEqual([]);
          decide(n, decision, reader);
        }
        expectDecided(reader, decision);
      } finally {
        for (const each of n.windows) each.close();
      }
    });
  });

  // protects=a clean composition at either edge of, or inside, the words a change adds or removes leaves no Proposal or AI mark once committed, and every decision keeps it; fails_when=compositionend leaves the committed words marked or a decision removes them
  const CLEAN: [string, string, number][] = [
    ["inside the words it adds", "pqr_stu", 3],
    ["at the end of the words it adds", "pqr_stu", 7],
    ["at the start of the words it adds", "pqr_stu", 0],
    ["inside the words it removes", "22", 1],
  ];
  describe.each(CLEAN)("a clean composition %s", (_where, words, offset) => {
    it.each(DECISIONS)("is unmarked and kept by %s", async (decision) => {
      const n = note(1);
      try {
        const editor = n.windows[0]?.editor;
        if (!editor) throw new Error("A window is open.");
        caret(editor, words, offset);
        compose(editor, ["N", "NI", COMPOSED], 1);
        expect(marksOn(editor, COMPOSED)).toEqual([]);
        await commit(editor, COMPOSED);
        expect(marksOn(editor, COMPOSED)).toEqual([]);
        decide(n, decision, editor);
        const text = editor.state.doc.textContent;
        expect(text.split(COMPOSED).length - 1).toBe(1);
        expect(marksOn(editor, COMPOSED)).toEqual([]);
        if (decision !== "Accept") expect(text.match(AI_LETTERS) ?? []).toEqual([]);
      } finally {
        for (const each of n.windows) each.close();
      }
    });
  });

  // protects=words composed inside a change from a Word file, which has no AI words, stay when another window rejects it before or after the composition ends; fails_when=the composed words are born with the change's mark and go with it
  describe.each([true, false])("in a change from a Word file, ended first: %s", (endedFirst) => {
    it.each(["Reject item", "Reject all"] as const)(
      "%s from another window keeps them",
      async (decision) => {
        const n = note(2, WORD);
        try {
          const [mine, other] = n.windows.map((each) => each.editor);
          if (!mine || !other) throw new Error("Two windows are open.");
          startInAiWords(mine);
          expect(marksOn(mine, COMPOSED)).toEqual([]);
          if (endedFirst) await commit(mine, COMPOSED);
          decide(n, decision, other, WORD.id);
          if (!endedFirst) await commit(mine, COMPOSED);
          for (const reader of [mine, other]) {
            expect(reader.state.doc.textContent).toContain(`11 22${COMPOSED}.`);
            expect(reader.state.doc.textContent.match(AI_LETTERS) ?? []).toEqual([]);
          }
        } finally {
          for (const each of n.windows) each.close();
        }
      },
    );
  });

  // protects=words composed among the AI's pending words and moved with them before the composition ends go with the move, as a copied slice keeps the User's words, and a Reject keeps them; fails_when=the composed words carry the change's mark, so the copied slice leaves them out and the move deletes them
  it("keeps words composed among the AI's words when they are moved before the composition ends", async () => {
    const n = note(1);
    try {
      const mine = n.windows[0]?.editor;
      if (!mine) throw new Error("A window is open.");
      startInAiWords(mine);
      const from = at(mine, COMPOSED, 0);
      const to = at(mine, ".", 1);
      const range = TextSelection.create(mine.state.doc, from, to);
      mine.view.dispatch(mine.state.tr.setSelection(range));
      const moved = shownCopySlice(range.content());
      const target = at(mine, "33 44.", 6);
      const tr = mine.state.tr.deleteSelection();
      const dropAt = tr.mapping.map(target);
      mine.view.dispatch(tr.replaceRange(dropAt, dropAt, moved).setMeta("uiEvent", "drop"));
      await commit(mine, COMPOSED);
      expect(mine.state.doc.textContent).toBe(`11 22pqr33 44.${COMPOSED}_stu.`);
      decide(n, "Reject item", mine);
      expect(mine.state.doc.textContent).toBe(`11 2233 44.${COMPOSED}_stu.`);
    } finally {
      for (const each of n.windows) each.close();
    }
  });

  // protects=with the AI's own "你好" among its words and the caret moved past it before the composition ends, a Reject removes the AI's and keeps the User's; fails_when=the end of the composition unmarks words by their text near the caret
  it("keeps the User's composed words, not the AI's same words, when the caret moved on", async () => {
    const n = note(1, CHANGE, `pqr${COMPOSED}stu`);
    try {
      const editor = n.windows[0]?.editor;
      if (!editor) throw new Error("A window is open.");
      caret(editor, "pqr", 1);
      compose(editor, ["N", "NI", COMPOSED], 1);
      caret(editor, `qr${COMPOSED}`, 4);
      await commit(editor, COMPOSED);
      decide(n, "Reject item", editor);
      expect(editor.state.doc.textContent).toBe(`11 22.33 44.`.replace("22.", `22${COMPOSED}.`));
    } finally {
      for (const each of n.windows) each.close();
    }
  });
});

/**
 * Real bound-editor tests for staged Proposal rollback (#4392):
 * drives `boundEditorTo(doc, [ProposalReview])` (full ProseMirror + Tiptap + y-tiptap binding)
 * to verify:
 * 1. User typing, paste, and IME composition never carry `GENERATED_MARK` or Proposal marks.
 * 2. Every structural edit that makes `y-tiptap` rewrite AI text under the User's client (Enter,
 *    multi-paragraph paste, Backspace join into the User's line, cross-line delete/replace,
 *    list item Enter, table cell Enter) obeys:
 *      Note after rollback === Note before rollback minus every AI character
 *    (0 User characters lost, 0 AI characters left, 0 pending Proposals).
 * 3. A deterministic seeded sweep over type, delete, replace, Enter, join, and paste (1 to 4
 *    edits) in one window and in two windows across all 5 writing kinds holds `lost === 0` and
 *    `left === 0`.
 */
import type { Editor } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { ownProposalMarksPlugin } from "../../src/renderer/src/editor/proposalTyping";
import { markKeyOf } from "../../src/shared/markKeys";
import { diffStateVectors, type StagedClockRanges } from "../../src/shared/proposalRollback";
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { boundEditorTo, headlessEditor, pressEnter, typeText } from "../helpers/editor";

const REQUEST = "req-staged";

function makeParagraph(
  id: string,
  text: string,
  opts?: { generated?: boolean; proposalId?: string },
): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  if (opts?.proposalId) {
    setProposal(p, blockProposal({ id: opts.proposalId, request: REQUEST }, "insert", ""));
  }
  const xmlText = new Y.XmlText();
  if (text.length > 0) {
    xmlText.insert(0, text, opts?.generated ? { [GENERATED_MARK]: {} } : {});
  }
  p.insert(0, [xmlText]);
  return p;
}

function makeList(id: string, items: readonly string[], proposalId: string): Y.XmlElement {
  const list = new Y.XmlElement("bulletList");
  list.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  setProposal(list, blockProposal({ id: proposalId, request: REQUEST }, "insert", ""));
  list.insert(
    0,
    items.map((text, idx) => {
      const item = new Y.XmlElement("listItem");
      item.insert(0, [makeParagraph(`${id}-li-${idx}`, text, { generated: true })]);
      return item;
    }),
  );
  return list;
}

function makeTable(
  id: string,
  rows: readonly (readonly string[])[],
  proposalId: string,
): Y.XmlElement {
  const table = new Y.XmlElement("table");
  table.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  setProposal(table, blockProposal({ id: proposalId, request: REQUEST }, "insert", ""));
  table.insert(
    0,
    rows.map((cells, r) => {
      const row = new Y.XmlElement("tableRow");
      row.insert(
        0,
        cells.map((text, c) => {
          const cell = new Y.XmlElement("tableCell");
          cell.insert(0, [makeParagraph(`${id}-r${r}-c${c}`, text, { generated: true })]);
          return cell;
        }),
      );
      return row;
    }),
  );
  return table;
}

function pressBackspace(editor: Editor): void {
  const view = editor.view;
  Object.defineProperty(view, "endOfTextblock", { value: () => true });
  const event = {
    type: "keydown",
    key: "Backspace",
    keyCode: 8,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    preventDefault() {},
    getModifierState: () => false,
  };
  const handled = editor.state.plugins.some((plugin) =>
    plugin.props.handleKeyDown?.call(plugin, view, event as never),
  );
  if (!handled) {
    const { from, to } = editor.state.selection;
    if (from < to) editor.view.dispatch(editor.state.tr.delete(from, to));
  }
}

function pasteParagraphs(editor: Editor, paragraphs: readonly string[]): void {
  const { schema } = editor.state;
  const pType = schema.nodes.paragraph;
  if (!pType) throw new Error("Missing paragraph node");
  if (paragraphs.length === 1) {
    const text = paragraphs[0] ?? "";
    const slice = new Slice(Fragment.from(text ? schema.text(text) : []), 0, 0);
    editor.view.dispatch(editor.state.tr.replaceSelection(slice).setMeta("uiEvent", "paste"));
    return;
  }
  const nodes = paragraphs.map((line) => pType.create(null, line ? schema.text(line) : null));
  const slice = new Slice(Fragment.from(nodes), 1, 1);
  editor.view.dispatch(editor.state.tr.replaceSelection(slice).setMeta("uiEvent", "paste"));
}

function setCursorAt(editor: Editor, needle: string, offsetInside = 0): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isTextblock) return found < 0;
    const idx = node.textContent.indexOf(needle);
    if (idx >= 0) {
      found = pos + 1 + idx + offsetInside;
      return false;
    }
    return true;
  });
  if (found < 0) throw new Error(`Needle "${needle}" not found in "${readAllText(editor)}"`);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, found)));
  return found;
}

function selectBetween(
  editor: Editor,
  startNeedle: string,
  startOffset: number,
  endNeedle: string,
  endOffset: number,
): void {
  const from = setCursorAt(editor, startNeedle, startOffset);
  const to = setCursorAt(editor, endNeedle, endOffset);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
}

function readAllText(editor: Editor): string {
  const parts: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isTextblock) {
      parts.push(node.textContent);
      return false;
    }
    return true;
  });
  return parts.join("\n");
}

function readFlatChars(editor: Editor): string {
  let out = "";
  editor.state.doc.descendants((node) => {
    if (node.isText && node.text) out += node.text;
    return true;
  });
  return out;
}

function marksOnSubstring(editor: Editor, needle: string): string[] {
  const found = new Set<string>();
  editor.state.doc.descendants((node) => {
    if (!node.isText || !node.text?.includes(needle)) return true;
    for (const mark of node.marks) found.add(mark.type.name);
    return true;
  });
  return [...found];
}

/** An input method's updates at the caret, each replacing the one before, as ProseMirror reads them. */
/** An input method's updates, after the editor's handlers saw it start at a caret with no page. */
function compose(editor: Editor, updates: readonly string[], id = 1): void {
  const view = {
    get state() {
      return editor.state;
    },
    dispatch: (tr: Transaction) => editor.view.dispatch(tr),
    composing: false,
    dom: { ownerDocument: { getSelection: () => null }, contains: () => false },
  } as unknown as EditorView;
  for (const plugin of editor.state.plugins) {
    plugin.props.handleDOMEvents?.compositionstart?.call(plugin, view, {} as CompositionEvent);
  }
  let shown = "";
  for (const update of updates) {
    const to = editor.state.selection.from;
    editor.view.dispatch(
      editor.state.tr.insertText(update, to - shown.length, to).setMeta("composition", id),
    );
    shown = update;
  }
}

async function commitComposition(editor: Editor, committed: string): Promise<void> {
  for (const plugin of editor.state.plugins) {
    plugin.props.handleDOMEvents?.compositionend?.call(plugin, editor.view, {
      data: committed,
    } as CompositionEvent);
  }
  await Promise.resolve();
  await Promise.resolve();
}

interface Harness {
  core: Y.Doc;
  coreBlocks: Y.XmlFragment;
  docs: Y.Doc[];
  editors: Editor[];
  staged: StagedClockRanges;
  syncAll(): void;
  rollback(): void;
  destroy(): void;
}

function createHarness(
  setupInitial: (blocks: Y.XmlFragment) => void,
  stageWriting: (blocks: Y.XmlFragment) => void,
  windowCount = 1,
  withReview = true,
): Harness {
  const core = new Y.Doc();
  const coreBlocks = core.getXmlFragment(MIND_CONTENT_FIELD);
  core.transact(() => setupInitial(coreBlocks));

  const before = Y.decodeStateVector(Y.encodeStateVector(core));
  core.transact(() => stageWriting(coreBlocks));
  const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));

  const docs: Y.Doc[] = [];
  const editors: Editor[] = [];
  for (let i = 0; i < windowCount; i++) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), "from-core");
    const editor = boundEditorTo(doc, withReview ? [ProposalReview] : []);
    docs.push(doc);
    editors.push(editor);
  }

  const syncAll = () => {
    for (const doc of docs) {
      Y.applyUpdate(core, Y.encodeStateAsUpdate(doc), "from-editor");
    }
    const coreState = Y.encodeStateAsUpdate(core);
    for (const doc of docs) {
      Y.applyUpdate(doc, coreState, "from-core");
    }
  };

  const rollback = () => {
    syncAll();
    core.transact(() => {
      resolveProposals(coreBlocks, (ref) => ref.request === REQUEST, "reject", undefined, staged);
    });
    const coreState = Y.encodeStateAsUpdate(core);
    for (const doc of docs) {
      Y.applyUpdate(doc, coreState, "from-core");
    }
  };

  const destroy = () => {
    for (const editor of editors) editor.destroy();
    for (const doc of docs) doc.destroy();
    core.destroy();
  };

  return { core, coreBlocks, docs, editors, staged, syncAll, rollback, destroy };
}

type WritingKind = "paragraphs-end" | "paragraphs-middle" | "inline-change" | "list" | "table";

function createKindHarness(kind: WritingKind, windowCount = 1, withReview = true): Harness {
  if (kind === "paragraphs-end") {
    return createHarness(
      (blocks) => blocks.insert(0, [makeParagraph("u0", "USER_OPEN")]),
      (blocks) =>
        blocks.insert(1, [
          makeParagraph("ai1", "alpha bravo charlie", { generated: true, proposalId: "p-1" }),
          makeParagraph("ai2", "delta echo foxtrot", { generated: true, proposalId: "p-2" }),
        ]),
      windowCount,
      withReview,
    );
  }
  if (kind === "paragraphs-middle") {
    return createHarness(
      (blocks) =>
        blocks.insert(0, [makeParagraph("u0", "USER_TOP"), makeParagraph("u1", "USER_BOTTOM")]),
      (blocks) =>
        blocks.insert(1, [
          makeParagraph("ai1", "alpha bravo", { generated: true, proposalId: "p-1" }),
          makeParagraph("ai2", "charlie delta", { generated: true, proposalId: "p-2" }),
        ]),
      windowCount,
      withReview,
    );
  }
  if (kind === "inline-change") {
    return createHarness(
      (blocks) => blocks.insert(0, [makeParagraph("u0", "KEEP:OLD_WORD:END")]),
      (blocks) => {
        const p = blocks.get(0) as Y.XmlElement;
        const text = p.get(0) as Y.XmlText;
        text.format(5, 8, {
          [markKeyOf(PROPOSAL_DELETE_MARK, "inl-1")]: { id: "inl-1", request: REQUEST },
        });
        text.insert(13, "pqr stu", {
          [GENERATED_MARK]: {},
          [markKeyOf(PROPOSAL_INSERT_MARK, "inl-1")]: { id: "inl-1", request: REQUEST },
        });
      },
      windowCount,
      withReview,
    );
  }
  if (kind === "list") {
    return createHarness(
      (blocks) => blocks.insert(0, [makeParagraph("u0", "USER_HEAD")]),
      (blocks) => blocks.insert(1, [makeList("lst-1", ["alpha one", "bravo two"], "p-list")]),
      windowCount,
      withReview,
    );
  }
  return createHarness(
    (blocks) => blocks.insert(0, [makeParagraph("u0", "USER_HEAD")]),
    (blocks) =>
      blocks.insert(1, [
        makeTable(
          "tbl-1",
          [
            ["alpha", "bravo"],
            ["charlie", "delta"],
          ],
          "p-tbl",
        ),
      ]),
    windowCount,
    withReview,
  );
}

function editorAt(h: Harness, index = 0): Editor {
  const ed = h.editors[index];
  if (!ed) throw new Error(`Missing editor at ${index}`);
  return ed;
}

describe("bound-editor staged Proposal rollback (#4392)", () => {
  // protects=User typing, paste (inline and multi-paragraph), and IME composition inside every kind of pending writing never carry GENERATED_MARK, PROPOSAL_INSERT_MARK, or PROPOSAL_DELETE_MARK in a real bound editor; fails_when=User characters inherit AI or Proposal marks
  it("never gives User typing, paste, or IME composition GENERATED_MARK or Proposal marks", async () => {
    const kinds: { kind: WritingKind; anchor: string; offset: number }[] = [
      { kind: "paragraphs-end", anchor: "alpha bravo", offset: 5 },
      { kind: "inline-change", anchor: "pqr stu", offset: 3 },
      { kind: "list", anchor: "alpha one", offset: 5 },
      { kind: "table", anchor: "charlie", offset: 3 },
    ];

    for (const withReview of [true, false]) {
      for (const { kind, anchor, offset } of kinds) {
        // 1. Typing
        const hType = createKindHarness(kind, 1, withReview);
        const edType = hType.editors[0];
        if (!edType) throw new Error("Missing editor");
        setCursorAt(edType, anchor, offset);
        typeText(edType, "TYPED1");
        expect(marksOnSubstring(edType, "TYPED1"), `${kind} typing (review=${withReview})`).toEqual(
          [],
        );
        hType.destroy();

        // 2. Inline paste
        const hPaste = createKindHarness(kind, 1, withReview);
        const edPaste = hPaste.editors[0];
        if (!edPaste) throw new Error("Missing editor");
        setCursorAt(edPaste, anchor, offset);
        pasteParagraphs(edPaste, ["PASTED1"]);
        expect(
          marksOnSubstring(edPaste, "PASTED1"),
          `${kind} paste (review=${withReview})`,
        ).toEqual([]);
        hPaste.destroy();

        // 3. Multi-paragraph paste (except table cells, where single-paragraph paste stays in cell)
        if (kind !== "table") {
          const hMulti = createKindHarness(kind, 1, withReview);
          const edMulti = hMulti.editors[0];
          if (!edMulti) throw new Error("Missing editor");
          setCursorAt(edMulti, anchor, offset);
          pasteParagraphs(edMulti, ["PASTE_A", "PASTE_B"]);
          expect(marksOnSubstring(edMulti, "PASTE_A"), `${kind} multi-paste A`).toEqual([]);
          expect(marksOnSubstring(edMulti, "PASTE_B"), `${kind} multi-paste B`).toEqual([]);
          hMulti.destroy();
        }

        // 4. IME composition: never the AI's mark; the Proposal's comes off once it commits.
        const hIme = createKindHarness(kind, 1, withReview);
        const edIme = hIme.editors[0];
        if (!edIme) throw new Error("Missing editor");
        setCursorAt(edIme, anchor, offset);
        compose(edIme, ["N", "NI", "你好"]);
        expect(marksOnSubstring(edIme, "你好"), `${kind} mid-composition`).not.toContain(
          GENERATED_MARK,
        );
        await commitComposition(edIme, "你好");
        expect(marksOnSubstring(edIme, "你好"), `${kind} IME (review=${withReview})`).toEqual([]);
        hIme.destroy();
      }
    }
  });

  // protects=ownProposalMarksPlugin performs zero full-document walks on caret moves, deletions, or typing/pasting in a Note with no pending change, and walks before.doc only when newly inserted text carries a Proposal mark; fails_when=a transaction without a marked insertion walks the document
  it("does zero document walks on caret moves and typing with no pending change", () => {
    const h = createHarness(
      (blocks) => blocks.insert(0, [makeParagraph("u0", "Plain User text here.")]),
      () => {},
      1,
      false,
    );
    const schema = editorAt(h).state.schema;
    const insertMark = schema.marks[PROPOSAL_INSERT_MARK];
    if (!insertMark) throw new Error("Missing proposalInsert mark");

    let state = EditorState.create({
      doc: editorAt(h).state.doc,
      plugins: [ownProposalMarksPlugin()],
    });
    h.destroy();

    const applyAndCountWalks = (tr: ReturnType<EditorState["tr"]["insertText"]>) => {
      const spy = vi.spyOn(state.doc, "descendants");
      state = state.apply(tr);
      const count = spy.mock.calls.length;
      spy.mockRestore();
      return count;
    };

    // Caret move in a plain Note: 0 walks.
    expect(applyAndCountWalks(state.tr.setSelection(TextSelection.create(state.doc, 3)))).toBe(0);
    // Typing in a plain Note: 0 walks per keystroke.
    for (const ch of "hello world") {
      expect(applyAndCountWalks(state.tr.insertText(ch, state.selection.from))).toBe(0);
    }
    // Pasting in a plain Note: 0 walks.
    expect(
      applyAndCountWalks(
        state.tr.insertText("pasted words", state.selection.from).setMeta("uiEvent", "paste"),
      ),
    ).toBe(0);
    // Deletion in a plain Note: 0 walks.
    expect(applyAndCountWalks(state.tr.delete(2, 5))).toBe(0);

    // Add a pending Proposal mark to part of the paragraph.
    const mark = insertMark.create({ id: "p-1", request: REQUEST });
    state = state.apply(state.tr.addMark(1, 6, mark));

    // Caret move and typing outside the Proposal mark: still 0 walks.
    expect(applyAndCountWalks(state.tr.setSelection(TextSelection.create(state.doc, 10)))).toBe(0);
    expect(applyAndCountWalks(state.tr.insertText("Z", 10))).toBe(0);
    expect(applyAndCountWalks(state.tr.delete(10, 11))).toBe(0);

    // Composition inside the Proposal mark: 0 walks (deferred to compositionend).
    expect(
      applyAndCountWalks(
        state.tr.replaceWith(3, 3, schema.text("ni", [mark])).setMeta("composition", 7),
      ),
    ).toBe(0);

    // Non-composition insertion that inherits the Proposal mark: walks before.doc once and strips it.
    expect(applyAndCountWalks(state.tr.replaceWith(3, 3, schema.text("X", [mark])))).toBe(1);
    expect(state.doc.rangeHasMark(3, 4, insertMark)).toBe(false);
  });

  const readsPerKey = (paragraphs: number, pendingBlock = false) => {
    const editor = headlessEditor();
    const plugins = editor.state.plugins.filter((plugin) =>
      /^(ownProposalMarks|proposalBlocksTyped)\$/.test((plugin as unknown as { key: string }).key),
    );
    expect(plugins).toHaveLength(2);
    const lines = Array.from({ length: paragraphs }, (_, index) => ({
      type: "paragraph",
      attrs: {},
      content: [{ type: "text", text: `Plain User line ${index}.`, marks: [] as object[] }],
    }));
    if (pendingBlock) {
      lines.splice(paragraphs - 2, 0, {
        type: "paragraph",
        attrs: { [PROPOSAL_ATTRIBUTE]: { kind: "insert", id: "p-near-end", request: "r-1" } },
        content: [{ type: "text", text: "The AI's new line.", marks: [{ type: GENERATED_MARK }] }],
      });
    }
    const doc = editor.schema.nodeFromJSON({ type: "doc", content: lines });
    let state = EditorState.create({ doc, plugins, selection: TextSelection.create(doc, 3) });
    const reads = [
      vi.spyOn(Fragment.prototype, "child"),
      vi.spyOn(Fragment.prototype, "forEach"),
      vi.spyOn(Fragment.prototype, "nodesBetween"),
    ];
    for (const key of "abc") state = state.apply(state.tr.insertText(key));
    const count = reads.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    for (const spy of reads) spy.mockRestore();
    return count;
  };

  // protects=with no pending change, a key typed in a long Note makes the change plugins read no more of it than in a short one: neither walks the Note, by descendants or child by child (carryEscapedProposalText among them); fails_when=a typing guard walks every node on each key
  it("reads no more of a long Note than a short one per key with nothing pending", () => {
    expect(readsPerKey(2_000)).toBe(readsPerKey(20));
  });

  // protects=with a pending Block near the end of a long Note, each key reads the Note once at most (about 5 reads a paragraph), so twice the paragraphs cost at most twice the reads; fails_when=a key walks the Note more than once, or once per pending span
  it("reads a long Note at most once per key with a pending Block near its end", () => {
    const half = readsPerKey(500, true);
    const full = readsPerKey(1_000, true);
    expect(full).toBeLessThanOrEqual(2 * half);
    expect(full).toBeLessThanOrEqual(6 * 1_000 * "abc".length);
  });

  // protects=the typing guards never set the caret's stored marks inside a pending change's words: stored marks there make ProseMirror redraw the caret's marks when an input method starts; fails_when=ownProposalMarksPlugin keeps Proposal marks off typing by setting storedMarks
  it("never sets stored marks for a caret in the words a change removes", () => {
    const h = createKindHarness("inline-change");
    const editor = editorAt(h);
    setCursorAt(editor, "OLD_WORD", 3);
    expect(editor.state.storedMarks).toBeNull();
    h.destroy();
  });

  // protects=every blocked structural edit from the #4477 review (Enter in pending paragraph, Enter then type, paste two paragraphs inside, select across two AI paragraphs and type, inline Enter, list item Enter, table cell Enter, Backspace join into User's line with accepted AI text preserved, cross-line selection from User's line into AI's) leaves 0 AI characters, loses 0 User characters, and leaves 0 pending Proposals; fails_when=y-tiptap client rewrite leaves AI words behind or deletes User text
  it("handles every blocked structural edit (Enter, paste, join, cross-line, list, table) with 0 AI left and 0 User lost", () => {
    // 1. Enter in the middle of a pending paragraph
    {
      const h = createHarness(
        (b) => b.insert(0, [makeParagraph("u0", "USER_LINE")]),
        (b) =>
          b.insert(1, [makeParagraph("ai1", "abc_def_ghi", { generated: true, proposalId: "p1" })]),
      );
      const ed = editorAt(h);
      setCursorAt(ed, "abc_def_ghi", 3);
      pressEnter(ed);
      h.rollback();
      expect(readAllText(ed)).toBe("USER_LINE");
      expect(pendingProposals(h.coreBlocks)).toEqual([]);
      h.destroy();
    }

    // 2. Enter then type in a pending paragraph
    {
      const h = createHarness(
        (b) => b.insert(0, [makeParagraph("u0", "USER_LINE")]),
        (b) =>
          b.insert(1, [makeParagraph("ai1", "abc_def_ghi", { generated: true, proposalId: "p1" })]),
      );
      const ed = editorAt(h);
      setCursorAt(ed, "abc_def_ghi", 3);
      pressEnter(ed);
      typeText(ed, "MY_WORD");
      h.rollback();
      expect(readAllText(ed)).toBe("USER_LINE\nMY_WORD");
      expect(pendingProposals(h.coreBlocks)).toEqual([]);
      h.destroy();
    }

    // 3. Paste two paragraphs inside a pending paragraph
    {
      const h = createHarness(
        (b) => b.insert(0, [makeParagraph("u0", "USER_LINE")]),
        (b) =>
          b.insert(1, [makeParagraph("ai1", "abc_def_ghi", { generated: true, proposalId: "p1" })]),
      );
      const ed = editorAt(h);
      setCursorAt(ed, "abc_def_ghi", 3);
      pasteParagraphs(ed, ["PASTE_ONE", "PASTE_TWO"]);
      h.rollback();
      expect(readAllText(ed)).toBe("USER_LINE\nPASTE_ONE\nPASTE_TWO");
      expect(pendingProposals(h.coreBlocks)).toEqual([]);
      h.destroy();
    }

    // 4. Select across two AI paragraphs and type "XY"
    {
      const h = createHarness(
        (b) => b.insert(0, [makeParagraph("u0", "USER_LINE")]),
        (b) =>
          b.insert(1, [
            makeParagraph("ai1", "abc_def", { generated: true, proposalId: "p1" }),
            makeParagraph("ai2", "jkl_mno", { generated: true, proposalId: "p2" }),
          ]),
      );
      const ed = editorAt(h);
      selectBetween(ed, "abc_def", 2, "jkl_mno", 4);
      typeText(ed, "XY");
      h.rollback();
      expect(readAllText(ed)).toBe("USER_LINE\nXY");
      expect(pendingProposals(h.coreBlocks)).toEqual([]);
      h.destroy();
    }

    // 5. Inline change, Enter inside the inserted words
    {
      const h = createKindHarness("inline-change");
      const ed = editorAt(h);
      setCursorAt(ed, "pqr stu", 3);
      pressEnter(ed);
      h.rollback();
      expect(readAllText(ed)).toBe("KEEP:OLD_WORD\n:END");
      expect(pendingProposals(h.coreBlocks)).toEqual([]);
      h.destroy();
    }

    // 6. List item Enter, and Enter then type
    {
      const h = createKindHarness("list");
      const ed = editorAt(h);
      setCursorAt(ed, "alpha one", 5);
      pressEnter(ed);
      h.rollback();
      expect(readAllText(ed)).toBe("USER_HEAD");
      expect(pendingProposals(h.coreBlocks)).toEqual([]);
      h.destroy();

      const h2 = createKindHarness("list");
      const ed2 = editorAt(h2);
      setCursorAt(ed2, "alpha one", 5);
      pressEnter(ed2);
      typeText(ed2, "MY_BULLET");
      h2.rollback();
      expect(readAllText(ed2)).toBe("USER_HEAD\nMY_BULLET");
      expect(pendingProposals(h2.coreBlocks)).toEqual([]);
      h2.destroy();
    }

    // 7. Table cell Enter, and Enter then type
    {
      const h = createKindHarness("table");
      const ed = editorAt(h);
      setCursorAt(ed, "charlie", 3);
      pressEnter(ed);
      h.rollback();
      expect(readAllText(ed)).toBe("USER_HEAD");
      expect(pendingProposals(h.coreBlocks)).toEqual([]);
      h.destroy();

      const h2 = createKindHarness("table");
      const ed2 = editorAt(h2);
      setCursorAt(ed2, "charlie", 3);
      pressEnter(ed2);
      typeText(ed2, "CELL_42");
      h2.rollback();
      expect(readFlatChars(ed2)).toBe("USER_HEADCELL_42");
      expect(pendingProposals(h2.coreBlocks)).toEqual([]);
      h2.destroy();
    }

    // 8. Backspace joining pending AI paragraph into User's line (also containing previously-accepted AI text)
    {
      const h = createHarness(
        (b) => {
          const p = new Y.XmlElement("paragraph");
          p.setAttribute(BLOCK_ID_ATTRIBUTE, "u0");
          const xmlText = new Y.XmlText();
          xmlText.insert(0, "USER_LINE ", {});
          xmlText.insert(10, "ACCEPTED_AI", { [GENERATED_MARK]: {} });
          p.insert(0, [xmlText]);
          b.insert(0, [p]);
        },
        (b) =>
          b.insert(1, [
            makeParagraph("ai1", "pending_ai_words", { generated: true, proposalId: "p1" }),
          ]),
      );
      const ed = editorAt(h);
      setCursorAt(ed, "pending_ai_words", 0);
      pressBackspace(ed);
      h.rollback();
      expect(readAllText(ed)).toBe("USER_LINE ACCEPTED_AI");
      expect(pendingProposals(h.coreBlocks)).toEqual([]);
      h.destroy();
    }

    // 9. Selection from User's line into AI's line: delete, and replace
    {
      const hDel = createHarness(
        (b) => b.insert(0, [makeParagraph("u0", "USER_HELLO")]),
        (b) =>
          b.insert(1, [
            makeParagraph("ai1", "pending_world", { generated: true, proposalId: "p1" }),
          ]),
      );
      const edDel = editorAt(hDel);
      selectBetween(edDel, "USER_HELLO", 5, "pending_world", 8);
      pressBackspace(edDel);
      hDel.rollback();
      expect(readAllText(edDel)).toBe("USER_");
      expect(pendingProposals(hDel.coreBlocks)).toEqual([]);
      hDel.destroy();

      const hRep = createHarness(
        (b) => b.insert(0, [makeParagraph("u0", "USER_HELLO")]),
        (b) =>
          b.insert(1, [
            makeParagraph("ai1", "pending_world", { generated: true, proposalId: "p1" }),
          ]),
      );
      const edRep = editorAt(hRep);
      selectBetween(edRep, "USER_HELLO", 5, "pending_world", 8);
      typeText(edRep, "Z");
      hRep.rollback();
      expect(readAllText(edRep)).toBe("USER_Z");
      expect(pendingProposals(hRep.coreBlocks)).toEqual([]);
      hRep.destroy();
    }
  });

  // protects=all previously passing cases stay right in a real bound editor (typing before, inside, at both edges, after; inline paste; second window; replacing an AI word; deleting part of the AI words); fails_when=mark-based rollback regresses any existing case
  it("keeps all existing passing cases right in a real bound editor", () => {
    // Typing before, inside, at both edges, after
    {
      const h = createKindHarness("paragraphs-middle");
      const ed = editorAt(h);
      setCursorAt(ed, "USER_TOP", 0);
      typeText(ed, "BEFORE_");
      setCursorAt(ed, "alpha bravo", 0);
      typeText(ed, "EDGE_L");
      setCursorAt(ed, "alpha bravo", 11);
      typeText(ed, "MID");
      setCursorAt(ed, "alpha bravo", "EDGE_LalphaMID bravo".length);
      typeText(ed, "EDGE_R");
      setCursorAt(ed, "USER_BOTTOM", "USER_BOTTOM".length);
      typeText(ed, "_AFTER");
      const expected = readFlatChars(ed).replace(/[a-z ]/g, "");
      h.rollback();
      expect(readFlatChars(ed).replace(/[a-z ]/g, "")).toBe(expected);
      expect(readFlatChars(ed)).not.toMatch(/[a-z ]/);
      expect(pendingProposals(h.coreBlocks)).toEqual([]);
      h.destroy();
    }

    // Inline paste + second window + replace AI word + delete part of AI words
    {
      const h = createKindHarness("paragraphs-end", 2);
      const ed1 = editorAt(h, 0);
      const ed2 = editorAt(h, 1);
      setCursorAt(ed1, "alpha bravo charlie", 6);
      pasteParagraphs(ed1, ["INL_PASTE"]);
      h.syncAll();
      selectBetween(ed2, "delta echo foxtrot", 6, "delta echo foxtrot", 10);
      typeText(ed2, "REPL");
      selectBetween(ed2, "delta REPL foxtrot", 0, "delta REPL foxtrot", 3);
      pressBackspace(ed2);
      h.syncAll();
      const expected = readFlatChars(ed1).replace(/[a-z ]/g, "");
      h.rollback();
      expect(readFlatChars(ed1).replace(/[a-z ]/g, "")).toBe(expected);
      expect(readFlatChars(ed2).replace(/[a-z ]/g, "")).toBe(expected);
      expect(readFlatChars(ed1)).not.toMatch(/[a-z ]/);
      expect(pendingProposals(h.coreBlocks)).toEqual([]);
      h.destroy();
    }
  });

  // protects=seeded sweep across type, delete, replace, Enter, join, and paste (1-4 edits, 1 and 2 windows, all 5 writing kinds) satisfies exact invariant: after === before minus every AI character (lost === 0, left === 0, pending === 0); fails_when=any edit sequence loses a User character or leaves an AI character or pending Proposal
  it("seeded sweep across all 5 writing kinds, 1 and 2 windows, and all 6 edit kinds has 0 lost and 0 left", () => {
    let seed = 0x4392_2026;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T;
    const randInt = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));

    const textPositions = (editor: Editor): number[] => {
      const positions: number[] = [];
      editor.state.doc.descendants((node, pos) => {
        if (!node.isTextblock) return true;
        const start = pos + 1;
        for (let offset = 0; offset <= node.content.size; offset++) {
          positions.push(start + offset);
        }
        return false;
      });
      return positions;
    };

    const blockStarts = (editor: Editor): number[] => {
      const starts: number[] = [];
      editor.state.doc.descendants((node, pos) => {
        if (!node.isTextblock) return true;
        starts.push(pos + 1);
        return false;
      });
      return starts;
    };

    const kinds: WritingKind[] = [
      "paragraphs-end",
      "paragraphs-middle",
      "inline-change",
      "list",
      "table",
    ];
    const ops = ["type", "delete", "replace", "enter", "join", "paste"] as const;
    const RUNS_PER_BUCKET = 100; // 100 * 5 kinds * 2 window counts = 1,000 seeded runs

    let totalRuns = 0;
    let lostRuns = 0;
    let leftRuns = 0;
    let pendingRuns = 0;
    const failures: string[] = [];

    for (const kind of kinds) {
      for (const windowCount of [1, 2] as const) {
        for (let run = 0; run < RUNS_PER_BUCKET; run++) {
          totalRuns += 1;
          const h = createKindHarness(kind, windowCount);
          const editCount = randInt(1, 4);
          const trace: string[] = [];

          for (let step = 0; step < editCount; step++) {
            const winIdx = windowCount === 2 ? randInt(0, 1) : 0;
            const ed = editorAt(h, winIdx);
            const op = pick(ops);
            const positions = textPositions(ed);
            if (positions.length === 0) break;

            if (op === "type") {
              const at = pick(positions);
              const token = `T${step}`;
              ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, at)));
              typeText(ed, token);
              trace.push(`w${winIdx}:type(${at},${token})`);
            } else if (op === "delete" || op === "replace") {
              const a = pick(positions);
              const b = pick(positions);
              const from = Math.min(a, b);
              const to = Math.max(a, b);
              if (from < to) {
                ed.view.dispatch(
                  ed.state.tr.setSelection(TextSelection.create(ed.state.doc, from, to)),
                );
                if (op === "delete") {
                  pressBackspace(ed);
                  trace.push(`w${winIdx}:delete(${from}..${to})`);
                } else {
                  const token = `R${step}`;
                  typeText(ed, token);
                  trace.push(`w${winIdx}:replace(${from}..${to},${token})`);
                }
              }
            } else if (op === "enter") {
              const at = pick(positions);
              ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, at)));
              pressEnter(ed);
              trace.push(`w${winIdx}:enter(${at})`);
            } else if (op === "join") {
              const starts = blockStarts(ed);
              if (starts.length > 1) {
                const at = pick(starts.slice(1));
                ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, at)));
                pressBackspace(ed);
                trace.push(`w${winIdx}:join(${at})`);
              }
            } else if (op === "paste") {
              const at = pick(positions);
              ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, at)));
              const multi = kind !== "table" && rand() < 0.6;
              const lines = multi ? [`PA${step}`, `PB${step}`] : [`P${step}`];
              pasteParagraphs(ed, lines);
              trace.push(`w${winIdx}:paste(${at},${lines.join("/")})`);
            }
            if (windowCount === 2) h.syncAll();
          }

          h.syncAll();
          const ed0 = editorAt(h, 0);
          const beforeChars = readFlatChars(ed0);
          // Every staged AI character is in [a-z ]; User initial words and typed/pasted tokens are [A-Z0-9_:].
          const expectedUser = beforeChars.replace(/[a-z ]/g, "");

          h.rollback();

          const afterChars = readFlatChars(ed0);
          const aiLeft = (afterChars.match(/[a-z ]/g) ?? []).length;
          const actualUser = afterChars.replace(/[a-z ]/g, "");
          const pending = pendingProposals(h.coreBlocks).length;

          if (aiLeft > 0) leftRuns += 1;
          if (actualUser !== expectedUser) lostRuns += 1;
          if (pending > 0) pendingRuns += 1;
          if ((aiLeft > 0 || actualUser !== expectedUser || pending > 0) && failures.length < 10) {
            failures.push(
              `${kind} w=${windowCount} run=${run} [${trace.join(" -> ")}]: before=${JSON.stringify(beforeChars)} after=${JSON.stringify(afterChars)} expectedUser=${JSON.stringify(expectedUser)} aiLeft=${aiLeft} pending=${pending}`,
            );
          }
          h.destroy();
        }
      }
    }

    expect(totalRuns).toBe(1000);
    expect(failures, failures.join("\n")).toEqual([]);
    expect(lostRuns).toBe(0);
    expect(leftRuns).toBe(0);
    expect(pendingRuns).toBe(0);
  });
});

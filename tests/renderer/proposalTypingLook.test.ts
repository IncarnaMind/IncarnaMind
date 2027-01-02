/**
 * Waiting-change formatting leak tests (Fault 15): words the User types or composes over
 * Select All or a selection starting/ending inside a waiting Proposal never inherit the
 * underline, strikethrough, or colour used to draw the waiting change, while an underline
 * the User's own text really carries stays.
 */
import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { TextSelection } from "@tiptap/pm/state";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import { expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import {
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  TEXT_COLOR_MARK,
} from "../../src/core/api";
import { replaceMatches } from "../../src/renderer/src/editor/findInMindReplace";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { setNumbering } from "../../src/renderer/src/editor/numbering";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { TURN_INTO } from "../../src/renderer/src/editor/selectionCommands";
import { tidyNote } from "../../src/renderer/src/editor/tidyNote";
import { turnBlocks } from "../../src/renderer/src/editor/turnBlocks";
import { BRIDGE_KEY, FILES_BRIDGE_KEY } from "../../src/shared/bridge";

function domDocument() {
  const page = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(page, "styleSheets", { value: [] });
  Object.defineProperty(page, "getSelection", { value: () => null });
  Object.defineProperty(page, "implementation", { value: { createHTMLDocument: domDocument } });
  return page;
}
const page = domDocument();
const bridge = new Proxy({}, { get: () => () => () => undefined });
Object.assign(page.defaultView, { [BRIDGE_KEY]: bridge, [FILES_BRIDGE_KEY]: bridge });
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
});

const REF = { id: "p-change", request: "p-req", target: "t1" };

function mountEditor(content: JSONContent[]): Editor {
  const doc = new Y.Doc();
  const schema = new Editor({ element: null, extensions: noteExtensions() });
  onTestFinished(() => schema.destroy());
  prosemirrorToYXmlFragment(
    schema.schema.nodeFromJSON({ type: "doc", content }),
    doc.getXmlFragment(MIND_CONTENT_FIELD),
  );
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ProposalReview,
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  onTestFinished(() => {
    editor.destroy();
    doc.destroy();
  });
  return editor;
}

function marksOnText(editor: Editor, needle: string): string[] {
  const found: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isText && node.text?.includes(needle)) {
      found.push(...node.marks.map((m) => m.type.name));
    }
  });
  return [...new Set(found)].sort();
}

/**
 * Simulates Chromium IME composition committing text that inherited computed CSS styling
 * (`underline`, `strike`, or `textColor`) from `<ins class="proposal-insert">` / `<del class="proposal-delete">`.
 */
function simulateStyledComposition(
  editor: Editor,
  from: number,
  to: number,
  committed: string,
  spuriousMarkNames: readonly string[],
): void {
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
  // 1. compositionstart fires while view.composing is false
  for (const plugin of editor.state.plugins) {
    plugin.props.handleDOMEvents?.compositionstart?.call(
      plugin,
      editor.view,
      {} as CompositionEvent,
    );
  }
  const marks = spuriousMarkNames
    .map((name) => {
      const type = editor.schema.marks[name];
      if (!type) return null;
      return name === TEXT_COLOR_MARK ? type.create({ color: "5f6b7a" }) : type.create();
    })
    .filter((m): m is NonNullable<typeof m> => m !== null);

  // 2. compositionupdate replaces selection with preedit text carrying Chromium's copied style
  Object.defineProperty(editor.view, "composing", { value: true, configurable: true });
  const preedit = editor.state.tr
    .replaceWith(from, to, editor.schema.text("chao", marks))
    .setMeta("composition", 1);
  editor.view.dispatch(preedit);

  // 3. compositionend sets composing=false, then DOMObserver flushes committed text
  Object.defineProperty(editor.view, "composing", { value: false, configurable: true });
  for (const plugin of editor.state.plugins) {
    plugin.props.handleDOMEvents?.compositionend?.call(plugin, editor.view, {} as CompositionEvent);
  }
  const endPos = from + "chao".length;
  const commit = editor.state.tr
    .replaceWith(from, endPos, editor.schema.text(committed, marks))
    .setMeta("composition", 1);
  editor.view.dispatch(commit);
}

test("Select all over a waiting rewrite + Chinese composition strips spurious underline and strike", () => {
  const editor = mountEditor([
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        { type: "text", text: "Old words.", marks: [{ type: PROPOSAL_DELETE_MARK, attrs: REF }] },
        {
          type: "text",
          text: "New words.",
          marks: [{ type: PROPOSAL_INSERT_MARK, attrs: REF }, { type: GENERATED_MARK }],
        },
      ],
    },
    { type: "paragraph", attrs: { id: "p2" }, content: [{ type: "text", text: "After." }] },
  ]);

  simulateStyledComposition(editor, 1, editor.state.doc.content.size - 1, "潮汐", [
    "underline",
    "strike",
    TEXT_COLOR_MARK,
  ]);
  expect(editor.state.doc.textContent).toBe("潮汐");
  expect(marksOnText(editor, "潮汐")).toEqual([]);
});

test("selection starting inside struck half or ending inside inserted half strips proposal looks", () => {
  const editor = mountEditor([
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        { type: "text", text: "Plain " },
        { type: "text", text: "Old words.", marks: [{ type: PROPOSAL_DELETE_MARK, attrs: REF }] },
        {
          type: "text",
          text: "New words.",
          marks: [{ type: PROPOSAL_INSERT_MARK, attrs: REF }, { type: GENERATED_MARK }],
        },
        { type: "text", text: " tail." },
      ],
    },
  ]);

  // Selection starts inside plain text and ends inside proposalInsert ("Plain Old words.New")
  simulateStyledComposition(editor, 1, 20, "海风", ["underline"]);
  expect(marksOnText(editor, "海风")).toEqual([]);

  // Selection starts inside proposalInsert and ends in tail
  const editor2 = mountEditor([
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        { type: "text", text: "Old.", marks: [{ type: PROPOSAL_DELETE_MARK, attrs: REF }] },
        {
          type: "text",
          text: "New.",
          marks: [{ type: PROPOSAL_INSERT_MARK, attrs: REF }, { type: GENERATED_MARK }],
        },
        { type: "text", text: " tail." },
      ],
    },
  ]);
  simulateStyledComposition(editor2, 2, 10, "海浪", ["strike", "underline"]);
  expect(marksOnText(editor2, "海浪")).toEqual([]);
});

test("an underline the User's own text really has stays", () => {
  const editor = mountEditor([
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        {
          type: "text",
          text: "Old words.",
          marks: [{ type: "underline" }, { type: PROPOSAL_DELETE_MARK, attrs: REF }],
        },
        {
          type: "text",
          text: "New words.",
          marks: [
            { type: "underline" },
            { type: PROPOSAL_INSERT_MARK, attrs: REF },
            { type: GENERATED_MARK },
          ],
        },
      ],
    },
  ]);

  // Spurious strike from <del> is stripped, while the User's own real underline stays.
  simulateStyledComposition(editor, 1, editor.state.doc.content.size - 1, "潮汐", [
    "underline",
    "strike",
  ]);
  expect(marksOnText(editor, "潮汐")).toEqual(["underline"]);
});

function posOf(editor: Editor, needle: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text?.includes(needle)) {
      found = pos + node.text.indexOf(needle);
    }
  });
  return found;
}

function styledNoteWithProposal(): JSONContent[] {
  return [
    {
      type: "paragraph",
      attrs: { id: "p-wait" },
      content: [
        { type: "text", text: "The rent is due " },
        {
          type: "text",
          text: "on Monday",
          marks: [{ type: PROPOSAL_INSERT_MARK, attrs: REF }, { type: GENERATED_MARK }],
        },
        { type: "text", text: " each month." },
      ],
    },
    {
      type: "paragraph",
      attrs: { id: "p-styled" },
      content: [
        { type: "text", text: "See " },
        { type: "text", text: "the lease agreement", marks: [{ type: "underline" }] },
        { type: "text", text: " and " },
        { type: "text", text: "old tenant terms", marks: [{ type: "strike" }] },
        { type: "text", text: " from tenant records." },
      ],
    },
    {
      type: "paragraph",
      attrs: { id: "p-color" },
      content: [
        { type: "text", text: "The tenant " },
        {
          type: "text",
          text: "must pay",
          marks: [{ type: TEXT_COLOR_MARK, attrs: { color: "#b84a39" } }],
        },
        { type: "text", text: " tenant fees." },
      ],
    },
  ];
}

function placeCaretInProposal(editor: Editor): void {
  const pos = posOf(editor, "Monday") + 2;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
}

test("commands keep real underline, strike, and colour elsewhere while caret sits in a waiting change", () => {
  // 1. Replace all
  const eReplace = mountEditor(styledNoteWithProposal());
  placeCaretInProposal(eReplace);
  const matches: { from: number; to: number; parts: { from: number; to: number }[] }[] = [];
  eReplace.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const text = node.textContent;
    let idx = text.indexOf("tenant");
    while (idx >= 0) {
      const span = { from: pos + 1 + idx, to: pos + 1 + idx + "tenant".length };
      matches.push({ ...span, parts: [span] });
      idx = text.indexOf("tenant", idx + 1);
    }
    return false;
  });
  replaceMatches(eReplace, matches, "renter");
  expect(marksOnText(eReplace, "the lease agreement")).toEqual(["underline"]);
  expect(marksOnText(eReplace, "old renter terms")).toEqual(["strike"]);
  expect(marksOnText(eReplace, "must pay")).toEqual([TEXT_COLOR_MARK]);

  // 2. Tidy (Chinese typography rewrite so tidyNote actually modifies the Note)
  const eTidy = mountEditor([
    ...styledNoteWithProposal(),
    {
      type: "paragraph",
      attrs: { id: "p-messy" },
      content: [{ type: "text", text: "中文English,测试", marks: [{ type: "underline" }] }],
    },
  ]);
  placeCaretInProposal(eTidy);
  tidyNote(eTidy);
  expect(eTidy.state.doc.textContent).toContain("中文 English，测试");
  expect(marksOnText(eTidy, "中文 English，测试")).toEqual(["underline"]);
  expect(marksOnText(eTidy, "the lease agreement")).toEqual(["underline"]);
  expect(marksOnText(eTidy, "old tenant terms")).toEqual(["strike"]);
  expect(marksOnText(eTidy, "must pay")).toEqual([TEXT_COLOR_MARK]);

  // 3. Moving a paragraph (top-level reorder transaction while caret is in waiting change)
  const eMove = mountEditor(styledNoteWithProposal());
  placeCaretInProposal(eMove);
  const second = eMove.state.doc.child(1);
  const secondFrom = eMove.state.doc.child(0).nodeSize;
  const secondTo = secondFrom + second.nodeSize;
  const moveTr = eMove.state.tr.delete(secondFrom, secondTo);
  moveTr.insert(moveTr.doc.content.size, second);
  eMove.view.dispatch(moveTr);
  expect(marksOnText(eMove, "the lease agreement")).toEqual(["underline"]);
  expect(marksOnText(eMove, "old tenant terms")).toEqual(["strike"]);
  expect(marksOnText(eMove, "must pay")).toEqual([TEXT_COLOR_MARK]);

  // 4. Turning a paragraph into a list, and Select All -> turn into table
  const eList = mountEditor(styledNoteWithProposal());
  eList.view.dispatch(
    eList.state.tr.setSelection(
      TextSelection.create(eList.state.doc, 1, eList.state.doc.content.size - 1),
    ),
  );
  turnBlocks(eList, (chain) => chain.toggleBulletList());
  expect(marksOnText(eList, "the lease agreement")).toEqual(["underline"]);
  expect(marksOnText(eList, "old tenant terms")).toEqual(["strike"]);
  expect(marksOnText(eList, "must pay")).toEqual([TEXT_COLOR_MARK]);

  const eTable = mountEditor(styledNoteWithProposal());
  const firstEnd = eTable.state.doc.child(0).nodeSize;
  eTable.view.dispatch(
    eTable.state.tr.setSelection(
      TextSelection.create(eTable.state.doc, firstEnd + 1, eTable.state.doc.content.size - 1),
    ),
  );
  TURN_INTO.find((item) => item.id === "table")?.run(eTable);
  let hasTable = false;
  eTable.state.doc.descendants((node) => {
    if (node.type.name === "table") hasTable = true;
  });
  expect(hasTable).toBe(true);
  expect(marksOnText(eTable, "the lease agreement")).toEqual(["underline"]);
  expect(marksOnText(eTable, "old tenant terms")).toEqual(["strike"]);
  expect(marksOnText(eTable, "must pay")).toEqual([TEXT_COLOR_MARK]);

  // 5. Renumbering an ordered list
  const eNum = mountEditor([
    {
      type: "orderedList",
      attrs: { start: 1 },
      content: [
        { type: "listItem", content: [styledNoteWithProposal()[0] as JSONContent] },
        { type: "listItem", content: [styledNoteWithProposal()[1] as JSONContent] },
        { type: "listItem", content: [styledNoteWithProposal()[2] as JSONContent] },
      ],
    },
  ]);
  placeCaretInProposal(eNum);
  setNumbering(eNum, "outline");
  expect(marksOnText(eNum, "the lease agreement")).toEqual(["underline"]);
  expect(marksOnText(eNum, "old tenant terms")).toEqual(["strike"]);
  expect(marksOnText(eNum, "must pay")).toEqual([TEXT_COLOR_MARK]);

  // 6. Undo and Redo after Replace all keep real formatting
  eReplace.commands.undo();
  expect(marksOnText(eReplace, "the lease agreement")).toEqual(["underline"]);
  expect(marksOnText(eReplace, "old tenant terms")).toEqual(["strike"]);
  expect(marksOnText(eReplace, "must pay")).toEqual([TEXT_COLOR_MARK]);
  eReplace.commands.redo();
  expect(marksOnText(eReplace, "the lease agreement")).toEqual(["underline"]);
  expect(marksOnText(eReplace, "old renter terms")).toEqual(["strike"]);
  expect(marksOnText(eReplace, "must pay")).toEqual([TEXT_COLOR_MARK]);
});

test("typing that carries both spurious underline and proposalInsert strips underline after RemoveMarkStep cleanup", () => {
  const editor = mountEditor(styledNoteWithProposal());
  placeCaretInProposal(editor);
  const pos = editor.state.selection.from;
  const underlineMark = editor.state.schema.marks.underline?.create();
  const insMark = editor.state.schema.marks[PROPOSAL_INSERT_MARK]?.create({
    id: "p1",
    request: "r1",
    target: "t1",
  });
  if (!underlineMark || !insMark) throw new Error("Missing marks");
  const tr = editor.state.tr.replaceWith(
    pos,
    pos,
    editor.state.schema.text("typed", [underlineMark, insMark]),
  );
  tr.removeMark(pos, pos + 5, insMark.type);
  editor.view.dispatch(tr);
  expect(marksOnText(editor, "typed")).toEqual([]);
});

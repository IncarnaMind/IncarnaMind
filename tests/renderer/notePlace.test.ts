import { Editor, type JSONContent } from "@tiptap/core";
import { NodeSelection, type Selection, TextSelection } from "@tiptap/pm/state";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import {
  ANSWER_BLOCK,
  CHART_NODE,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  QUESTION_BLOCK,
  WORD_BLOCK_NODE,
} from "../../src/core";
import {
  FindInMind,
  findMatches,
  findStateOf,
  setFindQuery,
  stepFind,
} from "../../src/renderer/src/editor/findInMind";
import { openFootnoteOf } from "../../src/renderer/src/editor/footnoteSchema";
import {
  cursorAtBlock,
  cursorBelowQuestion,
  notePlace,
} from "../../src/renderer/src/editor/notePlace";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { NoteTabs, noteTabsOf, openNoteTab } from "../../src/renderer/src/editor/noteTabs";
import { stubEditorDom } from "../helpers/editorDom";

const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  content: text ? [{ type: "text", text }] : [],
});
const question = (id: string, text: string): JSONContent => ({
  type: QUESTION_BLOCK,
  attrs: { id },
  content: [{ type: "text", text }],
});
const answer = (questionId: string, text: string): JSONContent => ({
  type: ANSWER_BLOCK,
  attrs: { id: `answer-of-${questionId}`, questionId },
  content: [paragraph(text)],
});

/** A headless editor holding these top-level Blocks. */
function editorWith(blocks: JSONContent[]): Editor {
  const editor = new Editor({
    element: null,
    extensions: noteExtensions(),
    content: { type: "doc", content: blocks },
  });
  onTestFinished(() => editor.destroy());
  return editor;
}

/** Each top-level Block's type and text. */
const blocks = (editor: Editor) => {
  const found: string[] = [];
  editor.state.doc.forEach((node) => {
    found.push(`${node.type.name}: ${node.textBetween(0, node.content.size, " | ", "⏎")}`);
  });
  return found;
};

/** Where the top-level Block at this index starts. */
function posOf(editor: Editor, index: number): number {
  let at = -1;
  editor.state.doc.forEach((_node, pos, i) => {
    if (i === index) at = pos;
  });
  return at;
}

/** The cursor at `offset` characters into the top-level Block at `index`. */
function cursorIn(editor: Editor, index: number, offset = 0) {
  return TextSelection.create(editor.state.doc, posOf(editor, index) + 1 + offset);
}

/** Adds a Note "Added" with the cursor at `selection` (null: not in the Mind), and returns the Blocks. */
function add(editor: Editor, selection: Selection | null) {
  const place = notePlace(editor.state.doc, selection);
  editor.commands.command(({ tr, state }) => {
    tr.replaceWith(place.from, place.to, state.schema.nodeFromJSON(paragraph("Added")));
    return true;
  });
  return blocks(editor);
}

describe("where Add to note puts an Answer", () => {
  test("with the cursor not in the Mind: on its empty last line, or after its last Block", () => {
    const ending = editorWith([paragraph("Notes"), paragraph("")]);
    expect(add(ending, null)).toEqual(["paragraph: Notes", "paragraph: Added"]);
    const full = editorWith([paragraph("Notes"), paragraph("More notes")]);
    expect(add(full, null)).toEqual([
      "paragraph: Notes",
      "paragraph: More notes",
      "paragraph: Added",
    ]);
  });

  test("on the empty line the cursor is on, which it replaces", () => {
    const editor = editorWith([paragraph("First"), paragraph(""), paragraph("Last")]);
    expect(add(editor, cursorIn(editor, 1))).toEqual([
      "paragraph: First",
      "paragraph: Added",
      "paragraph: Last",
    ]);
  });

  test("after the Block the cursor is in, never splitting its text", () => {
    const editor = editorWith([paragraph("First thought"), paragraph("Last")]);
    expect(add(editor, cursorIn(editor, 0, 5))).toEqual([
      "paragraph: First thought",
      "paragraph: Added",
      "paragraph: Last",
    ]);
  });

  test("after an Answer the cursor is in, and after a Question's Answer when the cursor is in the Question", () => {
    const blocksBefore = [
      question("q1", "Earlier?"),
      answer("q1", "Earlier answer."),
      paragraph("Last"),
    ];
    const inAnswer = editorWith(blocksBefore);
    // Inside the Answer's paragraph: two levels down.
    const insideAnswer = TextSelection.create(inAnswer.state.doc, posOf(inAnswer, 1) + 2);
    expect(add(inAnswer, insideAnswer)).toEqual([
      "question: Earlier?",
      "answer: Earlier answer.",
      "paragraph: Added",
      "paragraph: Last",
    ]);
    const inQuestion = editorWith(blocksBefore);
    expect(add(inQuestion, cursorIn(inQuestion, 0, 3))).toEqual([
      "question: Earlier?",
      "answer: Earlier answer.",
      "paragraph: Added",
      "paragraph: Last",
    ]);
  });

  test("after a whole Block selected", () => {
    const editor = editorWith([paragraph("First"), { type: "horizontalRule" }, paragraph("Last")]);
    const rule = NodeSelection.create(editor.state.doc, posOf(editor, 1));
    expect(add(editor, rule)).toEqual([
      "paragraph: First",
      "horizontalRule: ",
      "paragraph: Added",
      "paragraph: Last",
    ]);
  });
});

describe("Enter in a Question from an earlier version", () => {
  /** The cursor at the end of the top-level Block at `index`. */
  const cursorIn = (editor: Editor, index: number) => {
    const end = posOf(editor, index) + editor.state.doc.child(index).nodeSize - 1;
    editor.commands.setTextSelection(end);
  };

  test("puts the cursor on a new empty line under its Answer, or the one already there", () => {
    const middle = editorWith([
      question("q1", "Why?"),
      answer("q1", "Because."),
      paragraph("Next"),
    ]);
    cursorIn(middle, 0);
    expect(cursorBelowQuestion(middle)).toBe(true);
    expect(blocks(middle)).toEqual([
      "question: Why?",
      "answer: Because.",
      "paragraph: ",
      "paragraph: Next",
    ]);
    expect(middle.state.selection.$from.index(0)).toBe(2);

    const end = editorWith([question("q1", "Why?"), answer("q1", "Because."), paragraph("")]);
    cursorIn(end, 0);
    expect(cursorBelowQuestion(end)).toBe(true);
    expect(blocks(end)).toHaveLength(3);
    expect(end.state.selection.$from.index(0)).toBe(2);
  });

  test("goes right under a Question with no Answer, and leaves any other Block alone", () => {
    const alone = editorWith([question("q1", "Why?"), paragraph("Next")]);
    cursorIn(alone, 0);
    expect(cursorBelowQuestion(alone)).toBe(true);
    expect(blocks(alone)).toEqual(["question: Why?", "paragraph: ", "paragraph: Next"]);
    expect(alone.state.selection.$from.index(0)).toBe(1);

    cursorIn(alone, 2);
    expect(cursorBelowQuestion(alone)).toBe(false);
    expect(blocks(alone)).toHaveLength(3);
  });
});

describe("opening a Note search hit at its Block (#5248)", () => {
  test("opens the right tab, marks matched words, opens footnotes, and selects atom or chip Blocks", () => {
    stubEditorDom();
    const host = document.body.appendChild(document.createElement("div"));
    const editor = new Editor({
      element: host,
      extensions: [...noteExtensions(), NoteTabs, FindInMind],
      content: {
        type: "doc",
        content: [
          {
            type: NOTE_TAB_NODE,
            attrs: { id: "tab-1", [NOTE_TAB_TITLE_ATTRIBUTE]: "Overview" },
          },
          {
            type: "paragraph",
            attrs: { id: "p-1" },
            content: [{ type: "text", text: "First tab words." }],
          },
          {
            type: NOTE_TAB_NODE,
            attrs: { id: "tab-2", [NOTE_TAB_TITLE_ATTRIBUTE]: "Appendix" },
          },
          {
            type: "paragraph",
            attrs: { id: "p-2" },
            content: [
              { type: "text", text: "The pilot boarded near Rotterdam at dawn." },
              {
                type: FOOTNOTE_NODE,
                attrs: { id: "fn-1" },
                content: [{ type: "text", text: "Measured at Schiphol" }],
              },
            ],
          },
          {
            type: CHART_NODE,
            attrs: { id: "chart-1", title: "Quarterly Revenue" },
          },
          {
            type: "blockMath",
            attrs: { id: "math-1", latex: "\\frac{a}{b}" },
          },
          {
            type: WORD_BLOCK_NODE,
            attrs: { id: "word-1", kind: "textBox", text: "Exhibit A" },
          },
          {
            type: "paragraph",
            attrs: { id: "chip-1" },
            content: [
              { type: DOCUMENT_CHIP_NODE, attrs: { documentId: "d1", name: "Charter.pdf" } },
            ],
          },
          {
            type: "paragraph",
            attrs: { id: "inline-math-1" },
            content: [{ type: "inlineMath", attrs: { latex: "E = mc^2" } }],
          },
        ],
      },
    });
    onTestFinished(() => {
      editor.destroy();
      host.remove();
      vi.unstubAllGlobals();
    });

    openNoteTab(editor, 0);
    expect(noteTabsOf(editor.state).open).toBe(0);

    // Tab title hit opens that tab.
    expect(cursorAtBlock(editor, "tab-2", "Appendix")).toBe(true);
    expect(noteTabsOf(editor.state).open).toBe(1);

    // Text hit opens its tab, places a collapsed caret at the match (so ⌘K still opens Search),
    // and marks the matched words with Find's highlight decoration.
    expect(cursorAtBlock(editor, "p-1", "First")).toBe(true);
    expect(noteTabsOf(editor.state).open).toBe(0);
    expect(editor.state.selection.empty).toBe(true);
    const firstMark = findStateOf(editor).marked;
    expect(firstMark && editor.state.doc.textBetween(firstMark.from, firstMark.to)).toBe("First");
    expect(editor.state.selection.from).toBe(firstMark?.from);

    expect(cursorAtBlock(editor, "p-2", "Rotterdam")).toBe(true);
    expect(noteTabsOf(editor.state).open).toBe(1);
    expect(editor.state.selection.empty).toBe(true);
    const rotterdamMark = findStateOf(editor).marked;
    expect(
      rotterdamMark && editor.state.doc.textBetween(rotterdamMark.from, rotterdamMark.to),
    ).toBe("Rotterdam");
    expect(host.querySelector(".find-match--current")?.textContent).toBe("Rotterdam");

    // Moving the cursor away clears the temporary mark.
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, (rotterdamMark?.from ?? 1) - 1),
      ),
    );
    expect(findStateOf(editor).marked).toBeNull();

    // Footnote hit opens the footnote.
    expect(cursorAtBlock(editor, "p-2", "Schiphol")).toBe(true);
    expect(openFootnoteOf(editor.state)).toBe("fn-1");

    // Atom blocks select the block itself rather than landing in the next block.
    for (const [id, typeName] of [
      ["chart-1", CHART_NODE],
      ["math-1", "blockMath"],
      ["word-1", WORD_BLOCK_NODE],
    ] as const) {
      expect(cursorAtBlock(editor, id, "anything")).toBe(true);
      expect(editor.state.selection).toBeInstanceOf(NodeSelection);
      expect((editor.state.selection as NodeSelection).node.type.name).toBe(typeName);
    }

    // Standalone chip / inlineMath paragraph puts selection inside that paragraph.
    for (const id of ["chip-1", "inline-math-1"]) {
      expect(cursorAtBlock(editor, id, "missing")).toBe(true);
      expect(editor.state.selection.$from.node(1).attrs.id).toBe(id);
    }
  });

  test("marks a word-start match rather than letters inside an earlier word, and skips proposed insertions", () => {
    stubEditorDom();
    const host = document.body.appendChild(document.createElement("div"));
    const editor = new Editor({
      element: host,
      extensions: [...noteExtensions(), NoteTabs, FindInMind],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { id: "p-cat" },
            content: [{ type: "text", text: "concatenate cat" }],
          },
          {
            type: "paragraph",
            attrs: { id: "p-catapult" },
            content: [{ type: "text", text: "concatenate catapult" }],
          },
          {
            type: "paragraph",
            attrs: { id: "p-zh" },
            content: [{ type: "text", text: "大潮 潮" }],
          },
          {
            type: "paragraph",
            attrs: { id: "p-thai" },
            content: [{ type: "text", text: "วันนี้อากาศดี" }],
          },
          {
            type: "paragraph",
            attrs: { id: "p-proposed" },
            content: [
              {
                type: "text",
                text: "Rotterdam ",
                marks: [
                  {
                    type: PROPOSAL_INSERT_MARK,
                    attrs: { id: "prop-1", request: "req-1", target: "p-proposed" },
                  },
                ],
              },
              { type: "text", text: "Rotterdam" },
            ],
          },
          {
            type: "paragraph",
            attrs: { id: "p-proposed-split" },
            content: [
              { type: "text", text: "Rot" },
              {
                type: "text",
                text: "XXX",
                marks: [
                  {
                    type: PROPOSAL_INSERT_MARK,
                    attrs: { id: "prop-3", request: "req-3", target: "p-proposed-split" },
                  },
                ],
              },
              { type: "text", text: "terdam" },
            ],
          },
          {
            type: "paragraph",
            attrs: { id: "p-proposed-del" },
            content: [
              {
                type: "text",
                text: "Rotterdam",
                marks: [
                  {
                    type: PROPOSAL_DELETE_MARK,
                    attrs: { id: "prop-4", request: "req-4", target: "p-proposed-del" },
                  },
                ],
              },
            ],
          },
          {
            type: "paragraph",
            attrs: { id: "p-proposed-fn" },
            content: [
              { type: "text", text: "Notes" },
              {
                type: FOOTNOTE_NODE,
                attrs: {
                  id: "fn-prop",
                  [PROPOSAL_ATTRIBUTE]: {
                    kind: "insert",
                    id: "prop-2",
                    request: "req-2",
                    target: "p-proposed-fn",
                  },
                },
                content: [{ type: "text", text: "Schiphol" }],
              },
              {
                type: FOOTNOTE_NODE,
                attrs: { id: "fn-acc" },
                content: [{ type: "text", text: "Schiphol" }],
              },
            ],
          },
        ],
      },
    });
    onTestFinished(() => {
      editor.destroy();
      host.remove();
      vi.unstubAllGlobals();
    });

    const beforeMark = () => {
      const marked = findStateOf(editor).marked;
      if (!marked) return null;
      const $from = editor.state.doc.resolve(marked.from);
      return {
        before: editor.state.doc.textBetween($from.start(), marked.from),
        text: editor.state.doc.textBetween(marked.from, marked.to),
        marks: $from.marks().map((m) => m.type.name),
      };
    };

    expect(cursorAtBlock(editor, "p-cat", "cat")).toBe(true);
    expect(beforeMark()).toMatchObject({ before: "concatenate ", text: "cat" });

    expect(cursorAtBlock(editor, "p-catapult", "cat")).toBe(true);
    expect(beforeMark()).toMatchObject({ before: "concatenate ", text: "cat" });

    expect(cursorAtBlock(editor, "p-zh", "潮")).toBe(true);
    expect(beforeMark()).toMatchObject({ before: "大潮 ", text: "潮" });

    expect(cursorAtBlock(editor, "p-thai", "อากาศ")).toBe(true);
    expect(beforeMark()).toMatchObject({ before: "วันนี้", text: "อากาศ" });

    expect(cursorAtBlock(editor, "p-proposed", "Rotterdam")).toBe(true);
    expect(beforeMark()).toMatchObject({ before: "Rotterdam ", text: "Rotterdam" });
    const markedProposed = findStateOf(editor).marked;
    expect(markedProposed).toBeTruthy();
    const nodeAtMark = editor.state.doc.nodeAt(markedProposed?.from ?? 0);
    expect(nodeAtMark?.marks.some((m) => m.type.name === PROPOSAL_INSERT_MARK)).toBe(false);
    // Ordinary Find still finds both proposed and accepted occurrences.
    expect(findMatches(editor.state.doc, "Rotterdam")).toHaveLength(3);

    expect(cursorAtBlock(editor, "p-proposed-split", "Rotterdam")).toBe(true);
    const splitMark = findStateOf(editor).marked;
    expect(
      splitMark?.parts.map((part) => editor.state.doc.textBetween(part.from, part.to)),
    ).toEqual(["Rot", "terdam"]);

    expect(cursorAtBlock(editor, "p-proposed-del", "Rotterdam")).toBe(true);
    const delMark = findStateOf(editor).marked;
    expect(delMark && editor.state.doc.textBetween(delMark.from, delMark.to)).toBe("Rotterdam");

    expect(cursorAtBlock(editor, "p-proposed-fn", "Schiphol")).toBe(true);
    expect(openFootnoteOf(editor.state)).toBe("fn-acc");
  });

  test("keeps an open Find's query, options and matches working beside the jumped hit", () => {
    stubEditorDom();
    const host = document.body.appendChild(document.createElement("div"));
    const editor = new Editor({
      element: host,
      extensions: [...noteExtensions(), NoteTabs, FindInMind],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { id: "p-1" },
            content: [{ type: "text", text: "The pilot checked the first log." }],
          },
          {
            type: "paragraph",
            attrs: { id: "p-2" },
            content: [{ type: "text", text: "The pilot boarded near Rotterdam at dawn." }],
          },
        ],
      },
    });
    onTestFinished(() => {
      editor.destroy();
      host.remove();
      vi.unstubAllGlobals();
    });

    setFindQuery(editor, "pilot", { matchCase: true });
    expect(findStateOf(editor)).toMatchObject({
      query: "pilot",
      options: { matchCase: true },
      current: 0,
    });
    expect(findStateOf(editor).matches).toHaveLength(2);

    expect(cursorAtBlock(editor, "p-2", "Rotterdam")).toBe(true);
    const afterJump = findStateOf(editor);
    expect(afterJump.query).toBe("pilot");
    expect(afterJump.options).toEqual({ matchCase: true });
    expect(afterJump.matches).toHaveLength(2);
    expect(afterJump.current).toBe(0);
    expect(
      afterJump.marked && editor.state.doc.textBetween(afterJump.marked.from, afterJump.marked.to),
    ).toBe("Rotterdam");

    const decorated = [...host.querySelectorAll(".find-match")].map((el) => el.textContent);
    expect(decorated).toContain("pilot");
    expect(decorated).toContain("Rotterdam");

    // Stepping Find keeps working and clears the temporary jump mark.
    stepFind(editor, 1);
    expect(findStateOf(editor).current).toBe(1);
    expect(findStateOf(editor).marked).toBeNull();

    // Editing while both Find and a jump mark are active clears the jump mark and updates Find's matches.
    expect(cursorAtBlock(editor, "p-2", "Rotterdam")).toBe(true);
    expect(findStateOf(editor).marked).not.toBeNull();
    editor.commands.insertContentAt(1, "pilot ");
    expect(findStateOf(editor).marked).toBeNull();
    expect(findStateOf(editor).query).toBe("pilot");
    expect(findStateOf(editor).matches).toHaveLength(3);
  });
});

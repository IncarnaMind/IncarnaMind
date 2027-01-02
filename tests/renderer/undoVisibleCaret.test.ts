import Collaboration from "@tiptap/extension-collaboration";
import { TextSelection } from "@tiptap/pm/state";
import { prosemirrorToYXmlFragment, ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { keyFixture } from "../../e2e/audit/editorKeyFixture";
import { plainParagraph, questionAndAnswerBlocks } from "../../e2e/editorActions/fixtures";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { ProposalRewrites } from "../../src/renderer/src/editor/proposalRewrites";
import { QuestionFold, toggleFold } from "../../src/renderer/src/editor/questionFold";
import { editorExtensions, headlessEditor, pressEnter, typeText } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);
afterAll(() => vi.unstubAllGlobals());

function makeEditor(full = false) {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  if (!full) {
    const source = headlessEditor();
    source.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "start" },
          content: [{ type: "text", text: "Ordinary words." }],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "bullet-one" },
                  content: [{ type: "text", text: "List words." }],
                },
              ],
            },
          ],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "cell-a" },
                      content: [{ type: "text", text: "Cell words." }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: "finish" },
          content: [{ type: "text", text: "Final words." }],
        },
      ],
    });
    prosemirrorToYXmlFragment(source.state.doc, blocks);
  } else {
    const word = new Y.XmlElement("wordBlock");
    word.setAttribute("id", "word");
    word.setAttribute("kind", "control");
    word.setAttribute("text", "Word paragraph kept as it is.");
    word.setAttribute("source", "w:sdt#0");
    word.setAttribute("hash", "1qku79ldtk0");
    blocks.push([word]);
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    remote
      .getXmlFragment(MIND_CONTENT_FIELD)
      .push(keyFixture({ quote: "The tide is 3." }, "document"));
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)));
  }
  const editor = headlessEditor(
    [
      ...editorExtensions(),
      ProposalReview,
      ProposalRewrites,
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
    ],
    true,
  );
  const manager = yUndoPluginKey.getState(editor.state)?.undoManager;
  const binding = ySyncPluginKey.getState(editor.state)?.binding;
  if (!manager || !binding) throw new Error("The editor has no collaboration history.");
  return { editor, manager, binding };
}

test("Redo of Enter returns the caret to the new paragraph beside a waiting removal", () => {
  const { editor, manager } = makeEditor(true);
  let end = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.attrs.id === "removed") end = pos + node.nodeSize - 1;
  });
  if (end < 0) throw new Error("The removed paragraph is missing.");
  manager.clear();
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, end)));
  pressEnter(editor);
  manager.undo();
  manager.redo();
  expect(editor.state.selection.$head.parent.type.name).toBe("paragraph");
  expect(editor.state.selection.$head.parent.textContent).toBe("");
});

test.each([
  ["undo", "start"],
  ["undo", "end"],
  ["redo", "start"],
  ["redo", "end"],
  ["undo", "selection"],
] as const)("%s near the %s of a folded answer uses the nearest visible text", (action, edge) => {
  const doc = new Y.Doc();
  const [question, answer] = questionAndAnswerBlocks("A question?", [
    plainParagraph("Answer text.", "answer-text"),
  ]);
  doc
    .getXmlFragment(MIND_CONTENT_FIELD)
    .push([
      plainParagraph("Before.", "before"),
      question,
      answer,
      plainParagraph("After.", "after"),
    ]);
  const questionId = question.getAttribute("id");
  if (typeof questionId !== "string") throw new Error("The question has no id.");
  const editor = headlessEditor(
    [
      ...editorExtensions(),
      QuestionFold.configure({ mindId: `folded-${action}-${edge}` }),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
    ],
    true,
  );
  const manager = yUndoPluginKey.getState(editor.state)?.undoManager;
  if (!manager) throw new Error("The editor has no history.");
  const edgeOf = (id: string, start = false) => {
    let at = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.attrs.id === id) at = start ? pos + 1 : pos + node.nodeSize - 1;
    });
    if (at < 0) throw new Error(`Missing paragraph ${id}.`);
    return at;
  };
  manager.clear();
  const from = edgeOf("answer-text", edge !== "end");
  const to = edge === "selection" ? edgeOf("answer-text") : from;
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
  typeText(editor, "q");
  if (action === "redo") manager.undo();
  toggleFold(editor, questionId);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, edgeOf("after"))),
  );
  if (action === "undo") manager.undo();
  else manager.redo();
  const head = editor.state.selection.$head;
  expect(
    Array.from({ length: head.depth + 1 }, (_, depth) => head.node(depth).type.name),
  ).not.toContain("answer");
  expect(head.parent.attrs.id).toBe(edge === "start" ? questionId : "after");
  typeText(editor, "x");
  let answerText = "";
  editor.state.doc.descendants((node) => {
    if (node.type.name === "answer") answerText = node.textContent;
  });
  expect(answerText).toBe(
    action === "undo" ? "Answer text." : edge === "start" ? "qAnswer text." : "Answer text.q",
  );
});

test.each([
  ["ordinary paragraph, middle", "start", false],
  ["ordinary paragraph, end", "start", true],
  ["list item, middle", "bullet-one", false],
  ["list item, end", "bullet-one", true],
  ["table cell, middle", "cell-a", false],
  ["table cell, end", "cell-a", true],
])("Redo of Enter keeps the caret at the split in %s", (_name, id, atEnd) => {
  const { editor, manager } = makeEditor();
  let position = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.attrs.id === id)
      position = pos + 1 + (atEnd ? node.content.size : Math.floor(node.content.size / 2));
  });
  if (position < 0) throw new Error(`The paragraph ${id} is missing.`);
  manager.clear();
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, position)),
  );
  typeText(editor, "q");
  manager.stopCapturing();
  pressEnter(editor);
  const after = editor.getJSON();
  const at = editor.state.selection.from;
  const target = editor.state.selection.$head.parent.attrs.id;
  manager.undo();
  manager.undo();
  manager.redo();
  manager.redo();
  expect(editor.getJSON()).toEqual(after);
  expect(editor.state.selection.from).toBe(at);
  expect(editor.state.selection.$head.parent.type.name).toBe("paragraph");
  expect(editor.state.selection.$head.parent.attrs.id).toBe(target);
  typeText(editor, "x");
  expect(editor.state.selection.$head.parent.textContent).toContain("x");
});

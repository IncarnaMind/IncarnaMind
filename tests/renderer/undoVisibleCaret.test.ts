import Collaboration from "@tiptap/extension-collaboration";
import { TextSelection } from "@tiptap/pm/state";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { keyFixture } from "../../e2e/audit/editorKeyFixture";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { ProposalRewrites } from "../../src/renderer/src/editor/proposalRewrites";
import { editorExtensions, headlessEditor, pressEnter } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);
afterAll(() => vi.unstubAllGlobals());

test("Redo of Enter returns the caret to the inserted paragraph", () => {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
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
  let end = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.attrs.id === "removed") end = pos + node.nodeSize - 1;
  });
  if (end < 0) throw new Error("The removed paragraph is missing.");
  manager.clear();
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, end)));
  pressEnter(editor);
  manager.undo();
  const saved = manager.redoStack.at(-1)?.meta.get(binding.type);
  if (!saved) throw new Error("Redo has no saved selection.");
  manager.redo();
  expect(editor.state.selection.$head.parent.type.name).toBe("paragraph");
  expect(editor.state.selection.$head.parent.textContent).toBe("");
});

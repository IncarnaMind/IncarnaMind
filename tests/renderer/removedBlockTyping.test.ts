import { getSchema } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { updateYFragment } from "@tiptap/y-tiptap";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { blockProposal } from "../../src/core/proposals/write";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { boundEditorTo, pressEnter, typeText } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);
afterAll(() => vi.unstubAllGlobals());

test("typing after Enter beside a removed Block survives accepting it", () => {
  const doc = new Y.Doc();
  const schema = getSchema(noteExtensions());
  updateYFragment(
    doc,
    doc.getXmlFragment(MIND_CONTENT_FIELD),
    schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: {
            id: "removed",
            proposal: blockProposal({ id: "change", request: "request" }, "delete", "Old words."),
          },
          content: [{ type: "text", text: "Old words." }],
        },
        { type: "paragraph", attrs: { id: "after" }, content: [{ type: "text", text: "After." }] },
      ],
    }),
    { mapping: new Map(), isOMark: new Map() },
  );
  const editor = boundEditorTo(doc, [ProposalReview], true);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, "Old words.".length + 1)),
  );
  pressEnter(editor);
  expect(editor.state.doc.child(1).attrs.proposal).toBeNull();
  typeText(editor, "x");
  expect(editor.state.doc.textContent).toContain("x");
  const resolved = resolveInEditor(editor, new Set(["change"]), "accept");
  expect(resolved).toHaveLength(1);
  expect(editor.state.doc.textContent).toBe("xAfter.");
});

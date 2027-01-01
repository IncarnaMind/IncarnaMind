import { TextSelection } from "@tiptap/pm/state";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD, PROPOSAL_DELETE_MARK } from "../../src/core/api";
import { CompositionStartSelection } from "../../src/renderer/src/editor/compositionStartSelection";
import { NoteUndoKeys } from "../../src/renderer/src/editor/noteUndoKeys";
import { ProposalReview, proposalReviewKey } from "../../src/renderer/src/editor/proposalReview";
import {
  hiddenProposalRanges,
  ProposalRewrites,
} from "../../src/renderer/src/editor/proposalRewrites";
import { markKeyOf } from "../../src/shared/markKeys";
import { recordedTarget } from "../../src/shared/proposals";
import { boundEditorTo } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);
afterEach(() => vi.restoreAllMocks());
afterAll(() => vi.unstubAllGlobals());

test("reads the page caret before handlers see an earlier selection across hidden words", () => {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.setAttribute("id", "paragraph");
  const text = new Y.XmlText();
  const ref = { id: "change", request: "request", target: recordedTarget("OLD ") };
  text.insert(0, "alpha ");
  text.insert(6, "OLD ", { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
  text.insert(10, "omega");
  paragraph.insert(0, [text]);
  doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [paragraph]);
  const editor = boundEditorTo(
    doc,
    [ProposalReview, ProposalRewrites, NoteUndoKeys, CompositionStartSelection],
    true,
  );
  const view = editor.view;
  view.dispatch(view.state.tr.setMeta(proposalReviewKey, { applying: new Set([ref.request]) }));
  expect(hiddenProposalRanges(view.state)).toHaveLength(1);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 16)));
  const before = editor.getJSON();
  const observer = (
    view as unknown as {
      domObserver: { forceFlush(): void; flush(): void };
    }
  ).domObserver;
  vi.spyOn(observer, "forceFlush").mockImplementation(() => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
  });
  vi.spyOn(observer, "flush").mockImplementation(() => undefined);
  for (const plugin of editor.state.plugins) {
    plugin.props.handleDOMEvents?.compositionstart?.call(plugin, view, {
      type: "compositionstart",
    } as CompositionEvent);
  }
  expect(editor.getJSON()).toEqual(before);
  expect(view.state.selection.empty).toBe(true);
});

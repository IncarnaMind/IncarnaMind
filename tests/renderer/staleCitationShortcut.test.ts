/**
 * Update the sentence where the AI reads Documents as files (#4392): its rewrite in two spans and
 * the stale Citation it takes out are one decision, also when the User decides from inside one span
 * with the keyboard (⌘Enter, ⌘Backspace) or the foot bar, which pick that span's Proposal alone.
 */
import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { TextSelection } from "@tiptap/pm/state";
import { DOMParser } from "linkedom";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import type * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import {
  ChangeCardMarks,
  shortcutProposalIdsIn,
} from "../../src/renderer/src/editor/changeCardDecorations";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import {
  ProposalReview,
  pendingIn,
  resolveInEditor,
} from "../../src/renderer/src/editor/proposalReview";
import { ORIGINAL, proposedTwoSpans, REWRITTEN, wordsOf } from "../helpers/staleCitationRewrite";

beforeEach(() => {
  const document = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.assign(globalThis, {
    window: document.defaultView,
    document,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
  });
});

function openEditor(doc: Y.Doc): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ProposalReview,
      ChangeCardMarks,
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  onTestFinished(() => editor.destroy());
  return editor;
}

/** Where `words` start in the editor's text. */
function at(editor: Editor, words: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isText) return found < 0;
    const index = node.text?.indexOf(words) ?? -1;
    if (index >= 0) found = pos + index;
    return false;
  });
  if (found < 0) throw new Error(`"${words}" isn't in the note.`);
  return found;
}

const shapes = (["kept", "left out"] as const).flatMap((handle) =>
  (["accept", "reject"] as const).flatMap((outcome) =>
    (["The notice", "forty-five"] as const).flatMap((span) =>
      (["caret", "selection"] as const).flatMap((how) =>
        [false, true].map((edited) => [handle, outcome, span, how, edited] as const),
      ),
    ),
  ),
);

// fails_when=deciding from inside one span with the shortcut or the foot bar leaves the other span or the Citation's removal waiting
test.each(shapes)(
  "handle %s: %s from the span adding %s by %s (words edited: %s) decides the whole rewrite",
  (handle, outcome, span, how, edited) => {
    const { doc, blocks } = proposedTwoSpans(handle);
    const editor = openEditor(doc);
    const waiting = pendingIn(editor.state).map((each) => each.id);
    expect(waiting).toHaveLength(3);
    if (edited) {
      const word = at(editor, "Notice");
      editor.view.dispatch(editor.state.tr.insertText("x", word + 2));
    }
    const start = at(editor, span);
    const selection =
      how === "caret"
        ? TextSelection.create(editor.state.doc, start + 2)
        : TextSelection.create(editor.state.doc, start, start + span.length);
    editor.view.dispatch(editor.state.tr.setSelection(selection));
    const picked = shortcutProposalIdsIn(editor.state);
    expect(picked).toHaveLength(1);

    resolveInEditor(editor, new Set(picked), outcome);
    if (outcome === "accept" && edited) {
      expect(pendingIn(editor.state).map((each) => each.id)).toEqual(waiting);
      return;
    }
    expect(pendingIn(editor.state)).toEqual([]);
    const rejected = edited ? ORIGINAL.replace("Notice", "Noxtice") : ORIGINAL;
    expect(wordsOf(blocks as Y.XmlFragment)).toBe(outcome === "accept" ? REWRITTEN : rejected);
  },
);

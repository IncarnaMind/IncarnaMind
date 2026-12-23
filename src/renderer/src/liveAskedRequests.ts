import type { Editor } from "@tiptap/core";
import type * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../core/api";
import { requestedRequests } from "../../shared/askedChanges";
import { outOfDateProposals, pendingProposals } from "../../shared/proposals";
import type { ChangedMind } from "./changedMinds";
import { mindIdOf, openMindEditors } from "./editor/openEditors";
import { applyingIn, proposalsIn, setApplying } from "./editor/proposalReview";

export const askedOf = (doc: Y.Doc, row: ChangedMind): Set<string> =>
  requestedRequests(doc, new Set(row.requests));

export const liveInHistory = (doc: Y.Doc, row: ChangedMind): Set<string> => {
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const stale = outOfDateProposals(blocks);
  const present = new Set(
    pendingProposals(blocks)
      .filter((each) => !stale.has(each.id))
      .map((each) => each.request),
  );
  return new Set([...askedOf(doc, row)].filter((request) => present.has(request)));
};

export const liveInEditor = (editor: Editor, doc: Y.Doc, row: ChangedMind): Set<string> => {
  const present = new Set(proposalsIn(editor.state.doc).map((each) => each.request));
  return new Set([...askedOf(doc, row)].filter((request) => present.has(request)));
};

/** Clears "being written" marks for every request a finished turn asked for (#4894). */
export function clearAskedApplying(
  mindId: string,
  requests: ReadonlySet<string>,
  primary?: Editor | null,
): void {
  if (requests.size === 0) return;
  const editors = new Set<Editor>();
  if (primary && !primary.isDestroyed) editors.add(primary);
  for (const editor of openMindEditors()) {
    if (mindIdOf(editor) === mindId && !editor.isDestroyed) editors.add(editor);
  }
  for (const editor of editors) {
    const now = applyingIn(editor.state);
    if (![...requests].some((request) => now.has(request))) continue;
    const next = new Set(now);
    for (const request of requests) next.delete(request);
    setApplying(editor, next);
  }
}

import type { Editor } from "@tiptap/core";
import type * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../core/api";
import { requestedRequests } from "../../shared/askedChanges";
import { outOfDateProposals, pendingProposals } from "../../shared/proposals";
import type { ChangedMind } from "./changedMinds";
import { proposalsIn } from "./editor/proposalReview";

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

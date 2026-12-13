/**
 * Tracks why waiting Proposals were held back instead of applying at once (#3839), so each waiting
 * change's card shows its held reason across reopen and restart.
 */
import type { Editor } from "@tiptap/core";
import type * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../core/api";
import { waitsForUser, whyItWaits } from "../../shared/askedChanges";
import { pendingProposals, proposalRequestOf } from "../../shared/proposals";
import { editorDoc, type PendingProposal, relabelProposals } from "./editor/proposalReview";

export type HeldReason = "most-text" | "selection";

const heldReasons = new WeakMap<Y.Doc, Map<string, HeldReason>>();

export function recordHeldReason(
  doc: Y.Doc,
  requests: Iterable<string>,
  reason: HeldReason,
  editor?: Editor | null,
): void {
  let map = heldReasons.get(doc);
  if (!map) {
    map = new Map();
    heldReasons.set(doc, map);
  }
  let changed = false;
  for (const request of requests) {
    if (map.get(request) !== reason) {
      map.set(request, reason);
      changed = true;
    }
  }
  if (changed && editor && !editor.isDestroyed) relabelProposals(editor.view);
}

export function heldReasonForRequests(
  doc: Y.Doc,
  requests: ReadonlySet<string>,
  mindId: string,
): HeldReason {
  const why = whyItWaits(doc, requests, mindId);
  if (why && why.why !== "most-of-their-text") return "selection";
  return "most-text";
}

/**
 * Why a waiting Proposal was held instead of applying at once, shown as a muted
 * note on its change control; null for ordinary Proposals.
 */
export function heldReasonOf(
  editor: Editor,
  proposal: Pick<PendingProposal, "request" | "theirs">,
  mindId: string,
): HeldReason | null {
  if (proposal.theirs) return null;
  const doc = editorDoc(editor);
  if (!doc) return null;
  const recorded = heldReasons.get(doc)?.get(proposal.request);
  if (recorded) return recorded;
  const made = proposalRequestOf(doc, proposal.request);
  if (!made) return null;
  if (made.source === "outside-agent") {
    if (made.held === true) return "most-text";
    if (made.requested === "edit" && waitsForUser(doc, new Set([proposal.request]), mindId)) {
      return "most-text";
    }
    return null;
  }
  if (made.source === "edit-with-ai" || made.source === "answer-added") {
    const why = whyItWaits(doc, new Set([proposal.request]), mindId);
    if (!why) return null;
    return why.why === "most-of-their-text" ? "most-text" : "selection";
  }
  return null;
}

/**
 * Records held outside-agent Proposals (rewriting most of the User's own text)
 * so each waiting change's control displays the held note after reopening a Note
 * or restarting the app (#3839).
 */
export function syncHeldOutsideProposals(mindId: string, editor: Editor): void {
  if (editor.isDestroyed) return;
  const doc = editorDoc(editor);
  if (!doc) return;
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const pending = pendingProposals(blocks);
  if (pending.length === 0) return;
  const seen = new Set<string>();
  const held: string[] = [];
  for (const ref of pending) {
    if (seen.has(ref.request)) continue;
    seen.add(ref.request);
    const made = proposalRequestOf(doc, ref.request);
    if (made?.source !== "outside-agent") continue;
    if (
      made.held === true ||
      (made.requested === "edit" && waitsForUser(doc, new Set([ref.request]), mindId))
    ) {
      held.push(ref.request);
    }
  }
  if (held.length === 0) return;
  recordHeldReason(doc, held, "most-text", editor);
}

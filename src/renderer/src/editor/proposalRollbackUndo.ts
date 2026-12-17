/**
 * Undo after a stopped writing (#4392). A writing staged in the open Note that ends without an
 * Accept leaves this editor's Undo and Redo: neither brings its words back, and the User's own words
 * it took with it come back by Undo. Nothing is kept in the Note; the editor notes, as the writing
 * arrives, what it added.
 *
 * The rollback alone can't spare the stack: Yjs Undo puts a deleted item back wherever its paragraph
 * still stands, and that paragraph holds the User's own words, so only the editor's stack can drop it.
 */
import type { EditorState } from "@tiptap/pm/state";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
} from "../../../core/api";
import { decisionsOn, pendingProposals, proposalRequestOf } from "../../../shared/proposals";

type DeleteSet = Y.UndoManager["undoStack"][number]["deletions"];

interface Staged {
  /** Every item the writing's change added. */
  added: DeleteSet;
  /** The editor's state vector before the writing arrived. */
  before: Map<number, number>;
  decided: number;
}

function isStaging(doc: Y.Doc, request: string): boolean {
  const made = proposalRequestOf(doc, request);
  return made?.source === "outside-agent" && made.staging === true;
}

function decidedOn(doc: Y.Doc, request: string): number {
  const { accepted, rejected } = decisionsOn(doc, request);
  return accepted + rejected;
}

const isText = (item: Y.Item) =>
  item.content instanceof Y.ContentString || item.content instanceof Y.ContentEmbed;

function addedBy(tr: Y.Transaction): DeleteSet {
  const added = Y.createDeleteSet();
  tr.afterState.forEach((end, client) => {
    const start = tr.beforeState.get(client) ?? 0;
    if (end > start) added.clients.set(client, [{ clock: start, len: end - start }]);
  });
  return added;
}

function someItem(tr: Y.Transaction, ds: DeleteSet, test: (item: Y.Item) => boolean): boolean {
  let found = false;
  Y.iterateDeletedStructs(tr, ds, (struct) => {
    if (!found && struct instanceof Y.Item && test(struct)) found = true;
  });
  return found;
}

// No public Yjs call reads the formatting of a deleted item, so this walks to the nearest format.
function isGenerated(item: Y.Item): boolean {
  for (let at = item.left; at !== null; at = at.left) {
    if (at.content instanceof Y.ContentFormat && at.content.key === GENERATED_MARK) {
      return at.content.value !== null;
    }
  }
  return false;
}

function without(tr: Y.Transaction, ds: DeleteSet, drop: (item: Y.Item) => boolean): DeleteSet {
  const kept = Y.createDeleteSet();
  let dropped = false;
  Y.iterateDeletedStructs(tr, ds, (struct) => {
    if (struct instanceof Y.Item && drop(struct)) {
      dropped = true;
      return;
    }
    const ranges = kept.clients.get(struct.id.client) ?? [];
    ranges.push({ clock: struct.id.clock, len: struct.length });
    kept.clients.set(struct.id.client, ranges);
  });
  return dropped ? Y.mergeDeleteSets([kept]) : ds;
}

/** The User's words written before the writing arrived that the rollback took out with it. */
function giveBack(tr: Y.Transaction, undo: Y.UndoManager, writing: Staged): void {
  const local = tr.doc.clientID;
  const since = writing.before.get(local) ?? 0;
  const step = undo.undoStack.find(
    (each) =>
      (each.insertions.clients.get(local) ?? []).some((range) => range.clock + range.len > since) &&
      someItem(tr, each.insertions, (item) => isText(item) && Y.isDeleted(tr.deleteSet, item.id)),
  );
  if (!step) return;
  const lost = Y.createDeleteSet();
  Y.iterateDeletedStructs(tr, tr.deleteSet, (struct) => {
    if (!(struct instanceof Y.Item) || !isText(struct)) return;
    if (struct.id.clock >= (writing.before.get(struct.id.client) ?? 0)) return;
    struct.keep = true;
    const ranges = lost.clients.get(struct.id.client) ?? [];
    ranges.push({ clock: struct.id.clock, len: struct.length });
    lost.clients.set(struct.id.client, ranges);
  });
  if (lost.clients.size > 0) step.deletions = Y.mergeDeleteSets([step.deletions, lost]);
}

function stopped(tr: Y.Transaction, undo: Y.UndoManager, writing: Staged): void {
  const local = tr.doc.clientID;
  const since = writing.before.get(local) ?? 0;
  // The writing's own items, and the editor's copies of its words made while it waited.
  const wrote = (item: Y.Item) =>
    Y.isDeleted(writing.added, item.id) ||
    (item.id.client === local && item.id.clock >= since && isText(item) && isGenerated(item));
  const live = (item: Y.Item) => !item.deleted && !(item.content instanceof Y.ContentFormat);
  for (const stack of [undo.undoStack, undo.redoStack]) {
    for (let at = stack.length - 1; at >= 0; at--) {
      const step = stack[at];
      if (!step) continue;
      const kept = without(tr, step.deletions, wrote);
      if (kept === step.deletions) continue;
      step.deletions = kept;
      if (kept.clients.size === 0 && !someItem(tr, step.insertions, live)) stack.splice(at, 1);
    }
  }
  if (!tr.local) giveBack(tr, undo, writing);
}

function watch(doc: Y.Doc, undo: Y.UndoManager): () => void {
  const staged = new Map<string, Staged>();
  const requests = doc.getMap<unknown>(MIND_PROPOSAL_REQUESTS_FIELD);
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const onRequests = ({ transaction: tr, keysChanged }: Y.YMapEvent<unknown>) => {
    for (const request of tr.local ? [] : keysChanged) {
      if (staged.has(request) || !isStaging(doc, request)) continue;
      staged.set(request, {
        added: addedBy(tr),
        before: tr.beforeState,
        decided: decidedOn(doc, request),
      });
    }
  };
  const onTransaction = (tr: Y.Transaction) => {
    if (staged.size === 0) return;
    const pending = new Set(pendingProposals(blocks).map((ref) => ref.request));
    for (const [request, writing] of staged) {
      const staging = isStaging(doc, request);
      if (staging && pending.has(request)) continue;
      staged.delete(request);
      // A decision, a writing held for review, or an Accept, which leaves the writing's words in.
      if (!staging || decidedOn(doc, request) !== writing.decided) continue;
      if (someItem(tr, writing.added, (item) => !item.deleted && isText(item))) continue;
      stopped(tr, undo, writing);
    }
  };
  requests.observe(onRequests);
  doc.on("afterTransaction", onTransaction);
  return () => {
    requests.unobserve(onRequests);
    doc.off("afterTransaction", onTransaction);
  };
}

const watching = new WeakMap<Y.UndoManager, () => void>();

function watchFrom(state: EditorState): Y.UndoManager | null {
  const doc: Y.Doc | undefined = ySyncPluginKey.getState(state)?.binding?.doc;
  const undo: Y.UndoManager | undefined = yUndoPluginKey.getState(state)?.undoManager;
  if (!doc || !undo) return null;
  if (!watching.has(undo)) watching.set(undo, watch(doc, undo));
  return undo;
}

/** Keeps a stopped writing out of the editor's Undo and Redo (#4392). */
export function proposalRollbackUndoPlugin(): Plugin {
  return new Plugin({
    key: new PluginKey("proposalRollbackUndo"),
    state: {
      init: () => null,
      apply: (_tr, _value, _old, state) => {
        watchFrom(state);
        return null;
      },
    },
    view: (view) => ({
      destroy: () => {
        const undo = watchFrom(view.state);
        if (undo) watching.get(undo)?.();
      },
    }),
  });
}

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { appliedLineKey } from "./appliedEditLine";

function docHasText(node: ProseMirrorNode): boolean {
  if (node.isText) return Boolean(node.text && /\S/.test(node.text));
  for (let i = 0; i < node.childCount; i += 1) {
    if (docHasText(node.child(i))) return true;
  }
  return false;
}

/** Set on a ProseMirror transaction that settles a check result so the badge recounts in the same step. */
export const COUNT_HEALTH_NOW = "countHealthNow";

/**
 * Whether a ProseMirror transaction should recount Note health at once instead of waiting for
 * typing to pause: a check decision, an applied AI edit, a remote Yjs sync, or the first text
 * landing in a Note that had none (#822).
 */
export function shouldCountHealthNow(
  transaction: Transaction,
  { running, changed }: { running: boolean; changed: boolean },
): boolean {
  if (transaction.getMeta(COUNT_HEALTH_NOW) === true) return true;
  if (running) return false;
  if (transaction.getMeta(appliedLineKey) !== undefined) return true;
  if (!changed || !transaction.docChanged) return false;
  if (transaction.getMeta(ySyncPluginKey)) return true;
  return !docHasText(transaction.before) && docHasText(transaction.doc);
}

import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { appliedLineKey } from "./appliedEditLine";

/**
 * Whether a ProseMirror transaction should recount Note health at once instead of waiting for
 * typing to pause: an applied AI edit, a remote Yjs sync, or the first text in a Note with no
 * checkable sentences yet (#822).
 */
export function shouldCountHealthNow(
  transaction: Transaction,
  {
    running,
    changed,
    lastCheckable,
  }: { running: boolean; changed: boolean; lastCheckable: number },
): boolean {
  if (running) return false;
  if (transaction.getMeta(appliedLineKey) !== undefined) return true;
  return (
    changed &&
    transaction.docChanged &&
    (Boolean(transaction.getMeta(ySyncPluginKey)) || lastCheckable === 0)
  );
}

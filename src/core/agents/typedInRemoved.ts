/**
 * Words the User typed into a Block can reach the core just after a program's write removed it
 * (#4632). The window that typed puts the Block back with them; the program hears it at its next
 * answer for that Note, once, so it doesn't report the Block removed.
 */
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE } from "../api";

const blockIdOf = (type: Y.XmlElement): unknown =>
  type._map.get(BLOCK_ID_ATTRIBUTE)?.content.getContent()[0];

const elementOf = (struct: Y.Item | Y.GC): Y.XmlElement | null =>
  struct instanceof Y.Item &&
  struct.content instanceof Y.ContentType &&
  struct.content.type instanceof Y.XmlElement
    ? struct.content.type
    : null;

/** A Block's words, in order, from the items `counts` keeps; deleted ones too until Yjs collects them. */
function wordsOf(type: { _start: Y.Item | null }, counts: (item: Y.Item) => boolean): string {
  let words = "";
  for (let item = type._start; item; item = item.right) {
    if (!counts(item)) continue;
    if (item.content instanceof Y.ContentString) words += item.content.str;
    else if (item.content instanceof Y.ContentType) words += wordsOf(item.content.type, counts);
  }
  return words;
}

/** `docOf` gives a Note's open Yjs doc, or null when it isn't open. */
export function createTypedInRemoved(docOf: (mindId: string) => Y.Doc | null) {
  /** The Blocks each Note's last program write removed: their words, by id. */
  const removed = new Map<string, Map<unknown, string>>();
  const kept = new Set<string>();

  return {
    /** Runs a program's write on a Note, remembering the Blocks it removed. */
    wrote<T>(mindId: string, write: () => T): T {
      const doc = docOf(mindId);
      if (!doc) return write();
      const blocks = new Map<unknown, string>();
      const seen = (transaction: Y.Transaction) => {
        const gone = (item: Y.Item) => Y.isDeleted(transaction.deleteSet, item.id);
        Y.iterateDeletedStructs(transaction, transaction.deleteSet, (struct) => {
          const element = elementOf(struct);
          if (element) blocks.set(blockIdOf(element), wordsOf(element, gone));
        });
      };
      doc.on("afterTransaction", seen);
      try {
        return write();
      } finally {
        doc.off("afterTransaction", seen);
        blocks.delete(undefined);
        if (blocks.size > 0) removed.set(mindId, blocks);
        else removed.delete(mindId);
      }
    },

    /**
     * Runs a window's update on a Note, noting a Block the last write removed coming back
     * with other words, as the window that typed in it puts it back; the User's Undo brings it back
     * as it was.
     */
    applied<T>(mindId: string, apply: () => T): T {
      const blocks = removed.get(mindId);
      const doc = blocks && docOf(mindId);
      if (!doc || !blocks) return apply();
      const alive = (item: Y.Item) => !item.deleted;
      const look = (transaction: Y.Transaction) => {
        for (const [client, after] of transaction.afterState) {
          const before = transaction.beforeState.get(client) ?? 0;
          const structs = doc.store.clients.get(client);
          if (after <= before || !structs) continue;
          for (let at = Y.findIndexSS(structs, before); at < structs.length; at++) {
            const element = elementOf(structs[at] as Y.Item | Y.GC);
            if (!element || element._item?.deleted) continue;
            const words = blocks.get(blockIdOf(element));
            if (words !== undefined && wordsOf(element, alive) !== words) {
              removed.delete(mindId);
              kept.add(mindId);
              return;
            }
          }
        }
      };
      doc.on("afterTransaction", look);
      try {
        return apply();
      } finally {
        doc.off("afterTransaction", look);
      }
    },

    /** Whether a Block the last write removed came back for the User's typing, without consuming it. */
    peek: (mindId: string): boolean => kept.has(mindId),

    /** Whether a Block the last write removed came back for the User's typing; true once. */
    take: (mindId: string): boolean => kept.delete(mindId),

    /** Puts the notice back when a delivered request that carried it did not finish cleanly (#4852). */
    restore: (mindId: string): void => {
      kept.add(mindId);
    },
  };
}

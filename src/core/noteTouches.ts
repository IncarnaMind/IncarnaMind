import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE } from "./api";

/** The Blocks one change to a Note touched: those it changed, and those it removed. */
export interface NoteTouch {
  readonly changed: ReadonlySet<string>;
  readonly removed: ReadonlySet<string>;
}

const blockIdOf = (type: unknown): string | null => {
  const id = type instanceof Y.XmlElement ? type.getAttribute(BLOCK_ID_ATTRIBUTE) : undefined;
  return typeof id === "string" ? id : null;
};

// A Block's id entry a change removed: the Block itself was removed, or its element now stands
// for another Block, as when the editor writes a paragraph's new id onto an element it keeps.
const removedIdOf = (struct: Y.AbstractStruct): string | null => {
  if (!(struct instanceof Y.Item) || struct.parentSub !== BLOCK_ID_ATTRIBUTE) return null;
  const id = struct.content.getContent()[0];
  return typeof id === "string" ? id : null;
};

/**
 * Runs `apply` on `doc` and returns the Blocks its change touched, read from the change itself so
 * the work grows with the edit, never with the Note: an edit is checked against what is drawn on
 * it while the User types (#4392).
 */
export function touchedBy(doc: Y.Doc | null, apply: () => void): NoteTouch {
  const changed = new Set<string>();
  const removed = new Set<string>();
  if (!doc) {
    apply();
    return { changed, removed };
  }
  const take = (transaction: Y.Transaction) => {
    for (const type of transaction.changed.keys()) {
      for (let at: typeof type | null = type; at; at = at.parent) {
        const id = blockIdOf(at);
        if (id !== null) changed.add(id);
      }
    }
    Y.iterateDeletedStructs(transaction, transaction.deleteSet, (struct) => {
      const id = removedIdOf(struct);
      if (id !== null) removed.add(id);
    });
  };
  doc.on("beforeObserverCalls", take);
  try {
    apply();
  } finally {
    doc.off("beforeObserverCalls", take);
  }
  return { changed, removed };
}

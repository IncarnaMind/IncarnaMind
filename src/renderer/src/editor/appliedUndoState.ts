import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE } from "../../../core/api";
import type { AppliedChangeRecord } from "../../../shared/appliedChangeRecord";
import { type AppliedUndoState, appliedRecordUndoState } from "../appliedChangePersist";

/** The top-level Blocks the card's Undo reads: those it changed, and where a Block it took out goes back. */
function blocksRead(
  shown: ProseMirrorNode,
  record: AppliedChangeRecord,
): (ProseMirrorNode | null)[] {
  const ids = new Set<string>();
  for (const entry of record.revert ?? []) {
    ids.add(entry.id);
    if (entry.afterHash !== null) continue;
    if (entry.prevBlockId) ids.add(entry.prevBlockId);
    if (entry.nextBlockId) ids.add(entry.nextBlockId);
  }
  const found = new Map<string, ProseMirrorNode>();
  shown.forEach((node) => {
    const id = node.attrs[BLOCK_ID_ATTRIBUTE];
    if (typeof id === "string" && ids.has(id)) found.set(id, node);
  });
  return [...ids].map((id) => found.get(id) ?? null);
}

/**
 * The card's Undo state, worked out again only when the record or a Block its Undo reads changes:
 * worked out on each keystroke, it took 23 ms of every one in a 250,000-character paragraph (#4200).
 */
export function undoStateOnce(work = appliedRecordUndoState) {
  let last: {
    record: AppliedChangeRecord;
    blocks: (ProseMirrorNode | null)[];
    state: AppliedUndoState;
  } | null = null;
  return (
    doc: Y.Doc,
    shown: ProseMirrorNode,
    record: AppliedChangeRecord,
    hasLiveUndo: boolean,
  ): AppliedUndoState => {
    if (hasLiveUndo) return work(doc, record, true);
    const blocks = blocksRead(shown, record);
    if (
      last?.record === record &&
      last.blocks.length === blocks.length &&
      last.blocks.every((block, index) => block === blocks[index])
    ) {
      return last.state;
    }
    const state = work(doc, record, false);
    last = { record, blocks, state };
    return state;
  };
}

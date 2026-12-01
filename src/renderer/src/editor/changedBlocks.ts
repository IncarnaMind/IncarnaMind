import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";

/** A text block an edit changed, with its span before and after the edit. */
export interface ChangedTextBlock {
  beforeFrom: number;
  beforeTo: number;
  afterFrom: number;
  afterTo: number;
  block: ProseMirrorNode;
}

/**
 * Every text block an edit changed, with every other node of the document the very node it was,
 * or null when more changed: a block added or removed, a text block and a non-text block trading
 * places, a non-textblock container's markup or child count changed, or a leaf node changed. A
 * move or retype that keeps every container's child count and markup reports the affected
 * positions as changed text blocks rather than null. A check landing, which leaves the words as
 * they were, changes only the blocks of its sentences.
 */
export function changedTextBlocks(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): ChangedTextBlock[] | null {
  const changed: ChangedTextBlock[] = [];
  const walk = (
    was: ProseMirrorNode,
    now: ProseMirrorNode,
    wasStart: number,
    nowStart: number,
  ): boolean => {
    if (was.childCount !== now.childCount) return false;
    let wasAt = wasStart;
    let nowAt = nowStart;
    for (let index = 0; index < now.childCount; index++) {
      const a = was.child(index);
      const b = now.child(index);
      if (a !== b) {
        if (a.isTextblock && b.isTextblock) {
          if (!a.eq(b)) {
            changed.push({
              beforeFrom: wasAt,
              beforeTo: wasAt + a.nodeSize,
              afterFrom: nowAt,
              afterTo: nowAt + b.nodeSize,
              block: b,
            });
          }
        } else if (b.isLeaf || !a.sameMarkup(b) || !walk(a, b, wasAt + 1, nowAt + 1)) {
          return false;
        }
      }
      wasAt += a.nodeSize;
      nowAt += b.nodeSize;
    }
    return true;
  };
  return walk(before, after, 0, 0) ? changed : null;
}

/**
 * Where each text block an edit changed starts, with every other node of the document the very
 * node it was, or null when more changed.
 */
export function textBlocksChanged(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): number[] | null {
  const changed = changedTextBlocks(before, after);
  return changed ? changed.map((each) => each.afterFrom) : null;
}

/**
 * Whether every step in `tr` only touches ranges inside `changed`. False for whole-document
 * replacements (such as Yjs sync updates, Undo, Redo, or remote writes), where mapping a
 * `DecorationSet` through `tr.mapping` drops decorations in unchanged blocks.
 */
export function stepsStayWithinChanged(
  tr: Transaction,
  changed: readonly ChangedTextBlock[],
): boolean {
  for (const step of tr.steps) {
    let outside = false;
    step.getMap().forEach((oldStart, oldEnd) => {
      if (outside) return;
      if (!changed.some((each) => oldStart >= each.beforeFrom && oldEnd <= each.beforeTo)) {
        outside = true;
      }
    });
    if (outside) return false;
  }
  return true;
}

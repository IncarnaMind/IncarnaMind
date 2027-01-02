import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Selection, Transaction } from "@tiptap/pm/state";
import { canJoin } from "@tiptap/pm/transform";
import { CONTINUES_ATTRIBUTE } from "./numberingMarkers";

export interface SplitOrderedPair {
  readonly beforePos: number;
  readonly afterPos: number;
}

/**
 * Records positions inside the items immediately before and after `selection` in every
 * `orderedList` that spans across it, so `continueSplitOrderedLists` marks the trailing half
 * with `continues: true` only when that exact list was split (matching Word: 1 A, • B, 2 C, 3 D).
 */
export function splitOrderedAfterPositions(selection: Selection): SplitOrderedPair[] {
  const pairs: SplitOrderedPair[] = [];
  const seenLists = new Set<number>();
  for (const { $from, $to } of selection.ranges) {
    for (let d = $from.depth; d >= 1; d--) {
      if ($from.node(d).type.name !== "orderedList") continue;
      const listPos = $from.before(d);
      if (seenLists.has(listPos)) continue;
      seenLists.add(listPos);
      const list = $from.node(d);
      let firstSelected = -1;
      let lastSelected = -1;
      let offset = listPos + 1;
      const itemOffsets: number[] = [];
      for (let i = 0; i < list.childCount; i++) {
        const item = list.child(i);
        itemOffsets.push(offset);
        const itemEnd = offset + item.nodeSize;
        if (itemEnd > $from.pos && offset < $to.pos) {
          if (firstSelected < 0) firstSelected = i;
          lastSelected = i;
        }
        offset = itemEnd;
      }
      if (firstSelected > 0 && lastSelected >= 0 && lastSelected + 1 < list.childCount) {
        const prevOffset = itemOffsets[firstSelected - 1];
        const nextOffset = itemOffsets[lastSelected + 1];
        if (prevOffset !== undefined && nextOffset !== undefined) {
          pairs.push({ beforePos: prevOffset + 2, afterPos: nextOffset + 2 });
        }
      }
    }
  }
  return pairs;
}

function enclosingOrderedList(
  doc: ProseMirrorNode,
  pos: number,
): { listPos: number; parentPos: number; node: ProseMirrorNode } | null {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  for (let d = $pos.depth; d >= 1; d--) {
    const node = $pos.node(d);
    if (node.type.name !== "orderedList") continue;
    return {
      listPos: $pos.before(d),
      parentPos: d === 1 ? -1 : $pos.before(d - 1),
      node,
    };
  }
  return null;
}

/**
 * Marks each trailing `orderedList` that was actually split from its earlier half with
 * `continues: true`, leaving intact lists (such as an outer list around a nested edit) untouched.
 */
export function continueSplitOrderedLists(
  tr: Transaction,
  pairs: readonly SplitOrderedPair[],
  mapFrom = 0,
): void {
  if (pairs.length === 0) return;
  const mapping = tr.mapping.slice(mapFrom);
  const marked = new Set<number>();
  for (const { beforePos, afterPos } of pairs) {
    const before = enclosingOrderedList(tr.doc, mapping.map(beforePos, 1));
    const after = enclosingOrderedList(tr.doc, mapping.map(afterPos, 1));
    if (!before || !after) continue;
    if (before.listPos === after.listPos || before.parentPos !== after.parentPos) continue;
    if (marked.has(after.listPos)) continue;
    if (after.node.attrs[CONTINUES_ATTRIBUTE] !== true) {
      tr.setNodeAttribute(after.listPos, CONTINUES_ATTRIBUTE, true);
      if (Number(after.node.attrs.start) !== 1) tr.setNodeAttribute(after.listPos, "start", 1);
      marked.add(after.listPos);
    }
  }
}

/**
 * Depth of the deepest `listItem` / `taskItem` that strictly contains every selected textblock
 * beneath its lead paragraph (`index > 0`), or 0 when the selection is top-level or mixed-depth.
 */
export function sharedNestedItemFloor(doc: ProseMirrorNode, selection: Selection): number {
  const allChains: number[][] = [];
  for (const { $from, $to } of selection.ranges) {
    doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
      if (!node.isTextblock) return true;
      const $at = doc.resolve(pos + 1);
      const itemPositions: number[] = [];
      for (let d = 1; d < $at.depth; d++) {
        const name = $at.node(d).type.name;
        if ((name === "listItem" || name === "taskItem") && $at.index(d) > 0) {
          itemPositions.push($at.before(d));
        }
      }
      allChains.push(itemPositions);
      return false;
    });
  }
  const first = allChains[0];
  if (!first || first.length === 0) return 0;
  let shared = first;
  for (let i = 1; i < allChains.length; i++) {
    const set = new Set(allChains[i]);
    shared = shared.filter((p) => set.has(p));
  }
  const deepest = shared[shared.length - 1];
  return deepest === undefined ? 0 : doc.resolve(deepest + 1).depth;
}

export function joinAdjacentLists(tr: Transaction, listName: "bulletList" | "orderedList"): void {
  const $from = tr.selection.$from;
  let listDepth = -1;
  for (let d = $from.depth; d >= 1; d--) {
    if ($from.node(d).type.name === listName) {
      listDepth = d;
      break;
    }
  }
  if (listDepth < 1) return;
  const parent = $from.node(listDepth - 1);
  const idx = $from.index(listDepth - 1);
  const afterPos = $from.after(listDepth);
  if (
    idx + 1 < parent.childCount &&
    parent.child(idx + 1).type.name === listName &&
    canJoin(tr.doc, afterPos)
  ) {
    tr.join(afterPos);
  }
  const $again = tr.selection.$from;
  if (listDepth <= $again.depth && $again.node(listDepth).type.name === listName) {
    const p2 = $again.node(listDepth - 1);
    const i2 = $again.index(listDepth - 1);
    const beforePos = $again.before(listDepth);
    if (i2 > 0 && p2.child(i2 - 1).type.name === listName && canJoin(tr.doc, beforePos)) {
      tr.join(beforePos);
    }
  }
}

import type { ChainedCommands, Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Selection, Transaction } from "@tiptap/pm/state";
import { liftTarget } from "@tiptap/pm/transform";
import { PROPOSAL_ATTRIBUTE } from "../../../core/api";
import { readProposalAttribute } from "../../../shared/proposals";
import { CONTINUES_ATTRIBUTE } from "./numberingMarkers";

/**
 * Records a position inside the first item strictly after `selection` in every `orderedList`
 * that has items both before and after the selected items, so splitting the list can mark the
 * trailing half with `continues: true` (matching Word: 1 A, • B, 2 C, 3 D).
 */
export function splitOrderedAfterPositions(selection: Selection): number[] {
  const afterPositions: number[] = [];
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
        const nextOffset = itemOffsets[lastSelected + 1];
        if (nextOffset !== undefined) afterPositions.push(nextOffset + 2);
      }
    }
  }
  return afterPositions;
}

/**
 * Marks each trailing `orderedList` split from an earlier sibling `orderedList` with
 * `continues: true`, using positions recorded before the split by `splitOrderedAfterPositions`.
 */
export function continueSplitOrderedLists(
  tr: Transaction,
  afterPositions: readonly number[],
  mapFrom = 0,
): void {
  if (afterPositions.length === 0) return;
  const mapping = tr.mapping.slice(mapFrom);
  const marked = new Set<number>();
  for (const rawPos of afterPositions) {
    const mapped = mapping.map(rawPos, 1);
    if (mapped < 0 || mapped > tr.doc.content.size) continue;
    const $pos = tr.doc.resolve(mapped);
    for (let d = $pos.depth; d >= 1; d--) {
      const node = $pos.node(d);
      if (node.type.name !== "orderedList") continue;
      const listPos = $pos.before(d);
      if (marked.has(listPos)) break;
      const parent = $pos.node(d - 1);
      const idx = $pos.index(d - 1);
      let hasEarlierOrdered = false;
      for (let i = idx - 1; i >= 0; i--) {
        if (parent.child(i).type.name === "orderedList") {
          hasEarlierOrdered = true;
          break;
        }
      }
      if (hasEarlierOrdered && node.attrs[CONTINUES_ATTRIBUTE] !== true) {
        tr.setNodeAttribute(listPos, CONTINUES_ATTRIBUTE, true);
        if (Number(node.attrs.start) !== 1) tr.setNodeAttribute(listPos, "start", 1);
        marked.add(listPos);
      }
      break;
    }
  }
}

const TURN_WRAPPERS: ReadonlySet<string> = new Set([
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
]);

/** True when every textblock and leaf block in `node` (at `nodePos`) belongs to proposal `id`. */
function wholeNodeOwnedBy(
  node: ProseMirrorNode,
  nodePos: number,
  id: string,
  owned: ReadonlyMap<number, { id: string; proposal: unknown }>,
): boolean {
  if (node.isTextblock) {
    return (
      readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE])?.id === id ||
      owned.get(nodePos)?.id === id
    );
  }
  let ok = true;
  let hasContent = false;
  node.descendants((child, relPos) => {
    if (!ok) return false;
    const childPos = nodePos + 1 + relPos;
    const own = readProposalAttribute(child.attrs[PROPOSAL_ATTRIBUTE]);
    if (own) {
      hasContent = true;
      if (own.id !== id) ok = false;
      return false;
    }
    if (child.isTextblock || (child.isLeaf && child.isBlock)) {
      hasContent = true;
      if (owned.get(childPos)?.id !== id) ok = false;
      return false;
    }
    return true;
  });
  return ok && hasContent;
}

/**
 * Lifts every selected textblock out of lists (including nested lists) and quotes bottom-up,
 * then turns them into plain paragraphs. Lifting deepest-last avoids Tiptap's `clearNodes()`
 * crash when a selected `listItem` holds a nested list.
 */
function resetBlocksToParagraphs(tr: Transaction, keepOuterLists = false): boolean {
  const liftedOnce = new Set<number>();
  for (let guard = 0; guard < 64; guard++) {
    let pick: { pos: number; depth: number } | null = null;
    for (const { $from, $to } of tr.selection.ranges) {
      tr.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
        if (!node.isTextblock) return true;
        if (keepOuterLists && liftedOnce.has(pos)) return false;
        const $at = tr.doc.resolve(pos + 1);
        let inWrapper = false;
        for (let d = $at.depth - 1; d >= 1; d--) {
          const name = $at.node(d).type.name;
          if (TURN_WRAPPERS.has(name)) {
            inWrapper = true;
            break;
          }
          if (name === "tableCell" || name === "tableHeader") break;
        }
        if (!inWrapper) return false;
        const range = $at.blockRange();
        if (!range || liftTarget(range) === null) return false;
        if (!pick || $at.depth > pick.depth || ($at.depth === pick.depth && pos > pick.pos)) {
          pick = { pos, depth: $at.depth };
        }
        return false;
      });
    }
    if (!pick) break;
    const chosen: { pos: number; depth: number } = pick;
    const range = tr.doc.resolve(chosen.pos + 1).blockRange();
    if (!range) break;
    const target = liftTarget(range);
    if (target === null) break;
    const stepFrom = tr.steps.length;
    tr.lift(range, target);
    if (keepOuterLists) {
      const mapping = tr.mapping.slice(stepFrom);
      const next = new Set<number>();
      for (const prev of liftedOnce) next.add(mapping.map(prev, 1));
      const $mapped = tr.doc.resolve(mapping.map(chosen.pos + 1, 1));
      next.add($mapped.before());
      liftedOnce.clear();
      for (const p of next) liftedOnce.add(p);
    }
  }
  const paragraph = tr.doc.type.schema.nodes.paragraph;
  if (paragraph) {
    for (const { $from, $to } of tr.selection.ranges) {
      tr.setBlockType($from.pos, $to.pos, paragraph);
    }
  }
  return true;
}

/**
 * Lifts the selection out of lists and quotes first, then applies `apply`, preserving any block
 * `PROPOSAL_ATTRIBUTE` that lifting or `setBlockType()` would otherwise drop, placed on
 * the highest node whose whole content belongs to that change and that may carry it.
 */
export function turnBlocks(
  editor: Editor,
  apply: (chain: ChainedCommands) => ChainedCommands = (chain) => chain,
  options?: { keepOuterLists?: boolean },
): boolean {
  const saved: { inside: number; id: string; proposal: unknown }[] = [];
  const seen = new Set<number>();
  for (const { $from, $to } of editor.state.selection.ranges) {
    editor.state.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
      if (!node.isTextblock || seen.has(pos)) return !node.isTextblock;
      seen.add(pos);
      const own = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
      if (own) {
        saved.push({ inside: pos + 1, id: own.id, proposal: node.attrs[PROPOSAL_ATTRIBUTE] });
        return false;
      }
      const $at = editor.state.doc.resolve(pos + 1);
      for (let d = $at.depth - 1; d >= 1; d--) {
        const parentNode = $at.node(d);
        const parentAttr = parentNode.attrs[PROPOSAL_ATTRIBUTE];
        const parentProp = readProposalAttribute(parentAttr);
        if (parentProp) {
          const parentPos = $at.before(d);
          // Snapshot every textblock owned by this ancestor in case a list command retypes the
          // ancestor itself and drops its attribute on sibling items outside the selection.
          parentNode.descendants((child, relPos) => {
            if (!child.isTextblock) return true;
            const childPos = parentPos + 1 + relPos;
            if (seen.has(childPos)) return false;
            seen.add(childPos);
            saved.push({ inside: childPos + 1, id: parentProp.id, proposal: parentAttr });
            return false;
          });
          saved.push({ inside: pos + 1, id: parentProp.id, proposal: parentAttr });
          break;
        }
      }
      return false;
    });
  }
  const splitAfter = splitOrderedAfterPositions(editor.state.selection);
  const chain = apply(
    editor
      .chain()
      .focus()
      .command(({ tr }) => resetBlocksToParagraphs(tr, options?.keepOuterLists === true)),
  ).command(({ tr }) => {
    continueSplitOrderedLists(tr, splitAfter);
    return true;
  });
  if (saved.length === 0) return chain.run();
  return chain
    .command(({ tr }) => {
      const owned = new Map<number, { id: string; proposal: unknown }>();
      const entries: { pos: number; id: string; proposal: unknown }[] = [];
      for (const item of saved) {
        const mapped = tr.mapping.map(item.inside, 1);
        if (mapped < 0 || mapped > tr.doc.content.size) continue;
        const $m = tr.doc.resolve(mapped);
        if (!$m.parent.isTextblock) continue;
        let alreadyCovered = false;
        for (let d = $m.depth; d >= 1; d--) {
          if (readProposalAttribute($m.node(d).attrs[PROPOSAL_ATTRIBUTE])) {
            alreadyCovered = true;
            break;
          }
        }
        if (alreadyCovered) continue;
        const tbPos = $m.before();
        if (owned.has(tbPos)) continue;
        owned.set(tbPos, { id: item.id, proposal: item.proposal });
        entries.push({ pos: tbPos, id: item.id, proposal: item.proposal });
      }
      const targets = new Map<number, { id: string; proposal: unknown }>();
      for (const { pos, id, proposal } of entries) {
        const $m = tr.doc.resolve(pos + 1);
        let bestPos: number | null = null;
        for (let d = $m.depth; d >= 1; d--) {
          const ancestor = $m.node(d);
          const ancestorPos = $m.before(d);
          if (!(PROPOSAL_ATTRIBUTE in ancestor.attrs)) break;
          if (!wholeNodeOwnedBy(ancestor, ancestorPos, id, owned)) break;
          bestPos = ancestorPos;
        }
        if (bestPos !== null && !targets.has(bestPos)) {
          targets.set(bestPos, { id, proposal });
        }
      }
      for (const [targetPos, { id, proposal }] of targets) {
        const targetNode = tr.doc.nodeAt(targetPos);
        if (!targetNode) continue;
        const redundant: number[] = [];
        targetNode.descendants((child, relPos) => {
          const own = readProposalAttribute(child.attrs[PROPOSAL_ATTRIBUTE]);
          if (own?.id === id) {
            redundant.push(targetPos + 1 + relPos);
            return false;
          }
          return !child.isTextblock;
        });
        for (const childPos of redundant) {
          tr.setNodeAttribute(childPos, PROPOSAL_ATTRIBUTE, null);
        }
        tr.setNodeAttribute(targetPos, PROPOSAL_ATTRIBUTE, proposal);
      }
      return true;
    })
    .run();
}

import type { ChainedCommands, Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { liftTarget } from "@tiptap/pm/transform";
import { PROPOSAL_ATTRIBUTE } from "../../../core/api";
import { readProposalAttribute } from "../../../shared/proposals";
import {
  continueSplitOrderedLists,
  joinAdjacentLists,
  sharedNestedItemFloor,
  splitOrderedAfterPositions,
} from "./turnListHelpers";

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
 * Lifts every selected textblock out of lists (including nested lists) and quotes strictly deeper
 * than `floorDepth` bottom-up, then turns them into plain paragraphs.
 */
function resetBlocksToParagraphs(tr: Transaction, floorDepth = 0): boolean {
  for (let guard = 0; guard < 64; guard++) {
    let pick: { pos: number; depth: number } | null = null;
    for (const { $from, $to } of tr.selection.ranges) {
      tr.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
        if (!node.isTextblock) return true;
        const $at = tr.doc.resolve(pos + 1);
        let inWrapper = false;
        for (let d = $at.depth - 1; d > floorDepth; d--) {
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
    if (target === null || target < floorDepth) break;
    tr.lift(range, target);
  }
  const paragraph = tr.doc.type.schema.nodes.paragraph;
  if (paragraph) {
    for (const { $from, $to } of tr.selection.ranges) {
      tr.setBlockType($from.pos, $to.pos, paragraph);
    }
  }
  return true;
}

/** Turns the selection into a bulleted or numbered list, keeping nested selections inside their outer list item. */
export function turnIntoList(editor: Editor, listName: "bulletList" | "orderedList"): boolean {
  const floorDepth = sharedNestedItemFloor(editor.state.doc, editor.state.selection);
  if (floorDepth === 0) {
    return turnBlocks(editor, (chain) =>
      listName === "bulletList" ? chain.toggleBulletList() : chain.toggleOrderedList(),
    );
  }
  return turnBlocks(
    editor,
    (chain) =>
      chain
        .command(({ tr, commands }) => {
          const $from = tr.selection.$from;
          const targetType = tr.doc.type.schema.nodes[listName];
          if (!targetType) return false;
          for (let d = $from.depth; d > floorDepth; d--) {
            const listNode = $from.node(d);
            const name = listNode.type.name;
            if (name === "bulletList" || name === "orderedList" || name === "taskList") {
              if (name === listName) return true;
              const listPos = $from.before(d);
              if (name === "taskList") {
                const listItemType = tr.doc.type.schema.nodes.listItem;
                if (!listItemType) return false;
                const items: ProseMirrorNode[] = [];
                listNode.forEach((child) => {
                  items.push(
                    child.type.name === "taskItem"
                      ? listItemType.create(null, child.content)
                      : child,
                  );
                });
                const selFrom = tr.selection.from;
                const selTo = tr.selection.to;
                tr.replaceWith(
                  listPos,
                  listPos + listNode.nodeSize,
                  targetType.create(null, items),
                );
                const maxPos = tr.doc.content.size;
                tr.setSelection(
                  TextSelection.create(tr.doc, Math.min(selFrom, maxPos), Math.min(selTo, maxPos)),
                );
              } else {
                tr.setNodeMarkup(listPos, targetType);
              }
              return true;
            }
          }
          return commands.wrapInList(listName);
        })
        .command(({ tr }) => {
          joinAdjacentLists(tr, listName);
          return true;
        }),
    { floorDepth },
  );
}

/**
 * Lifts the selection out of lists and quotes first, then applies `apply`, preserving any block
 * `PROPOSAL_ATTRIBUTE` that lifting or `setBlockType()` would otherwise drop, placed on
 * the highest node whose whole content belongs to that change and that may carry it.
 */
export function turnBlocks(
  editor: Editor,
  apply: (chain: ChainedCommands) => ChainedCommands = (chain) => chain,
  options?: { floorDepth?: number },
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
  const floorDepth = options?.floorDepth ?? 0;
  const chain = apply(
    editor
      .chain()
      .focus()
      .command(({ tr }) => resetBlocksToParagraphs(tr, floorDepth)),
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

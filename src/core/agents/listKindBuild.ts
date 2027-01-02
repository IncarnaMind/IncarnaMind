/**
 * Builds replacement `NodeJSON` list runs for `planListKindChanges`, keeping original paragraph
 * and citing IDs, User ownership (`KEPT_USER_MARK`), nested lists, custom start numbers, and
 * `continues: true` on split ordered lists.
 */
import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { LISTS } from "../../shared/emptiedLists";
import { readProposalAttribute } from "../../shared/proposals";
import { nodeOf } from "../answers/blocks";
import { BLOCK_ID_ATTRIBUTE, GENERATED_MARK, KEPT_USER_MARK, PROPOSAL_ATTRIBUTE } from "../api";
import { isTicked } from "../proposals/blockKinds";
import { acceptedNode } from "./checklistChanges";
import {
  type ListItemChange,
  type ListType,
  markdownForItem,
  wordsAfterMarker,
} from "./listKindChanges";
import { type BuiltEntry, groupListEntries } from "./listKindGroup";

const PRESERVED_PARA_ATTRS = [BLOCK_ID_ATTRIBUTE, "wordLook", "paragraphFormat"] as const;

export const isDeletedHere = (el: Y.XmlElement, request: string): boolean => {
  const proposal = readProposalAttribute(el.getAttribute(PROPOSAL_ATTRIBUTE));
  return proposal?.kind === "delete" && proposal.request === request;
};

/**
 * Copies `node`, keeping paragraph/citing IDs (stripping list wrapper IDs when `stripListId`)
 * and tagging non-AI text runs with `KEPT_USER_MARK` so Accept leaves User words unmarked.
 */
export function copyKeepingUser(node: NodeJSON, stripListId: boolean): NodeJSON {
  if (node.type === "text") {
    const marks = node.marks ?? [];
    const hasOrigin = marks.some((m) => m.type === GENERATED_MARK || m.type === KEPT_USER_MARK);
    return hasOrigin
      ? { ...node, marks: marks.map((m) => ({ ...m })) }
      : { ...node, marks: [...marks.map((m) => ({ ...m })), { type: KEPT_USER_MARK }] };
  }
  const dropId = stripListId && LISTS.has(node.type);
  const attrs = node.attrs
    ? Object.fromEntries(
        Object.entries(node.attrs).filter(
          ([key]) => key !== PROPOSAL_ATTRIBUTE && !(dropId && key === BLOCK_ID_ATTRIBUTE),
        ),
      )
    : undefined;
  return {
    ...node,
    ...(attrs && Object.keys(attrs).length > 0 ? { attrs } : {}),
    ...(node.content
      ? { content: node.content.map((child) => copyKeepingUser(child, false)) }
      : {}),
  };
}

function cleanListAttrs(attrs: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!attrs) return {};
  return Object.fromEntries(
    Object.entries(attrs).filter(
      ([key, value]) =>
        key !== BLOCK_ID_ATTRIBUTE && key !== PROPOSAL_ATTRIBUTE && value !== undefined,
    ),
  );
}

function withPreservedParaAttrs(node: NodeJSON, was: NodeJSON | undefined): NodeJSON {
  if (!was || node.type !== was.type) return node;
  const kept: Record<string, unknown> = {};
  for (const key of PRESERVED_PARA_ATTRS) {
    const val = was.attrs?.[key];
    if (val !== undefined && val !== null) kept[key] = val;
  }
  if (Object.keys(kept).length === 0) return node;
  return { ...node, attrs: { ...kept, ...node.attrs } };
}

export function parsedItemsFrom(
  targetList: ListType,
  checked: boolean | undefined,
  wasLead: NodeJSON | undefined,
  sameWords: boolean,
  made: readonly NodeJSON[],
  held: readonly NodeJSON[],
): NodeJSON[] {
  const itemType = targetList === "taskList" ? "taskItem" : "listItem";
  const itemAttrs = targetList === "taskList" ? { checked: checked === true } : undefined;
  if (sameWords && wasLead) {
    return [
      {
        type: itemType,
        ...(itemAttrs ? { attrs: itemAttrs } : {}),
        content: [copyKeepingUser(wasLead, false), ...held],
      },
    ];
  }
  const collected: NodeJSON[] = [];
  for (const node of made) {
    if (node.type === targetList) {
      collected.push(...(node.content ?? []));
    } else {
      const last = collected.at(-1);
      if (last) {
        collected[collected.length - 1] = {
          ...last,
          content: [...(last.content ?? []), node],
        };
      }
    }
  }
  const [first, ...more] = collected;
  if (!first) return [];
  const firstContent = [...(first.content ?? [])];
  if (firstContent[0]) firstContent[0] = withPreservedParaAttrs(firstContent[0], wasLead);
  return [
    {
      ...first,
      type: itemType,
      ...(itemAttrs ? { attrs: { ...first.attrs, ...itemAttrs } } : {}),
      content: [...firstContent, ...held],
    },
    ...more,
  ];
}

export interface BuildListContext {
  readonly byList: ReadonlyMap<Y.XmlElement, readonly ListItemChange[]>;
  readonly allByItem: ReadonlyMap<Y.XmlElement, ListItemChange>;
  readonly activeLists: ReadonlySet<Y.XmlElement>;
  readonly removedItems: ReadonlySet<Y.XmlElement>;
  readonly addsByItem: ReadonlyMap<Y.XmlElement, number>;
}

const spliceAdded = (
  entries: BuiltEntry[],
  nodes: readonly NodeJSON[] | undefined,
  origType: ListType,
  nextOrigNum: number,
) => {
  if (!nodes || nodes.length === 0) return;
  for (const node of nodes) {
    if (!LISTS.has(node.type) || !node.content?.length) continue;
    const rawStart = node.type === "orderedList" ? Number(node.attrs?.start) : Number.NaN;
    const continuesOld =
      origType === "orderedList" &&
      entries.at(-1)?.targetList === "orderedList" &&
      rawStart === nextOrigNum;
    const writtenNumber =
      !continuesOld && Number.isInteger(rawStart) && rawStart > 1 ? rawStart : undefined;
    entries.push({
      targetList: node.type as ListType,
      untouched: false,
      ...(writtenNumber !== undefined ? { writtenNumber } : {}),
      items: node.content,
    });
  }
};

/** Recursively rebuilds `listEl` and any nested active lists directly from the live Yjs tree. */
export function buildRebuiltList(
  listEl: Y.XmlElement,
  request: string,
  make: (item: ListItemChange) => readonly NodeJSON[],
  ctx: BuildListContext,
  addedAfter?: (at: number) => readonly NodeJSON[] | undefined,
): NodeJSON[] {
  const origType = listEl.nodeName as ListType;
  const origAttrs = cleanListAttrs(nodeOf(listEl).attrs);
  const origStart = origType === "orderedList" ? Math.max(1, Number(origAttrs.start) || 1) : 1;
  const entries: BuiltEntry[] = [];
  const childElements = listEl
    .toArray()
    .filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);

  let origItemIndex = 0;
  for (const itemEl of childElements) {
    if (isDeletedHere(itemEl, request)) continue;
    const itemIndex = origItemIndex++;
    const itemChildren = itemEl
      .toArray()
      .filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);
    const held: NodeJSON[] = [];
    for (let c = 1; c < itemChildren.length; c++) {
      const subEl = itemChildren[c] as Y.XmlElement;
      if (isDeletedHere(subEl, request)) continue;
      if (ctx.activeLists.has(subEl)) {
        held.push(...buildRebuiltList(subEl, request, make, ctx, addedAfter));
      } else {
        held.push(copyKeepingUser(acceptedNode(subEl, request), false));
      }
    }

    const addAt = ctx.addsByItem.get(itemEl);
    const leadEl = itemChildren[0];
    if (ctx.removedItems.has(itemEl) || (leadEl && isDeletedHere(leadEl, request))) {
      for (const child of held) {
        if (LISTS.has(child.type) && child.content?.length) {
          entries.push({
            targetList: child.type as ListType,
            untouched: true,
            items: child.content,
          });
        } else {
          entries.push({
            targetList: origType,
            untouched: true,
            items: [{ type: origType === "taskList" ? "taskItem" : "listItem", content: [child] }],
          });
        }
      }
      if (addAt !== undefined) {
        spliceAdded(entries, addedAfter?.(addAt), origType, origStart + itemIndex + 1);
      }
      continue;
    }

    if (!leadEl) throw new Error("List item has no lead element during list rebuild.");
    const wasLead = acceptedNode(leadEl, request);
    const change = ctx.allByItem.get(itemEl);
    if (!change) {
      const itemAttrs = cleanListAttrs(nodeOf(itemEl).attrs);
      const copiedItem: NodeJSON = {
        type: origType === "taskList" ? "taskItem" : "listItem",
        ...(Object.keys(itemAttrs).length > 0 ? { attrs: itemAttrs } : {}),
        content: [copyKeepingUser(wasLead, false), ...held],
      };
      entries.push({ targetList: origType, untouched: true, items: [copiedItem] });
      if (addAt !== undefined) {
        spliceAdded(entries, addedAfter?.(addAt), origType, origStart + itemIndex + 1);
      }
      continue;
    }

    const listItems = ctx.byList.get(listEl) ?? [];
    const keepTask =
      origType === "taskList" &&
      change.targetList === "bulletList" &&
      !change.sameWords &&
      !(
        listItems.length === listEl.length &&
        listItems.every((it) => it.targetList === "bulletList")
      );
    const effectiveTarget: ListType = keepTask ? "taskList" : change.targetList;
    const effectiveChecked = keepTask ? isTicked(itemEl) : change.checked;
    const effectiveChange: ListItemChange = keepTask
      ? {
          ...change,
          targetList: "taskList",
          checked: effectiveChecked,
          markdown: markdownForItem(
            "taskList",
            effectiveChecked,
            undefined,
            wordsAfterMarker(change.markdown),
          ),
        }
      : change;
    const made = effectiveChange.sameWords ? [] : make(effectiveChange);
    const builtItems = parsedItemsFrom(
      effectiveTarget,
      effectiveChecked,
      wasLead,
      effectiveChange.sameWords,
      made,
      held,
    );
    if (builtItems.length > 0) {
      entries.push({
        targetList: effectiveTarget,
        untouched: false,
        writtenNumber: effectiveChange.writtenNumber,
        items: builtItems,
      });
    }
    if (addAt !== undefined) {
      spliceAdded(entries, addedAfter?.(addAt), origType, origStart + itemIndex + 1);
    }
  }

  return groupListEntries(entries, origType, origAttrs);
}

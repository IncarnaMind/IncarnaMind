/**
 * Plans list kind conversions (`bulletList` ↔ `orderedList` ↔ `taskList`), tick changes, partial
 * list splits, and explicit start-number rewrites for `propose_changes`.
 */
import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { LIST_ITEMS, LISTS } from "../../shared/emptiedLists";
import { isTicked, kindOf, readBlockMarker, taskOf } from "../proposals/blockKinds";
import { acceptedNode } from "./checklistChanges";
import { buildRebuiltList, copyKeepingUser, isDeletedHere, parsedItemsFrom } from "./listKindBuild";

export type ListType = "bulletList" | "orderedList" | "taskList";

export const wordsAfterMarker = (text: string): string =>
  text.slice(readBlockMarker(text)?.length ?? 0);

export const markdownForItem = (
  targetList: ListType,
  checked: boolean | undefined,
  writtenNumber: number | undefined,
  body: string,
): string => {
  if (targetList === "taskList") return `${checked ? "- [x] " : "- [ ] "}${body}`;
  if (targetList === "orderedList") return `${writtenNumber ?? 1}. ${body}`;
  return `- ${body}`;
};

export interface ListRewriteInput {
  readonly paragraph: Y.XmlElement;
  readonly at: number;
  readonly name: string;
  readonly shownText: string;
  readonly text: string;
}

export interface ListItemChange {
  readonly paragraph: Y.XmlElement;
  readonly item: Y.XmlElement;
  readonly list: Y.XmlElement;
  readonly at: number;
  readonly name: string;
  readonly markdown: string;
  readonly targetList: ListType;
  readonly checked?: boolean;
  readonly writtenNumber?: number;
  readonly sameWords: boolean;
  readonly convertsKind: boolean;
}

export interface RebuiltListTarget {
  readonly target: Y.XmlElement;
  nodes(
    request: string,
    make: (item: ListItemChange) => readonly NodeJSON[],
    addedAfter?: (at: number) => readonly NodeJSON[] | undefined,
  ): NodeJSON[];
}

export interface ListKindPlan {
  readonly claimedAt: ReadonlySet<number>;
  readonly addAts: ReadonlySet<number>;
  readonly heldAt?: number;
  readonly targets: readonly RebuiltListTarget[];
}

export const listItemOf = (paragraph: Y.XmlElement): Y.XmlElement | null => {
  const item = paragraph.parent;
  return item instanceof Y.XmlElement && LIST_ITEMS.has(item.nodeName) && item.get(0) === paragraph
    ? item
    : null;
};

const listOfItem = (item: Y.XmlElement): Y.XmlElement | null =>
  item.parent instanceof Y.XmlElement && LISTS.has(item.parent.nodeName) ? item.parent : null;

const depthOf = (element: Y.XmlElement): number => {
  let depth = 0;
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) depth += 1;
  return depth;
};

const hasAncestorIn = (element: Y.XmlElement, set: ReadonlySet<Y.XmlElement>): boolean => {
  for (let at: unknown = element.parent; at instanceof Y.XmlElement; at = at.parent) {
    if (set.has(at)) return true;
  }
  return false;
};

const listTypeOfKind = (kind: string): ListType | null =>
  kind === "bullet"
    ? "bulletList"
    : kind === "numbered"
      ? "orderedList"
      : kind === "task" || kind === "task:done"
        ? "taskList"
        : null;

function orderedStartChanged(list: Y.XmlElement, items: readonly ListItemChange[]): boolean {
  if (list.nodeName !== "orderedList" || items.length !== list.length || items.length === 0) {
    return false;
  }
  const sorted = [...items].sort((a, b) => a.at - b.at);
  const firstNum = sorted[0]?.writtenNumber;
  if (firstNum === undefined) return false;
  const currentStart = Math.max(1, Number(list.getAttribute("start")) || 1);
  if (firstNum === currentStart) return false;
  if (sorted.length > 1 && sorted.every((it) => it.writtenNumber === 1)) return false;
  return true;
}

const markAncestorLists = (start: Y.XmlElement, active: Set<Y.XmlElement>) => {
  for (let at: unknown = start; at instanceof Y.XmlElement; at = at.parent) {
    if (LISTS.has(at.nodeName)) active.add(at);
  }
};

/**
 * Plans all list kind conversions, checklist tick changes, partial list splits, and nested list
 * conversions in one `propose_changes` call, folding inner list conversions, sibling edits, and
 * list-anchored additions inside rebuilt lists so no two proposals ever overlap on the same tree.
 */
export function planListKindChanges(
  rewrites: readonly ListRewriteInput[],
  removedParagraphs: readonly { paragraph: Y.XmlElement; at: number }[],
  addedAfterParagraphs: readonly { paragraph: Y.XmlElement; at: number }[] = [],
  hasOtherProposal?: (element: Y.XmlElement) => boolean,
): ListKindPlan {
  const byList = new Map<Y.XmlElement, ListItemChange[]>();
  const allByItem = new Map<Y.XmlElement, ListItemChange>();

  for (const input of rewrites) {
    const item = listItemOf(input.paragraph);
    const list = item && listOfItem(item);
    if (!item || !list) continue;
    const written = input.text.trimStart();
    const marker = readBlockMarker(written);
    const origList = list.nodeName as ListType;
    const writtenList = marker ? listTypeOfKind(marker.kind) : null;
    const targetList = writtenList ?? origList;
    const task = taskOf(input.paragraph);
    const checked =
      targetList === "taskList"
        ? marker?.kind === "task:done"
          ? true
          : marker?.kind === "task"
            ? false
            : task
              ? isTicked(task)
              : false
        : undefined;
    const numMatch = marker?.kind === "numbered" ? /^(\d+)[.)][ \t]/.exec(written) : null;
    const writtenNumber = numMatch ? Number(numMatch[1]) : undefined;
    const body = wordsAfterMarker(written);
    const sameWords =
      !body.includes("\n") && body.trim() === wordsAfterMarker(input.shownText).trim();
    const origKind = kindOf(input.paragraph);
    const tickChanged =
      origList === "taskList" &&
      targetList === "taskList" &&
      (marker?.kind === "task" || marker?.kind === "task:done") &&
      (marker.kind === "task:done") !== (origKind === "task:done");
    const kindChanged = writtenList !== null && writtenList !== origList;
    const change: ListItemChange = {
      paragraph: input.paragraph,
      item,
      list,
      at: input.at,
      name: input.name,
      markdown: markdownForItem(targetList, checked, writtenNumber, body),
      targetList,
      ...(checked !== undefined ? { checked } : {}),
      ...(writtenNumber !== undefined ? { writtenNumber } : {}),
      sameWords,
      convertsKind: kindChanged || tickChanged,
    };
    byList.set(list, [...(byList.get(list) ?? []), change]);
    allByItem.set(item, change);
  }

  const rebuiltLists = new Set<Y.XmlElement>();
  const tickOnlyItems = new Map<Y.XmlElement, ListItemChange>();

  for (const [list, items] of byList) {
    const origList = list.nodeName as ListType;
    if (origList === "taskList") {
      const toOrdered = items.some((it) => it.targetList === "orderedList");
      const allToBullets =
        items.length === list.length && items.every((it) => it.targetList === "bulletList");
      const sameWordBullet = items.some((it) => it.targetList === "bulletList" && it.sameWords);
      if (toOrdered || allToBullets || sameWordBullet) {
        rebuiltLists.add(list);
      } else {
        for (const it of items) {
          if (it.targetList === "taskList" && it.convertsKind) tickOnlyItems.set(it.item, it);
        }
      }
      continue;
    }
    const anyOtherKind = items.some((it) => it.targetList !== origList);
    if (anyOtherKind || orderedStartChanged(list, items)) rebuiltLists.add(list);
  }

  if (rebuiltLists.size === 0 && tickOnlyItems.size === 0) {
    return { claimedAt: new Set(), addAts: new Set(), targets: [] };
  }

  const topLists = [...rebuiltLists]
    .filter((list) => !hasAncestorIn(list, rebuiltLists))
    .sort((a, b) => depthOf(b) - depthOf(a));

  if (hasOtherProposal) {
    for (const list of topLists) {
      if (!hasOtherProposal(list)) continue;
      const first = [...allByItem.values()].find(
        (ch) => ch.list === list || hasAncestorIn(ch.list, new Set([list])),
      );
      if (first) return { claimedAt: new Set(), addAts: new Set(), heldAt: first.at, targets: [] };
    }
  }

  const claimedAt = new Set<number>();
  const removedItems = new Set<Y.XmlElement>();
  const addsByItem = new Map<Y.XmlElement, number>();
  const addAts = new Set<number>();
  const activeLists = new Set<Y.XmlElement>(rebuiltLists);

  for (const list of rebuiltLists) markAncestorLists(list, activeLists);
  for (const [item, change] of allByItem) {
    if (
      rebuiltLists.has(change.list) ||
      hasAncestorIn(change.list, rebuiltLists) ||
      tickOnlyItems.has(item)
    ) {
      claimedAt.add(change.at);
      markAncestorLists(change.list, activeLists);
    }
  }
  for (const rem of removedParagraphs) {
    const item = listItemOf(rem.paragraph);
    const list = item && listOfItem(item);
    if (item && list && (rebuiltLists.has(list) || hasAncestorIn(list, rebuiltLists))) {
      removedItems.add(item);
      claimedAt.add(rem.at);
      markAncestorLists(list, activeLists);
    }
  }
  for (const add of addedAfterParagraphs) {
    const item = listItemOf(add.paragraph);
    const list = item && listOfItem(item);
    if (item && list && (rebuiltLists.has(list) || hasAncestorIn(list, rebuiltLists))) {
      addsByItem.set(item, add.at);
      addAts.add(add.at);
      markAncestorLists(list, activeLists);
    }
  }

  const ctx = { byList, allByItem, activeLists, removedItems, addsByItem };
  const targets: RebuiltListTarget[] = topLists.map((list) => ({
    target: list,
    nodes: (request, make, addedAfter) => buildRebuiltList(list, request, make, ctx, addedAfter),
  }));

  for (const it of [...tickOnlyItems.values()]
    .filter((entry) => !rebuiltLists.has(entry.list) && !hasAncestorIn(entry.list, rebuiltLists))
    .sort((a, b) => depthOf(b.item) - depthOf(a.item))) {
    if (hasOtherProposal?.(it.item)) {
      return { claimedAt: new Set(), addAts: new Set(), heldAt: it.at, targets: [] };
    }
    targets.push({
      target: it.item,
      nodes: (request, make) => {
        const children = it.item
          .toArray()
          .filter(
            (child): child is Y.XmlElement =>
              child instanceof Y.XmlElement && !isDeletedHere(child, request),
          );
        const [leadEl, ...rest] = children;
        const wasLead = leadEl ? acceptedNode(leadEl, request) : undefined;
        const held = rest.map((child) => copyKeepingUser(acceptedNode(child, request), false));
        const made = it.sameWords ? [] : make(it);
        return parsedItemsFrom("taskList", it.checked, wasLead, it.sameWords, made, held);
      },
    });
  }

  return { claimedAt, addAts, targets };
}

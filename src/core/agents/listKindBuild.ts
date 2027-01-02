/**
 * Builds replacement `NodeJSON` list runs for `planListKindChanges`, keeping original paragraph
 * and citing IDs, User ownership (`KEPT_USER_MARK`), nested lists, custom start numbers, and
 * `continues: true` on split ordered lists.
 */
import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { LISTS } from "../../shared/emptiedLists";
import { BLOCK_ID_ATTRIBUTE, GENERATED_MARK, KEPT_USER_MARK, PROPOSAL_ATTRIBUTE } from "../api";
import { isTicked } from "../proposals/blockKinds";
import {
  type ListItemChange,
  type ListType,
  markdownForItem,
  wordsAfterMarker,
} from "./listKindChanges";

const CONTINUES_ATTRIBUTE = "continues";
const PRESERVED_PARA_ATTRS = [BLOCK_ID_ATTRIBUTE, "wordLook", "paragraphFormat"] as const;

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
  was: NodeJSON | undefined,
  sameWords: boolean,
  made: readonly NodeJSON[],
  held: readonly NodeJSON[],
): NodeJSON[] {
  const itemType = targetList === "taskList" ? "taskItem" : "listItem";
  const itemAttrs = targetList === "taskList" ? { checked: checked === true } : undefined;
  const [wasLead] = was?.content ?? [];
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

interface BuiltEntry {
  readonly targetList: ListType;
  readonly untouched: boolean;
  readonly writtenNumber?: number;
  readonly items: readonly NodeJSON[];
}

export interface BuildListContext {
  readonly byList: ReadonlyMap<Y.XmlElement, readonly ListItemChange[]>;
  readonly allByItem: ReadonlyMap<Y.XmlElement, ListItemChange>;
  readonly activeLists: ReadonlySet<Y.XmlElement>;
  readonly removedItems: ReadonlySet<Y.XmlElement>;
  readonly addsByItem: ReadonlyMap<Y.XmlElement, number>;
}

const spliceAdded = (entries: BuiltEntry[], nodes: readonly NodeJSON[] | undefined) => {
  if (!nodes || nodes.length === 0) return;
  for (const node of nodes) {
    if (!LISTS.has(node.type) || !node.content?.length) continue;
    entries.push({ targetList: node.type as ListType, untouched: false, items: node.content });
  }
};

/** Recursively rebuilds `listEl` and any nested active lists into grouped `NodeJSON` list runs. */
export function buildRebuiltList(
  listEl: Y.XmlElement,
  wasList: NodeJSON,
  make: (item: ListItemChange) => readonly NodeJSON[],
  ctx: BuildListContext,
  addedAfter?: (at: number) => readonly NodeJSON[] | undefined,
): NodeJSON[] {
  const origType = listEl.nodeName as ListType;
  const origAttrs = cleanListAttrs(wasList.attrs);
  const entries: BuiltEntry[] = [];
  const childElements = listEl
    .toArray()
    .filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);

  for (let i = 0; i < childElements.length; i++) {
    const itemEl = childElements[i] as Y.XmlElement;
    const wasItem = wasList.content?.[i];
    const itemChildren = itemEl
      .toArray()
      .filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);
    const held: NodeJSON[] = [];
    for (let c = 1; c < itemChildren.length; c++) {
      const subEl = itemChildren[c] as Y.XmlElement;
      const wasSub = wasItem?.content?.[c];
      if (!wasSub) continue;
      if (ctx.activeLists.has(subEl)) {
        held.push(...buildRebuiltList(subEl, wasSub, make, ctx, addedAfter));
      } else {
        held.push(copyKeepingUser(wasSub, false));
      }
    }

    const addAt = ctx.addsByItem.get(itemEl);
    if (ctx.removedItems.has(itemEl)) {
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
      if (addAt !== undefined) spliceAdded(entries, addedAfter?.(addAt));
      continue;
    }

    const change = ctx.allByItem.get(itemEl);
    if (!change) {
      const [wasLead] = wasItem?.content ?? [];
      const copiedItem: NodeJSON = {
        ...(wasItem ?? { type: origType === "taskList" ? "taskItem" : "listItem" }),
        attrs: wasItem?.attrs ? cleanListAttrs(wasItem.attrs) : undefined,
        content: [...(wasLead ? [copyKeepingUser(wasLead, false)] : []), ...held],
      };
      entries.push({ targetList: origType, untouched: true, items: [copiedItem] });
      if (addAt !== undefined) spliceAdded(entries, addedAfter?.(addAt));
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
      wasItem,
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
    if (addAt !== undefined) spliceAdded(entries, addedAfter?.(addAt));
  }

  return groupListEntries(entries, origType, origAttrs);
}

function groupListEntries(
  entries: readonly BuiltEntry[],
  origType: ListType,
  origAttrs: Record<string, unknown>,
): NodeJSON[] {
  const groups: NodeJSON[] = [];
  let seenOrdered = false;
  let currentType: ListType | null = null;
  let currentAttrs: Record<string, unknown> = {};
  let currentItems: NodeJSON[] = [];
  let expectedNum = 1;

  const flush = () => {
    if (!currentType || currentItems.length === 0) return;
    if (currentType === "orderedList") seenOrdered = true;
    groups.push({
      type: currentType,
      ...(Object.keys(currentAttrs).length > 0 ? { attrs: currentAttrs } : {}),
      content: currentItems,
    });
    currentType = null;
    currentAttrs = {};
    currentItems = [];
  };

  for (const entry of entries) {
    const num = entry.writtenNumber;
    const explicitJump =
      currentType === "orderedList" &&
      entry.targetList === "orderedList" &&
      !entry.untouched &&
      num !== undefined &&
      num > 1 &&
      num !== expectedNum;
    if (currentType !== entry.targetList || explicitJump) {
      flush();
      currentType = entry.targetList;
      if (entry.targetList === "orderedList") {
        if (origType === "orderedList" && (entry.untouched || num === undefined)) {
          const base = { ...origAttrs };
          if (seenOrdered) {
            base[CONTINUES_ATTRIBUTE] = true;
            delete base.start;
          }
          currentAttrs = base;
          expectedNum = (Number(base.start) || 1) + entry.items.length;
        } else {
          const base = origType === "orderedList" ? { ...origAttrs } : {};
          delete base[CONTINUES_ATTRIBUTE];
          const start = num && num > 1 ? num : 1;
          if (start !== 1) base.start = start;
          else delete base.start;
          currentAttrs = base;
          expectedNum = start + entry.items.length;
        }
      } else {
        currentAttrs = {};
      }
      currentItems = [...entry.items];
    } else {
      currentItems.push(...entry.items);
      if (currentType === "orderedList") expectedNum += entry.items.length;
    }
  }
  flush();
  return groups;
}

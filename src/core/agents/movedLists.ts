/**
 * Preserves list nesting, list kinds (bullet, ordered, checklist), and checklist ticks when an AI
 * moves a list by removing its items and adding them elsewhere in the same `propose_changes` call.
 */
import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { LIST_ITEMS, LISTS } from "../../shared/emptiedLists";
import { plainSpaces } from "../../shared/plainSpaces";
import { listMarker } from "../answers/markdownLines";
import { isTicked } from "../proposals/blockKinds";
import { diffSteps, splitWords } from "../proposals/diff";

export type ListType = "bulletList" | "orderedList" | "taskList";

export interface RemovedListItem {
  readonly rootList: Y.XmlElement;
  readonly depth: number;
  readonly listType: ListType;
  readonly start: number;
  readonly checked?: boolean;
  readonly norm: string;
  readonly words: readonly string[];
}

const isListType = (name: string): name is ListType =>
  name === "bulletList" || name === "orderedList" || name === "taskList";

const normalizeText = (text: string): string =>
  plainSpaces(text)
    .replace(/\u2060|\uFFFC/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const wordListOf = (norm: string): string[] =>
  splitWords(norm).filter((w) => /[\p{L}\p{N}]/u.test(w));

const nodeText = (node: NodeJSON): string =>
  node.type === "text" ? (node.text ?? "") : (node.content ?? []).map(nodeText).join("");

const itemLeadText = (item: NodeJSON): string =>
  item.content?.[0] ? nodeText(item.content[0]) : "";

/** Captures a removed paragraph's list nesting and tick metadata when it leads a list item. */
export function removedListItemOf(
  element: Y.XmlElement,
  plainText: string,
): RemovedListItem | null {
  const item = element.parent;
  if (!(item instanceof Y.XmlElement) || !LIST_ITEMS.has(item.nodeName) || item.get(0) !== element)
    return null;
  const immediateList = item.parent;
  if (!(immediateList instanceof Y.XmlElement) || !isListType(immediateList.nodeName)) return null;

  let rootList: Y.XmlElement = immediateList;
  let depth = 0;
  for (let at: unknown = immediateList.parent; at instanceof Y.XmlElement; at = at.parent) {
    if (LISTS.has(at.nodeName)) {
      rootList = at;
      depth += 1;
    } else if (!LIST_ITEMS.has(at.nodeName)) break;
  }
  const norm = normalizeText(plainText);
  if (norm === "") return null;
  const rawStart = Number(immediateList.getAttribute("start"));
  return {
    rootList,
    depth,
    listType: immediateList.nodeName,
    start: Number.isFinite(rawStart) && rawStart >= 1 ? rawStart : 1,
    ...(item.nodeName === "taskItem" && { checked: isTicked(item) }),
    norm,
    words: wordListOf(norm),
  };
}

/** Extracts ordered explicit `[ ]`/`[x]` tick flags per list line in the raw Markdown text. */
function explicitTicksIn(texts: readonly string[]): (boolean | undefined)[] {
  const out: (boolean | undefined)[] = [];
  for (const text of texts) {
    for (const line of text.split(/\r?\n/)) {
      const marker = listMarker(line);
      if (marker) out.push(marker.ticked);
    }
  }
  return out;
}

function hasNestedList(node: NodeJSON): boolean {
  for (const child of node.content ?? []) {
    if (isListType(child.type)) return true;
    for (const grand of child.content ?? []) {
      if (isListType(grand.type)) return true;
    }
  }
  return false;
}

function matchRemovedItem(
  norm: string,
  removed: readonly RemovedListItem[],
  used: Set<RemovedListItem>,
): RemovedListItem | null {
  if (norm === "") return null;
  for (const cand of removed) {
    if (!used.has(cand) && cand.norm === norm) {
      used.add(cand);
      return cand;
    }
  }
  const words = wordListOf(norm);
  if (words.length === 0) return null;
  let best: RemovedListItem | null = null;
  let bestScore = 0.74;
  for (const cand of removed) {
    if (used.has(cand) || cand.words.length === 0) continue;
    const steps = diffSteps(cand.words, words);
    let equal = 0;
    for (const step of steps) if (step === "equal") equal += 1;
    const score = equal / Math.max(cand.words.length, words.length);
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  if (best) used.add(best);
  return best;
}

function restoreTicksInNested(
  listNode: NodeJSON,
  removed: readonly RemovedListItem[],
  used: Set<RemovedListItem>,
  ticks: readonly (boolean | undefined)[],
  cursor: { i: number },
): NodeJSON {
  if (!isListType(listNode.type)) return listNode;
  const origType = listNode.type;
  const items = (listNode.content ?? []).map((item) => {
    const explicitTick = ticks[cursor.i++];
    const matched = matchRemovedItem(normalizeText(itemLeadText(item)), removed, used);
    const content = (item.content ?? []).map((child) =>
      isListType(child.type) ? restoreTicksInNested(child, removed, used, ticks, cursor) : child,
    );
    const wantTask =
      explicitTick !== undefined ||
      (matched ? matched.listType === "taskList" : origType === "taskList");
    if (wantTask) {
      const checked =
        explicitTick !== undefined
          ? explicitTick
          : (matched?.checked ?? item.attrs?.checked === true);
      return { type: "taskItem", attrs: { checked }, content };
    }
    return { type: "listItem", content };
  });
  const allTask = items.length > 0 && items.every((each) => each.type === "taskItem");
  const nextType: ListType = allTask
    ? "taskList"
    : origType === "taskList"
      ? "bulletList"
      : origType;
  return {
    type: nextType,
    ...(nextType === "orderedList" && listNode.attrs ? { attrs: listNode.attrs } : {}),
    content: items,
  };
}

interface FlatEntry {
  readonly itemNode: NodeJSON;
  readonly origListType: ListType;
  readonly origListAttrs?: Record<string, unknown>;
  readonly explicitTick: boolean | undefined;
  readonly matched: RemovedListItem | null;
}

function rebuildFlatRun(
  run: readonly NodeJSON[],
  removed: readonly RemovedListItem[],
  used: Set<RemovedListItem>,
  ticks: readonly (boolean | undefined)[],
  cursor: { i: number },
): NodeJSON[] {
  const entries: FlatEntry[] = [];
  for (const listNode of run) {
    if (!isListType(listNode.type)) continue;
    for (const itemNode of listNode.content ?? []) {
      const explicitTick = ticks[cursor.i++];
      const matched = matchRemovedItem(normalizeText(itemLeadText(itemNode)), removed, used);
      entries.push({
        itemNode,
        origListType: listNode.type,
        origListAttrs: listNode.attrs,
        explicitTick,
        matched,
      });
    }
  }
  const needsRebuild = entries.some(
    (entry) =>
      entry.matched !== null &&
      (entry.matched.depth > 0 ||
        entry.matched.listType !== entry.origListType ||
        (entry.matched.listType === "taskList" && entry.explicitTick === undefined)),
  );
  if (!needsRebuild) return [...run];

  const minDepthByRoot = new Map<Y.XmlElement, number>();
  for (const entry of entries) {
    if (!entry.matched) continue;
    const prev = minDepthByRoot.get(entry.matched.rootList);
    if (prev === undefined || entry.matched.depth < prev) {
      minDepthByRoot.set(entry.matched.rootList, entry.matched.depth);
    }
  }

  interface Frame {
    readonly rootList: Y.XmlElement | null;
    readonly depth: number;
    readonly listType: ListType;
    readonly listNode: NodeJSON;
    lastItem: NodeJSON;
  }

  const out: NodeJSON[] = [];
  const stack: Frame[] = [];

  for (const entry of entries) {
    const matched = entry.matched;
    const listType: ListType =
      entry.explicitTick !== undefined
        ? "taskList"
        : matched
          ? matched.listType
          : entry.origListType;
    const content = [...(entry.itemNode.content ?? [])];
    const itemNode: NodeJSON =
      listType === "taskList"
        ? {
            type: "taskItem",
            attrs: {
              checked:
                entry.explicitTick !== undefined
                  ? entry.explicitTick
                  : (matched?.checked ?? entry.itemNode.attrs?.checked === true),
            },
            content,
          }
        : { type: "listItem", content };

    const rootList = matched ? matched.rootList : (stack.at(-1)?.rootList ?? null);
    const depth = matched
      ? matched.depth - (minDepthByRoot.get(matched.rootList) ?? 0)
      : (stack.at(-1)?.depth ?? 0);

    if (stack.length > 0 && matched && stack[0]?.rootList !== rootList) {
      stack.length = 0;
    }
    while (stack.length > 0 && (stack.at(-1)?.depth ?? 0) > depth) {
      stack.pop();
    }

    const top = stack.at(-1);
    if (top && top.depth === depth && top.listType === listType) {
      top.listNode.content = [...(top.listNode.content ?? []), itemNode];
      top.lastItem = itemNode;
      continue;
    }

    const newList: NodeJSON = {
      type: listType,
      ...(listType === "orderedList"
        ? { attrs: { ...(entry.origListAttrs ?? {}), start: matched?.start ?? 1 } }
        : {}),
      content: [itemNode],
    };

    if (top && top.depth < depth) {
      top.lastItem.content = [...(top.lastItem.content ?? []), newList];
      stack.push({ rootList, depth, listType, listNode: newList, lastItem: itemNode });
    } else {
      stack.length = 0;
      out.push(newList);
      stack.push({ rootList, depth, listType, listNode: newList, lastItem: itemNode });
    }
  }

  return out;
}

/**
 * Re-nests flat list blocks and restores checklist ticks in `nodes` whenever items match list items
 * removed earlier in the same `propose_changes` call.
 */
export function restoreMovedLists(
  nodes: readonly NodeJSON[],
  rawTexts: readonly string[],
  removed: readonly RemovedListItem[],
  used: Set<RemovedListItem>,
): NodeJSON[] {
  if (removed.length === 0 || !nodes.some((n) => isListType(n.type))) return [...nodes];
  const ticks = explicitTicksIn(rawTexts);
  const cursor = { i: 0 };
  const out: NodeJSON[] = [];
  let i = 0;
  while (i < nodes.length) {
    const node = nodes[i] as NodeJSON;
    if (!isListType(node.type)) {
      out.push(node);
      i += 1;
      continue;
    }
    if (hasNestedList(node)) {
      out.push(restoreTicksInNested(node, removed, used, ticks, cursor));
      i += 1;
      continue;
    }
    const run: NodeJSON[] = [];
    while (i < nodes.length) {
      const cur = nodes[i];
      if (!cur || !isListType(cur.type) || hasNestedList(cur)) break;
      run.push(cur);
      i += 1;
    }
    out.push(...rebuildFlatRun(run, removed, used, ticks, cursor));
  }
  return out;
}

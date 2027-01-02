/**
 * Preserves list nesting depth when an AI moves a nested list by removing its items and adding
 * them elsewhere in the same `propose_changes` call. List kind (`bulletList`, `orderedList`,
 * `taskList`) and checklist ticks always come from the Markdown the AI wrote, since `read_mind`
 * shows every item's marker and tick.
 */
import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { LIST_ITEMS, LISTS } from "../../shared/emptiedLists";
import { plainSpaces } from "../../shared/plainSpaces";
import { listMarker } from "../answers/markdownLines";
import { diffSteps, splitWords } from "../proposals/diff";

export type ListType = "bulletList" | "orderedList" | "taskList";

export interface RemovedListItem {
  readonly rootList: Y.XmlElement;
  readonly depth: number;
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

/** Captures a removed paragraph's list nesting depth when it leads a list item. */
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
  return { rootList, depth, norm, words: wordListOf(norm) };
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

interface WrittenLineKind {
  readonly listType: ListType;
  readonly checked?: boolean;
}

function writtenListKinds(texts: readonly string[]): WrittenLineKind[] {
  const out: WrittenLineKind[] = [];
  for (const text of texts) {
    for (const line of text.split(/\r?\n/)) {
      const marker = listMarker(line);
      if (!marker) continue;
      if (marker.ticked !== undefined) out.push({ listType: "taskList", checked: marker.ticked });
      else if (/\d/.test(marker.marker)) out.push({ listType: "orderedList" });
      else out.push({ listType: "bulletList" });
    }
  }
  return out;
}

function countListItems(node: NodeJSON): number {
  let n = 0;
  for (const child of node.content ?? []) {
    if (child.type === "listItem" || child.type === "taskItem") n += 1;
    if (child.content) n += countListItems(child);
  }
  return n;
}

interface FlatEntry {
  readonly itemNode: NodeJSON;
  readonly listType: ListType;
  readonly listAttrs?: Record<string, unknown>;
  readonly matched: RemovedListItem | null;
}

function rebuildFlatRun(
  run: readonly NodeJSON[],
  removed: readonly RemovedListItem[],
  used: Set<RemovedListItem>,
  writtenKinds: readonly WrittenLineKind[],
  cursor: { i: number },
): NodeJSON[] {
  const entries: FlatEntry[] = [];
  for (const listNode of run) {
    if (!isListType(listNode.type)) continue;
    for (const itemNode of listNode.content ?? []) {
      const written = writtenKinds[cursor.i++];
      const listType = written?.listType ?? listNode.type;
      const content = [...(itemNode.content ?? [])];
      const exactItem: NodeJSON =
        listType === "taskList"
          ? {
              type: "taskItem",
              attrs: { checked: written?.checked ?? itemNode.attrs?.checked === true },
              content,
            }
          : { type: "listItem", content };
      const matched = matchRemovedItem(normalizeText(itemLeadText(itemNode)), removed, used);
      entries.push({
        itemNode: exactItem,
        listType,
        listAttrs: listNode.attrs,
        matched,
      });
    }
  }
  if (!entries.some((entry) => entry.matched !== null && entry.matched.depth > 0)) {
    return [...run];
  }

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
    const listType = entry.listType;
    const itemNode: NodeJSON = { ...entry.itemNode, content: [...(entry.itemNode.content ?? [])] };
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
      ...(listType === "orderedList" && entry.listAttrs ? { attrs: { ...entry.listAttrs } } : {}),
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
 * Re-nests flat list blocks in `nodes` whenever items match nested (`depth > 0`) list items
 * removed earlier in the same `propose_changes` call, keeping each item's written kind and tick.
 */
export function restoreMovedLists(
  nodes: readonly NodeJSON[],
  rawTexts: readonly string[],
  removed: readonly RemovedListItem[],
  used: Set<RemovedListItem>,
): NodeJSON[] {
  if (!removed.some((item) => item.depth > 0) || !nodes.some((n) => isListType(n.type))) {
    return [...nodes];
  }
  const writtenKinds = writtenListKinds(rawTexts);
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
      cursor.i += countListItems(node);
      out.push(node);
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
    out.push(...rebuildFlatRun(run, removed, used, writtenKinds, cursor));
  }
  return out;
}

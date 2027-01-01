/** An agent's changes to a checklist's items, and to a list it makes a checklist (#3602). */
import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { LIST_ITEMS, LISTS } from "../../shared/emptiedLists";
import { BLOCK_ID_ATTRIBUTE, CALCULATED_FIGURE_NODE, CITATION_NODE, FOOTNOTE_NODE } from "../api";
import { isTicked, readBlockMarker, taskOf } from "../proposals/blockKinds";

/** One item an agent rewrote with a box: its paragraph, and the text sent for it. */
export interface BoxedItem {
  paragraph: Y.XmlElement;
  /** Its place in the Note as named, and its name there. */
  at: number;
  name: string;
  text: string;
  /** Its words as the agent read them, and as it sent them: the same, they stay the User's. */
  sameWords: boolean;
}

const listItemOf = (paragraph: Y.XmlElement): Y.XmlElement | null => {
  const item = paragraph.parent;
  return item instanceof Y.XmlElement && LIST_ITEMS.has(item.nodeName) && item.get(0) === paragraph
    ? item
    : null;
};

const wordsAfterMarker = (text: string) => text.slice(readBlockMarker(text)?.length ?? 0);

/**
 * The item a rewrite puts a box on, or whose tick it changes; null for one that is only words,
 * among them a checklist item sent with the tick it has or with none, which keeps it.
 */
export function boxedItem(
  paragraph: Y.XmlElement,
  shown: { name: string; text: string },
  { at, text }: { at: number; text: string },
): BoxedItem | null {
  const written = text.trimStart();
  const kind = readBlockMarker(written)?.kind;
  if ((kind !== "task" && kind !== "task:done") || !listItemOf(paragraph)) return null;
  const task = taskOf(paragraph);
  if (task && isTicked(task) === (kind === "task:done")) return null;
  const sameWords = wordsAfterMarker(written).trim() === wordsAfterMarker(shown.text).trim();
  // The Blocks are read by Markdown's own markers, where "•" makes no list.
  const item = `${kind === "task" ? "- [ ] " : "- [x] "}${wordsAfterMarker(written)}`;
  return { paragraph, at, name: shown.name, text: item, sameWords };
}

const depthOf = (element: Y.XmlElement) => {
  let depth = 0;
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) depth += 1;
  return depth;
};

/**
 * What reads in the place of a paragraph whose item or list was put anew (`rebuiltFrom`): the one at
 * its place in what `replacementOf` gives for them; null where items came or went.
 */
export function rebuiltPlaceOf(
  paragraph: Y.XmlElement,
  replacementOf: (element: Y.XmlElement) => Y.XmlElement | null,
): Y.XmlElement | null {
  const path: number[] = [];
  let at: Y.XmlElement = paragraph;
  while (at.parent instanceof Y.XmlElement) {
    path.unshift(at.parent.toArray().indexOf(at));
    at = at.parent;
    const replacement = replacementOf(at);
    if (!replacement || replacement.length !== at.length) continue;
    const place = path.reduce<unknown>(
      (from, index) => (from instanceof Y.XmlElement ? from.get(index) : null),
      replacement,
    );
    return place instanceof Y.XmlElement && place.nodeName === paragraph.nodeName ? place : null;
  }
  return null;
}

const CITING_NODES: ReadonlySet<string> = new Set([
  CITATION_NODE,
  FOOTNOTE_NODE,
  CALCULATED_FIGURE_NODE,
]);

/** A copy for the same Note, whose Blocks are named anew. */
function copied(node: NodeJSON): NodeJSON {
  const { [BLOCK_ID_ATTRIBUTE]: id, ...attrs } = node.attrs ?? {};
  return {
    ...node,
    ...(node.attrs && { attrs: CITING_NODES.has(node.type) ? { ...attrs, id } : attrs }),
    ...(node.content && { content: node.content.map(copied) }),
  };
}

/**
 * The checklist items that take an item's place: `made`, the text sent for it as Blocks, or for the
 * same words the item's own, holding what else the item (`was`) holds. What is written after an item
 * and is none goes in it.
 */
function itemsFrom(
  was: NodeJSON | undefined,
  same: boolean,
  made: readonly NodeJSON[],
): NodeJSON[] {
  const [first, ...more] = made.reduce<NodeJSON[]>((items, node) => {
    if (node.type === "taskList") return [...items, ...(node.content ?? [])];
    const last = items.at(-1);
    return last
      ? [...items.slice(0, -1), { ...last, content: [...(last.content ?? []), node] }]
      : items;
  }, []);
  if (!first) return [];
  const [words, ...held] = (was?.content ?? []).map(copied);
  const own = same && words ? [words] : (first.content ?? []);
  return [{ ...first, content: [...own, ...held] }, ...more];
}

/** What to put anew: a checklist item whose tick changes, or a list whose every item gets a box. */
export interface Rebuilt {
  target: Y.XmlElement;
  /** What takes its place, from it as it reads by then and each item's text as Blocks. */
  nodes(was: NodeJSON, made: (item: BoxedItem) => readonly NodeJSON[]): NodeJSON[];
}

/**
 * What the boxed items put anew, the innermost first, as an item is copied with what it holds. A
 * list is made a checklist whole: `partly` is told an item of one where others got no box.
 */
export function rebuiltFrom(
  boxed: readonly BoxedItem[],
  partly: (name: string) => never,
): Rebuilt[] {
  const byTarget = new Map<Y.XmlElement, BoxedItem[]>();
  for (const each of boxed) {
    const item = listItemOf(each.paragraph);
    const target = item?.nodeName === "taskItem" ? item : item?.parent;
    if (!(target instanceof Y.XmlElement)) continue;
    byTarget.set(target, [...(byTarget.get(target) ?? []), each]);
  }
  const targets = [...byTarget].sort(([a], [b]) => depthOf(b) - depthOf(a));
  return targets.map(([target, unordered]) => {
    const items = [...unordered].sort((a, b) => a.at - b.at);
    const isList = LISTS.has(target.nodeName);
    if (isList && items[0] && items.length !== target.length) partly(items[0].name);
    return {
      target,
      nodes: (was, made) => {
        const all = items.flatMap((item, index) =>
          itemsFrom(isList ? was.content?.[index] : was, item.sameWords, made(item)),
        );
        return isList ? [{ type: "taskList", content: all }] : all;
      },
    };
  });
}

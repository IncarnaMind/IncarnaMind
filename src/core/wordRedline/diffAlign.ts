import type { NodeJSON } from "../../shared/blockJson";
import { readWordAtom } from "../../shared/wordFiles";
import { WORD_BLOCK_NODE } from "../api";
import { diffSteps, splitWords } from "../proposals/diff";
import { contentKey, LIST_BLOCKS, TEXT_BLOCKS } from "./content";
import { ALIKE } from "./diffWords";

/** Above this many pairs to weigh, each node takes the best match after the one before it. */
const WEIGHED_PAIRS = 4_096;

function textIn(node: NodeJSON): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === WORD_BLOCK_NODE) return readWordAtom(node.attrs ?? {}).text;
  return (node.content ?? []).map(textIn).join(node.content?.[0]?.type === "text" ? "" : " ");
}

/** Only nodes of one family are ever versions of each other. */
function familyOf(node: NodeJSON): string {
  if (TEXT_BLOCKS.has(node.type)) return "text";
  if (LIST_BLOCKS.has(node.type)) return "list";
  if (node.type === WORD_BLOCK_NODE) return `word:${readWordAtom(node.attrs ?? {}).kind}`;
  return node.type;
}

const wordsKept = new WeakMap<NodeJSON, ReadonlySet<string>>();

function wordsOf(node: NodeJSON): ReadonlySet<string> {
  let words = wordsKept.get(node);
  if (!words) {
    const all = splitWords(textIn(node)).map((word) => word.trim().toLowerCase());
    words = new Set(all.filter((word) => word !== ""));
    wordsKept.set(node, words);
  }
  return words;
}

/** The share of their words two nodes have in common, from 0 to 1. */
export function alikeness(a: NodeJSON, b: NodeJSON): number {
  const [left, right] = [wordsOf(a), wordsOf(b)];
  if (left.size === 0 && right.size === 0) return contentKey(a) === contentKey(b) ? 1 : 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return (2 * shared) / (left.size + right.size);
}

type Pair = [removed: number, added: number];

/** Which removed nodes are which added ones changed, in order: the pairs with the most words in common. */
export function pairsOf(removed: readonly NodeJSON[], added: readonly NodeJSON[]): Pair[] {
  const scoreOf = (left: number, right: number): number => {
    const [a, b] = [removed[left] as NodeJSON, added[right] as NodeJSON];
    if (familyOf(a) !== familyOf(b)) return -1;
    const score = alikeness(a, b);
    return score >= ALIKE ? score : -1;
  };
  if (removed.length === 1 && added.length === 1) {
    return familyOf(removed[0] as NodeJSON) === familyOf(added[0] as NodeJSON) ? [[0, 0]] : [];
  }
  return removed.length * added.length > WEIGHED_PAIRS
    ? nearestPairs(removed.length, added.length, scoreOf)
    : bestPairs(removed.length, added.length, scoreOf);
}

function nearestPairs(n: number, m: number, scoreOf: (l: number, r: number) => number): Pair[] {
  const pairs: Pair[] = [];
  let from = 0;
  for (let left = 0; left < n; left++) {
    let best = -1;
    let bestScore = 0;
    for (let right = from; right < Math.min(m, from + 64); right++) {
      const score = scoreOf(left, right);
      if (score > bestScore) [best, bestScore] = [right, score];
    }
    if (best >= 0) {
      pairs.push([left, best]);
      from = best + 1;
    }
  }
  return pairs;
}

function bestPairs(n: number, m: number, scoreOf: (l: number, r: number) => number): Pair[] {
  const scores = Array.from({ length: n }, (_, l) =>
    Array.from({ length: m }, (_, r) => scoreOf(l, r)),
  );
  const totals = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const total = (l: number, r: number) => totals[l]?.[r] ?? 0;
  const paired = (l: number, r: number) => {
    const score = scores[l]?.[r] ?? -1;
    return score < 0 ? -1 : score + total(l + 1, r + 1);
  };
  for (let l = n - 1; l >= 0; l--) {
    for (let r = m - 1; r >= 0; r--) {
      (totals[l] as number[])[r] = Math.max(total(l + 1, r), total(l, r + 1), paired(l, r));
    }
  }
  const pairs: Pair[] = [];
  let l = 0;
  let r = 0;
  while (l < n && r < m) {
    if (paired(l, r) === total(l, r)) pairs.push([l++, r++]);
    else if (total(l + 1, r) >= total(l, r + 1)) l++;
    else r++;
  }
  return pairs;
}

const weightOf = (removed: readonly NodeJSON[], added: readonly NodeJSON[]): number =>
  pairsOf(removed, added).reduce(
    (sum, [l, r]) => sum + alikeness(removed[l] as NodeJSON, added[r] as NodeJSON),
    0,
  );

export type Segment =
  | { kind: "equal"; nodes: NodeJSON[]; before: NodeJSON[] }
  | { kind: "change"; removed: NodeJSON[]; added: NodeJSON[] };

/** Two runs of nodes as stretches that hold the same (draft 2's nodes, and draft 1's) and stretches that changed. */
export function segmentsOf(before: readonly NodeJSON[], after: readonly NodeJSON[]): Segment[] {
  const segments: Segment[] = [];
  let old = 0;
  let now = 0;
  for (const step of diffSteps(before.map(contentKey), after.map(contentKey))) {
    const last = segments.at(-1);
    if (step === "equal") {
      const node = after[now++] as NodeJSON;
      const was = before[old++] as NodeJSON;
      if (last?.kind === "equal") {
        last.nodes.push(node);
        last.before.push(was);
      } else segments.push({ kind: "equal", nodes: [node], before: [was] });
      continue;
    }
    const change = last?.kind === "change" ? last : { kind: "change", removed: [], added: [] };
    if (change !== last) segments.push(change as Segment);
    const { removed, added } = change as Extract<Segment, { kind: "change" }>;
    if (step === "delete") removed.push(before[old++] as NodeJSON);
    else added.push(after[now++] as NodeJSON);
  }
  return withoutMovedIslands(segments);
}

/**
 * A node that only moved can sit, unchanged, between two stretches whose nodes are each other's
 * versions: it is taken out and put in instead, where that lets more of them be compared.
 */
function withoutMovedIslands(segments: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const segment of segments) {
    out.push(segment);
    while (out.length >= 3) {
      const [prev, island, next] = out.slice(-3);
      if (prev?.kind !== "change" || island?.kind !== "equal" || next?.kind !== "change") break;
      const removed = [...prev.removed, ...island.before, ...next.removed];
      const added = [...prev.added, ...island.nodes, ...next.added];
      if (removed.length * added.length > WEIGHED_PAIRS) break;
      const kept =
        weightOf(prev.removed, prev.added) +
        island.nodes.length +
        weightOf(next.removed, next.added);
      if (weightOf(removed, added) <= kept) break;
      out.splice(-3, 3, { kind: "change", removed, added });
    }
  }
  return out;
}

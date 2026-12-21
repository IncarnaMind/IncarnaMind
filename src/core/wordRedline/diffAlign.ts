import type { NodeJSON } from "../../shared/blockJson";
import { splitWords } from "../proposals/diff";

const TEXT_BLOCKS = new Set(["paragraph", "heading"]);
const LIST_BLOCKS = new Set(["bulletList", "orderedList"]);
const PAIR_MIN_SIMILARITY = 0.25;

export function blockTextDeep(node: NodeJSON): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  if (!node.content) return "";
  if (node.type === "tableRow") return node.content.map(blockTextDeep).join("\t");
  if (node.type === "table" || LIST_BLOCKS.has(node.type)) {
    return node.content.map(blockTextDeep).join("\n");
  }
  return node.content.map(blockTextDeep).join("");
}

export function familyOf(node: NodeJSON): string {
  if (TEXT_BLOCKS.has(node.type)) return "text";
  if (LIST_BLOCKS.has(node.type)) return "list";
  return node.type;
}

export function tokenSet(node: NodeJSON): Set<string> {
  const words = splitWords(blockTextDeep(node))
    .map((tok) => tok.trim().toLowerCase())
    .filter((tok) => tok.length > 0);
  return new Set(words);
}

export function diceSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared++;
  return (2 * shared) / (a.size + b.size);
}

export function pairHunkBlocks(
  removed: readonly NodeJSON[],
  added: readonly NodeJSON[],
): [number, number][] {
  if (removed.length === 1 && added.length === 1) {
    const l = removed[0] as NodeJSON;
    const r = added[0] as NodeJSON;
    const fam = familyOf(l);
    if (fam === familyOf(r) && (fam === "text" || fam === "list" || fam === "table")) {
      return [[0, 0]];
    }
    return [];
  }
  const n = removed.length;
  const m = added.length;
  const lTokens = removed.map(tokenSet);
  const rTokens = added.map(tokenSet);
  const scoreOf = (li: number, ri: number): number => {
    const lFam = familyOf(removed[li] as NodeJSON);
    if (lFam !== familyOf(added[ri] as NodeJSON)) return -1;
    if (lFam !== "text" && lFam !== "list" && lFam !== "table") return -1;
    const score = diceSimilarity(lTokens[li] as Set<string>, rTokens[ri] as Set<string>);
    const min = lFam === "table" || lFam === "list" ? 0 : PAIR_MIN_SIMILARITY;
    return score >= min ? score : -1;
  };
  if (n * m > 4_096) {
    const pairs: [number, number][] = [];
    let minR = 0;
    for (let li = 0; li < n; li++) {
      let bestR = -1;
      let bestScore = -1;
      for (let ri = minR; ri < m; ri++) {
        const score = scoreOf(li, ri);
        if (score > bestScore) {
          bestScore = score;
          bestR = ri;
        }
      }
      if (bestR >= 0) {
        pairs.push([li, bestR]);
        minR = bestR + 1;
      }
    }
    return pairs;
  }
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let li = n - 1; li >= 0; li--) {
    const row = dp[li] as number[];
    const nextRow = dp[li + 1] as number[];
    for (let ri = m - 1; ri >= 0; ri--) {
      let best = Math.max(nextRow[ri] ?? 0, row[ri + 1] ?? 0);
      const score = scoreOf(li, ri);
      if (score >= 0) best = Math.max(best, score + 0.001 + (nextRow[ri + 1] ?? 0));
      row[ri] = best;
    }
  }
  const pairs: [number, number][] = [];
  let li = 0;
  let ri = 0;
  while (li < n && ri < m) {
    const score = scoreOf(li, ri);
    const cur = dp[li]?.[ri] ?? 0;
    if (score >= 0 && Math.abs(cur - (score + 0.001 + (dp[li + 1]?.[ri + 1] ?? 0))) < 1e-9) {
      pairs.push([li, ri]);
      li++;
      ri++;
    } else if ((dp[li + 1]?.[ri] ?? 0) >= (dp[li]?.[ri + 1] ?? 0)) {
      li++;
    } else {
      ri++;
    }
  }
  return pairs;
}

function pairingWeight(removed: readonly NodeJSON[], added: readonly NodeJSON[]): number {
  const pairs = pairHunkBlocks(removed, added);
  if (pairs.length === 0) return 0;
  let total = 0;
  for (const [li, ri] of pairs) {
    total += diceSimilarity(tokenSet(removed[li] as NodeJSON), tokenSet(added[ri] as NodeJSON));
  }
  return total;
}

export type DiffSegment =
  | { kind: "equal"; left: NodeJSON[]; right: NodeJSON[] }
  | { kind: "change"; removed: NodeJSON[]; added: NodeJSON[] };

export function toSegments(
  left: readonly NodeJSON[],
  right: readonly NodeJSON[],
  steps: readonly ("equal" | "delete" | "insert")[],
): DiffSegment[] {
  const segments: DiffSegment[] = [];
  let x = 0;
  let y = 0;
  for (const step of steps) {
    if (step === "equal") {
      const l = left[x++];
      const r = right[y++];
      if (!l || !r) continue;
      const prev = segments.at(-1);
      if (prev?.kind === "equal") {
        prev.left.push(l);
        prev.right.push(r);
      } else {
        segments.push({ kind: "equal", left: [l], right: [r] });
      }
    } else {
      const prev = segments.at(-1);
      const seg: Extract<DiffSegment, { kind: "change" }> =
        prev?.kind === "change" ? prev : { kind: "change", removed: [], added: [] };
      if (prev !== seg) segments.push(seg);
      if (step === "delete") {
        const l = left[x++];
        if (l) seg.removed.push(l);
      } else {
        const r = right[y++];
        if (r) seg.added.push(r);
      }
    }
  }
  return segments;
}

/**
 * Demotes an exact-match island sandwiched between opposing change runs when cross-pairing scores
 * higher, so a moved paragraph stays marked as deleted/inserted instead of breaking alignment of
 * modified blocks around it.
 */
export function unanchorMovedIslands(segments: DiffSegment[]): DiffSegment[] {
  const out = [...segments];
  let i = 1;
  while (i < out.length - 1) {
    const prev = out[i - 1];
    const mid = out[i];
    const next = out[i + 1];
    if (prev?.kind === "change" && mid?.kind === "equal" && next?.kind === "change") {
      const mergedRemoved = [...prev.removed, ...mid.left, ...next.removed];
      const mergedAdded = [...prev.added, ...mid.right, ...next.added];
      const keepScore =
        pairingWeight(prev.removed, prev.added) +
        mid.left.length +
        pairingWeight(next.removed, next.added);
      const mergeScore = pairingWeight(mergedRemoved, mergedAdded);
      if (mergeScore > keepScore) {
        out.splice(i - 1, 3, { kind: "change", removed: mergedRemoved, added: mergedAdded });
        i = Math.max(1, i - 1);
        continue;
      }
    }
    i++;
  }
  return out;
}

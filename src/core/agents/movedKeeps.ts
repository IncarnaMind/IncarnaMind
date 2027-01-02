/**
 * Pools Citations, footnotes, and calculated figures from paragraphs removed in a `propose_changes`
 * call so a move (`remove` + `add`) or merge (`rewrite` + `remove`) carries each kept node once
 * with its original id intact.
 */
import type * as Y from "yjs";
import type { Selection } from "../proposals/write";
import type { KeptSelection } from "./movedKeepsTally";

export {
  type KeptSelection,
  keptCitationAt,
  type PendingRewrite,
  tallyBack,
  tallyKept,
} from "./movedKeepsTally";

export type KeptHandleKind = "note" | "kept" | "figure";

export interface RemovedKeepsEntry {
  readonly at: number;
  readonly selection: Pick<Selection, "citations" | "footnotes" | "figures">;
  readonly named: Set<string>;
  readonly words: ReadonlySet<string>;
}

export interface ClaimedKeep {
  readonly citation?: Record<string, unknown>;
  readonly footnote?: Y.XmlElement;
  readonly figure?: Y.XmlElement;
}

const handleKey = (kind: KeptHandleKind, n: number) => `${kind}:${n}`;

export const wordSetOf = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 2),
  );

function overlapScore(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let score = 0;
  for (const w of a) if (b.has(w)) score += 1;
  return score;
}

const hasInSelection = (sel: KeptSelection, kind: KeptHandleKind, n: number): boolean =>
  (kind === "note"
    ? sel.footnotes[n - 1]
    : kind === "figure"
      ? sel.figures[n - 1]
      : sel.citations[n - 1]) !== undefined;

export const handleContext = (part: string, at: number): string =>
  part.slice(Math.max(0, at - 80), at).trim() || part.slice(at, at + 80);

export const isLeadingZeroHandle = (rawNumber: string | undefined): boolean =>
  rawNumber !== undefined && rawNumber.length > 1 && rawNumber.startsWith("0");

const hasHandleInPool = (
  pool: readonly RemovedKeepsEntry[] | undefined,
  kind: KeptHandleKind,
  n: number,
): boolean => Boolean(pool && n >= 1 && pool.some((e) => hasInSelection(e.selection, kind, n)));

function poolBeatsOwn(
  pool: readonly RemovedKeepsEntry[] | undefined,
  ownPlain: string | undefined,
  kind: KeptHandleKind,
  n: number,
  context: string,
): boolean {
  if (!pool?.length || !ownPlain || context === "") return false;
  const key = handleKey(kind, n);
  const ctxWords = wordSetOf(context);
  if (ctxWords.size === 0) return false;
  let bestPool = 0;
  for (const e of pool) {
    if (!e.named.has(key) && hasInSelection(e.selection, kind, n)) {
      bestPool = Math.max(bestPool, overlapScore(e.words, ctxWords));
    }
  }
  return bestPool > overlapScore(wordSetOf(ownPlain), ctxWords);
}

/** Resolves a `[kept:n]`, `[note:n]`, or `[figure:n]` handle in a paragraph rewrite. */
export function resolveRewriteHandle(params: {
  kind: KeptHandleKind;
  rawNumber: string;
  context: string;
  selection: Selection;
  removedPool: readonly RemovedKeepsEntry[] | undefined;
  once: (marker: string) => string | null;
  claimPool: (kind: KeptHandleKind, n: number, context: string) => string | null;
}):
  | { status: "resolved"; marker: string }
  | { status: "inert" }
  | { status: "refuse"; duplicate: boolean } {
  const { kind, rawNumber, context, selection, removedPool, once, claimPool } = params;
  const n = Number(rawNumber);
  const existsOwn = hasInSelection(selection, kind, n);
  if (existsOwn && poolBeatsOwn(removedPool, selection.plain, kind, n, context)) {
    const claimed = claimPool(kind, n, context);
    const moved = claimed ? once(claimed) : null;
    if (moved) return { status: "resolved", marker: moved };
  }
  const own = existsOwn
    ? once(kind === "note" ? `[^${n}]` : kind === "figure" ? `[=${n}]` : `[${n}]`)
    : null;
  if (own) return { status: "resolved", marker: own };
  const claimed = claimPool(kind, n, context);
  const moved = claimed ? once(claimed) : null;
  if (moved) return { status: "resolved", marker: moved };
  const duplicate = existsOwn || hasHandleInPool(removedPool, kind, n);
  if (duplicate && kind !== "figure" && isLeadingZeroHandle(rawNumber)) return { status: "inert" };
  return { status: "refuse", duplicate };
}

/**
 * Claims an unused `[kept:n]`, `[note:n]`, or `[figure:n]` from `pool`, preferring the removed
 * paragraph whose words best match `context` when more than one removed paragraph holds handle `n`.
 */
export function claimFromRemovedPool(
  pool: readonly RemovedKeepsEntry[] | undefined,
  kind: KeptHandleKind,
  n: number,
  context = "",
): ClaimedKeep | null {
  if (!pool || pool.length === 0 || n < 1) return null;
  const key = handleKey(kind, n);
  const candidates = pool.filter((entry) => {
    if (entry.named.has(key)) return false;
    if (kind === "note") return entry.selection.footnotes[n - 1] !== undefined;
    if (kind === "figure") return entry.selection.figures[n - 1] !== undefined;
    return entry.selection.citations[n - 1] !== undefined;
  });
  if (candidates.length === 0) return null;
  let chosen = candidates[0] as RemovedKeepsEntry;
  if (candidates.length > 1 && context !== "") {
    const ctxWords = wordSetOf(context);
    let best = overlapScore(ctxWords, chosen.words);
    for (let i = 1; i < candidates.length; i++) {
      const cand = candidates[i] as RemovedKeepsEntry;
      const score = overlapScore(ctxWords, cand.words);
      if (score > best) {
        best = score;
        chosen = cand;
      }
    }
  }
  chosen.named.add(key);
  if (kind === "note") return { footnote: chosen.selection.footnotes[n - 1] };
  if (kind === "figure") return { figure: chosen.selection.figures[n - 1] };
  return { citation: chosen.selection.citations[n - 1] };
}

/**
 * Claims a matching Citation from `pool` by `matches` (for `[cite:xxxx]` tokens moved from a
 * removed paragraph in the same call), marking its `[kept:n]` handle used so it moves once.
 */
export function claimCitedFromRemovedPool(
  pool: readonly RemovedKeepsEntry[] | undefined,
  matches: (attributes: Record<string, unknown>) => boolean,
): Record<string, unknown> | null {
  if (!pool || pool.length === 0) return null;
  for (const entry of pool) {
    for (let i = 0; i < entry.selection.citations.length; i++) {
      const citation = entry.selection.citations[i];
      const key = handleKey("kept", i + 1);
      if (!citation || entry.named.has(key) || !matches(citation)) continue;
      entry.named.add(key);
      return citation;
    }
  }
  return null;
}

/**
 * Per-attempt scratchpad over `removedPool` so `rewriteText` retries never double-claim handles,
 * committing claimed keys back into `removedPool` and extending `selection` once an attempt wins.
 */
export function createRewritePoolTracker(
  selection: Selection,
  removedPool: readonly RemovedKeepsEntry[] | undefined,
) {
  const snapshots = removedPool?.map((entry) => ({ ...entry, named: new Set(entry.named) }));
  const addedFootnotes: Y.XmlElement[] = [];
  const addedFigures: Y.XmlElement[] = [];
  const movedCitations = new Map<number, Record<string, unknown>>();
  const movedFootnotes = new Set<number>();
  let nextCitation = selection.citations.length;
  let nextFootnote = selection.footnotes.length;
  let nextFigure = selection.figures.length;
  return {
    nextCitationIndex: () => ++nextCitation,
    claimHandle(kind: KeptHandleKind, n: number, context: string): string | null {
      const claimed = claimFromRemovedPool(snapshots, kind, n, context);
      if (!claimed) return null;
      if (claimed.citation) {
        nextCitation += 1;
        movedCitations.set(nextCitation, claimed.citation);
        return `[${nextCitation}]`;
      }
      if (claimed.footnote) {
        nextFootnote += 1;
        addedFootnotes.push(claimed.footnote);
        movedFootnotes.add(nextFootnote);
        return `[^${nextFootnote}]`;
      }
      if (claimed.figure) {
        nextFigure += 1;
        addedFigures.push(claimed.figure);
        return `[=${nextFigure}]`;
      }
      return null;
    },
    claimCited(matches: (attributes: Record<string, unknown>) => boolean): string | null {
      const movedCited = claimCitedFromRemovedPool(snapshots, matches);
      if (!movedCited) return null;
      nextCitation += 1;
      movedCitations.set(nextCitation, movedCited);
      return `[${nextCitation}]`;
    },
    commit(): Selection {
      if (removedPool && snapshots) {
        for (let i = 0; i < removedPool.length; i++) {
          const target = removedPool[i];
          const snap = snapshots[i];
          if (target && snap) for (const key of snap.named) target.named.add(key);
        }
      }
      if (movedCitations.size === 0 && addedFootnotes.length === 0 && addedFigures.length === 0) {
        return selection;
      }
      return {
        ...selection,
        footnotes: [...selection.footnotes, ...addedFootnotes],
        figures: [...selection.figures, ...addedFigures],
        ...(movedCitations.size > 0 && { movedCitations }),
        ...(movedFootnotes.size > 0 && { movedFootnotes }),
      };
    },
  };
}

/** Records used handles belonging to `selection` itself (excluding markers claimed from `removedPool`). */
export function markOwnRewriteHandles(
  kept: readonly string[],
  selection: Selection,
  named: Set<string>,
): void {
  for (const marker of kept) {
    const n = Number(/\d+/.exec(marker)?.[0]);
    if (marker.startsWith("[^") && n <= selection.footnotes.length) named.add(`note:${n}`);
    else if (marker.startsWith("[=") && n <= selection.figures.length) named.add(`figure:${n}`);
    else if (
      !marker.startsWith("[^") &&
      !marker.startsWith("[=") &&
      n <= selection.citations.length
    )
      named.add(`kept:${n}`);
  }
}

export interface HandleKeeps {
  selection: KeptSelection;
  named: Set<string>;
  removedPool?: readonly RemovedKeepsEntry[];
  strict?: boolean;
}

export type NewBlockHandleResult =
  | { readonly status: "claimed"; readonly keep: ClaimedKeep & { moved?: boolean } }
  | { readonly status: "inert" }
  | { readonly status: "refuse"; readonly duplicate: boolean };

/** Resolves a `[kept:n]`, `[note:n]`, or `[figure:n]` handle from `keeps` or its `removedPool`. */
export function claimNewBlockHandle(
  keeps: HandleKeeps | undefined,
  handle: string,
  context = "",
): NewBlockHandleResult {
  const read = /^\[(note|kept|figure):(\d+)(?: [^\]\n]*)?\]$/.exec(handle);
  if (!keeps || !read) return { status: "refuse", duplicate: false };
  const kind = (read[1] ?? "kept") as KeptHandleKind;
  const rawNumber = read[2] ?? "";
  const n = Number(rawNumber);
  const key = handleKey(kind, n);
  const own: ClaimedKeep =
    kind === "note"
      ? { footnote: keeps.selection.footnotes[n - 1] }
      : kind === "figure"
        ? { figure: keeps.selection.figures[n - 1] }
        : { citation: keeps.selection.citations[n - 1] };
  const hasOwn = Boolean(own.footnote ?? own.citation ?? own.figure);
  if (
    hasOwn &&
    !keeps.named.has(key) &&
    poolBeatsOwn(keeps.removedPool, keeps.selection.plain, kind, n, context)
  ) {
    const moved = claimFromRemovedPool(keeps.removedPool, kind, n, context);
    if (moved) return { status: "claimed", keep: { ...moved, moved: true } };
  }
  if (hasOwn && !keeps.named.has(key)) {
    keeps.named.add(key);
    return { status: "claimed", keep: own };
  }
  const moved = claimFromRemovedPool(keeps.removedPool, kind, n, context);
  if (moved) return { status: "claimed", keep: { ...moved, moved: true } };
  const duplicate = hasOwn || hasHandleInPool(keeps.removedPool, kind, n);
  if (duplicate && !keeps.strict && kind !== "figure" && isLeadingZeroHandle(rawNumber))
    return { status: "inert" };
  return { status: "refuse", duplicate };
}

/** Records a removed paragraph's kept nodes into `pool` for section moves and merges. */
export function noteRemovedKeeps(
  pool: RemovedKeepsEntry[],
  at: number,
  selection: KeptSelection,
  named: Set<string>,
  plain: string,
): void {
  pool.push({ at, selection, named, words: wordSetOf(plain) });
}

/** Attaches `removedPool` onto an addition/replace `keeps` object when any paragraph was removed. */
export function attachRemovedPool<K extends { removedPool?: readonly RemovedKeepsEntry[] }>(
  keeps: K | undefined,
  removedPool: readonly RemovedKeepsEntry[],
  empty?: () => K,
): K | undefined {
  if (removedPool.length === 0) return keeps;
  const base = keeps ?? empty?.();
  return base ? { ...base, removedPool } : undefined;
}

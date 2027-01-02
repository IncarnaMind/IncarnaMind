/**
 * Formatting-carry helpers for sentences and textblocks moved from other Blocks changed or
 * removed in the same `propose_changes` call.
 */
import type { NodeJSON } from "../../shared/blockJson";
import { sentenceSpans } from "../../shared/sentences";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  FOOTNOTE_NODE,
  PROPOSAL_ATTRIBUTE,
  type ProposalAttribute,
} from "../api";
import { plainWordsOf } from "../proposals/diff";
import { matchSentenceRun } from "./droppedSentenceMatch";
import {
  carryKeptFormattingInTokens,
  EMPHASIS_MARKS,
  type FormattingNewToken,
  type FormattingOldToken,
  isWordText,
} from "./keptFormatting";
import { POOL_WIN_SHARE } from "./movedKeeps";
import type { MovedSentenceIndex } from "./movedSentenceIndex";
import type { MovedSentencePlan, SourceBlock, SourceSentence } from "./swappedBlocks";

export interface MovedBlockPool {
  readonly targetAt: number | null;
  readonly ownSentences: readonly SourceSentence[];
  readonly index: MovedSentenceIndex;
}

/** Resolves per-textblock moved source tokens for `carryKeptFormattingInBlocks`. */
export function resolveMovedBlockSources(
  textblocks: readonly NodeJSON[],
  movedPool: MovedBlockPool | undefined,
): Map<number, { tokens: readonly FormattingOldToken[]; keepEmphasis: boolean }> {
  const blockMoved = new Map<
    number,
    { tokens: readonly FormattingOldToken[]; keepEmphasis: boolean }
  >();
  if (!movedPool || movedPool.index.sources.length === 0) return blockMoved;
  for (let b = 0; b < textblocks.length; b++) {
    const tb = textblocks[b];
    if (!tb) continue;
    let plain = "";
    let hasExplicitEmphasis = false;
    for (const child of tb.content ?? []) {
      if (child.type === "text" && child.text) {
        plain += child.text;
        if (child.marks?.some((m) => EMPHASIS_MARKS.has(m.type))) hasExplicitEmphasis = true;
      }
    }
    const match = movedPool.index.match(movedPool.targetAt, movedPool.ownSentences, plain);
    if (match.allFromOther && match.otherTokens.length > 0) {
      blockMoved.set(b, { tokens: match.otherTokens, keepEmphasis: !hasExplicitEmphasis });
    }
  }
  return blockMoved;
}

/**
 * Carries kept marks and User ownership for a hunk when one or more sentences came from another
 * Block in the same call; returns `null` when standard hunk carry should run.
 */
export function carryMovedHunk<T extends FormattingNewToken>(
  movedSources: MovedSentencePlan | undefined,
  added: readonly T[],
  keepEmphasis: boolean,
  fallback: (slice: readonly T[]) => T[],
  used?: Set<FormattingOldToken>,
): T[] | null {
  if (!movedSources?.hasAnyOther) return null;
  if (movedSources.allFromOther) {
    return (
      carryKeptFormattingInTokens(movedSources.otherTokens, [added], keepEmphasis, {
        keepChecks: true,
        used,
      })[0] ?? [...added]
    );
  }
  let plain = "";
  const offsets: { from: number; to: number }[] = [];
  for (const tok of added) {
    const from = plain.length;
    plain += tok.text ?? " ";
    offsets.push({ from, to: plain.length });
  }
  const rawSpans = sentenceSpans(plain);
  const spans = rawSpans.length > 0 ? rawSpans : [{ from: 0, to: plain.length }];
  const usedEntries = new Set<number>();
  const out: T[] = [];
  let cursor = 0;
  for (const span of spans) {
    const startIdx = cursor;
    while (cursor < added.length && (offsets[cursor]?.from ?? 0) < span.to) cursor += 1;
    const slice = added.slice(startIdx, cursor);
    if (slice.length === 0) continue;
    const words = plainWordsOf(plain.slice(span.from, span.to));
    let bestIdx = -1;
    let bestShare = 0;
    if (words.length > 0) {
      for (let i = 0; i < movedSources.bySentence.length; i++) {
        if (usedEntries.has(i)) continue;
        const entry = movedSources.bySentence[i];
        if (!entry?.tokens) continue;
        const matched = matchSentenceRun(entry.words, {
          ownerAt: null,
          words,
          used: new Array<boolean>(words.length).fill(false),
        });
        if (!matched) continue;
        const share = matched.matchedOutIndices.length / Math.max(entry.words.length, words.length);
        if (share >= POOL_WIN_SHARE && share > bestShare) {
          bestShare = share;
          bestIdx = i;
        }
      }
    }
    const bestTokens = bestIdx >= 0 ? movedSources.bySentence[bestIdx]?.tokens : null;
    if (bestTokens) {
      usedEntries.add(bestIdx);
      out.push(
        ...(carryKeptFormattingInTokens(bestTokens, [slice], keepEmphasis, {
          keepChecks: true,
          used,
        })[0] ?? slice),
      );
    } else {
      out.push(...fallback(slice));
    }
  }
  if (cursor < added.length) out.push(...fallback(added.slice(cursor)));
  return out;
}

export function keptHunkSplitPoint(
  oldTokens: readonly { key: string; text?: string }[],
  newTokens: readonly { key: string; text?: string }[],
  hunk: { oldFrom: number; oldTo: number; newFrom: number; newTo: number },
  k: number,
): number {
  if (hunk.newFrom >= hunk.newTo || k + 1 >= hunk.oldTo) return hunk.newTo;
  const leftKeys = new Set<string>();
  for (let i = hunk.oldFrom; i < k; i++) {
    const t = oldTokens[i];
    if (t && isWordText(t.text)) leftKeys.add(t.key);
  }
  const rightKeys = new Set<string>();
  for (let i = k + 1; i < hunk.oldTo; i++) {
    const t = oldTokens[i];
    if (t && isWordText(t.text)) rightKeys.add(t.key);
  }
  const n = hunk.newTo - hunk.newFrom;
  const prefLeft = new Array<number>(n + 1).fill(0);
  const suffRight = new Array<number>(n + 1).fill(0);
  for (let i = 0; i < n; i++) {
    const t = newTokens[hunk.newFrom + i];
    prefLeft[i + 1] = (prefLeft[i] ?? 0) + (t && isWordText(t.text) && leftKeys.has(t.key) ? 1 : 0);
  }
  for (let i = n - 1; i >= 0; i--) {
    const t = newTokens[hunk.newFrom + i];
    suffRight[i] =
      (suffRight[i + 1] ?? 0) + (t && isWordText(t.text) && rightKeys.has(t.key) ? 1 : 0);
  }
  let bestCut = n;
  let bestScore = (prefLeft[n] ?? 0) + (suffRight[n] ?? 0);
  for (let i = 0; i < n; i++) {
    const score = (prefLeft[i] ?? 0) + (suffRight[i] ?? 0);
    if (score > bestScore) {
      bestScore = score;
      bestCut = i;
    }
  }
  return hunk.newFrom + bestCut;
}

/** Tags copied footnotes inside an inserted Block with its Proposal so Reject drops them without touching User-authored footnotes. */
export function markCopiedFootnotes(node: NodeJSON, proposal: ProposalAttribute): NodeJSON {
  const content = node.content?.map((child) => markCopiedFootnotes(child, proposal));
  if (node.type === FOOTNOTE_NODE) {
    return {
      ...node,
      attrs: { ...node.attrs, [PROPOSAL_ATTRIBUTE]: proposal },
      ...(content && { content }),
    };
  }
  return content ? { ...node, content } : node;
}

/** Attaches `movedPool` to `keeps` when `index` holds enough changed/removed Blocks. */
export function withMovedBlockPool<K extends { movedPool?: MovedBlockPool }>(
  keeps: K | undefined,
  targetAt: number | null,
  ownSentences: readonly SourceSentence[],
  index: MovedSentenceIndex,
  minSources = 1,
): K | undefined {
  if (!keeps || index.sources.length < minSources) return keeps;
  return { ...keeps, movedPool: { targetAt, ownSentences, index } };
}

/** Resolves `movedPool` and extended `removedPool` for a `replace` or `add` in `writeChanges`. */
export function movedKeepsForWrite<
  K extends {
    removedPool?: readonly import("./movedKeeps").RemovedKeepsEntry[];
    movedPool?: MovedBlockPool;
  },
>(params: {
  targetAt: number | null;
  text: string;
  ownSource: SourceBlock | undefined;
  movedIndex: MovedSentenceIndex;
  removedPool: readonly import("./movedKeeps").RemovedKeepsEntry[];
  baseKeeps: K | undefined;
  emptyKeeps?: () => K;
  attach: (
    keeps: K | undefined,
    pool: readonly import("./movedKeeps").RemovedKeepsEntry[],
    empty?: () => K,
  ) => K | undefined;
  extendPool: (
    pool: readonly import("./movedKeeps").RemovedKeepsEntry[],
    matched: readonly SourceBlock[],
  ) => readonly import("./movedKeeps").RemovedKeepsEntry[];
}): K | undefined {
  const {
    targetAt,
    text,
    ownSource,
    movedIndex,
    removedPool,
    baseKeeps,
    emptyKeeps,
    attach,
    extendPool,
  } = params;
  const minSources = targetAt === null ? 1 : 2;
  const ownSentences = ownSource?.sentences ?? [];
  const moved =
    text !== "" && movedIndex.sources.length >= minSources
      ? movedIndex.match(targetAt, ownSentences, text)
      : undefined;
  const attached = attach(
    baseKeeps,
    extendPool(removedPool, moved?.matchedSources ?? []),
    emptyKeeps,
  );
  return withMovedBlockPool(attached, targetAt, ownSentences, movedIndex, minSources);
}

export const withoutProposal = (node: NodeJSON): NodeJSON => ({
  ...node,
  attrs: Object.fromEntries(
    Object.entries(node.attrs ?? {}).filter(([key]) => key !== PROPOSAL_ATTRIBUTE),
  ),
});

/** `node` with an id of its own, and each Citation and footnote in it one of its own too. */
export function withIdsOf(node: NodeJSON, newId: () => string): NodeJSON {
  const owned =
    node.type === CITATION_NODE ||
    node.type === FOOTNOTE_NODE ||
    node.type === CALCULATED_FIGURE_NODE;
  return {
    ...node,
    ...(owned && { attrs: { ...node.attrs, [BLOCK_ID_ATTRIBUTE]: newId() } }),
    ...(node.content && { content: node.content.map((each) => withIdsOf(each, newId)) }),
  };
}

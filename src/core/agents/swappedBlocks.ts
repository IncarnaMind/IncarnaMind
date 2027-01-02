/**
 * Matches sentences in a `propose_changes` call against other Blocks changed or removed in the
 * same call using `#5466`'s `POOL_WIN_SHARE` (0.6) and `matchSentenceRun`, so swapped or moved
 * paragraphs, headings, and lists keep their own look, sources, and User ownership.
 */
import * as Y from "yjs";
import { LISTS } from "../../shared/emptiedLists";
import { sentenceSpans } from "../../shared/sentences";
import type { BlockKind } from "../api";
import { kindOf, readBlockMarker } from "../proposals/blockKinds";
import { plainWordsOf } from "../proposals/diff";
import { inlineFormulaClose } from "../proposals/inlineFormula";
import type { Selection } from "../proposals/write";
import { matchSentenceRun } from "./droppedSentenceMatch";
import type { FormattingOldToken } from "./keptFormatting";
import { listItemOf } from "./listKindChanges";
import { POOL_WIN_SHARE, type RemovedKeepsEntry } from "./movedKeeps";
import type { KeptSelection } from "./movedKeepsTally";

export interface SourceSentence {
  readonly words: readonly string[];
  readonly tokens: readonly FormattingOldToken[];
  readonly plain: string;
}

export interface SourceBlock {
  readonly at: number;
  readonly element: Y.XmlElement;
  readonly kind: BlockKind;
  readonly selection: Selection;
  readonly keeps: { selection: KeptSelection; named: Set<string> };
  readonly sentences: readonly SourceSentence[];
  readonly allTokens: readonly FormattingOldToken[];
}

export interface MovedSentenceMatch {
  readonly words: readonly string[];
  readonly tokens: readonly FormattingOldToken[] | null;
}

export interface MovedSentencePlan {
  readonly hasAnyOther: boolean;
  readonly allFromOther: boolean;
  readonly matchedSources: readonly SourceBlock[];
  readonly otherTokens: readonly FormattingOldToken[];
  readonly bySentence: readonly MovedSentenceMatch[];
}

function splitTokensIntoSentences(tokens: readonly FormattingOldToken[]): SourceSentence[] {
  let plain = "";
  const offsets: { from: number; to: number; token: FormattingOldToken }[] = [];
  for (const token of tokens) {
    const from = plain.length;
    if (token.text !== undefined) plain += token.text;
    else plain += " ";
    offsets.push({ from, to: plain.length, token });
  }
  const rawSpans = sentenceSpans(plain);
  const spans = rawSpans.length > 0 ? rawSpans : [{ from: 0, to: plain.length }];
  const sentences: SourceSentence[] = [];
  for (const span of spans) {
    const slice = plain.slice(span.from, span.to).trim();
    const words = plainWordsOf(slice);
    if (words.length === 0) continue;
    const sentTokens = offsets
      .filter((entry) => entry.to > span.from && entry.from < span.to)
      .map((entry) => entry.token);
    sentences.push({ words, tokens: sentTokens, plain: slice });
  }
  return sentences;
}

export function sourceBlockOf(
  at: number,
  element: Y.XmlElement,
  selection: Selection,
  keeps: { selection: KeptSelection; named: Set<string> },
): SourceBlock {
  const allTokens = selection.segments.flatMap((s) => s.tokens);
  return {
    at,
    element,
    kind: kindOf(element),
    selection,
    keeps,
    sentences: splitTokensIntoSentences(allTokens),
    allTokens,
  };
}

function stripInlineFormulas(text: string): string {
  if (!text.includes("$")) return text;
  const empty = new Set<string>();
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "$" && text[i - 1] !== "\\") {
      const close = inlineFormulaClose(text, i + 1, empty, true);
      if (close > i + 1) {
        out += " ";
        i = close + 1;
        continue;
      }
    }
    out += text[i];
    i += 1;
  }
  return out;
}

export function stripMarkdownForMatch(text: string): string {
  return stripInlineFormulas(
    text
      .split("\n")
      .map((line) => {
        const trimmed = line.trimStart();
        const marker = readBlockMarker(trimmed);
        return marker ? trimmed.slice(marker.length) : line;
      })
      .join("\n")
      .replace(/\[(?:kept|note|figure):[^\]]*\]/g, " ")
      .replace(/\[cite:[^\]]*\]/g, " "),
  )
    .replace(/\\([\\*_[\]`~])/g, "$1")
    .replace(/\u2060/g, "")
    .replace(/(\*\*|__|~~|\*|`)/g, "");
}

function sentenceShare(oldWords: readonly string[], newWords: readonly string[]): number {
  if (oldWords.length === 0 || newWords.length === 0) return 0;
  const matched = matchSentenceRun(oldWords, {
    ownerAt: null,
    words: newWords,
    used: new Array<boolean>(newWords.length).fill(false),
  });
  if (!matched) return 0;
  return matched.matchedOutIndices.length / Math.max(oldWords.length, newWords.length);
}

/**
 * Compares each sentence of `newText` against `ownSentences` and against every other Block in
 * `allSources`. A sentence matching another Block at `>= POOL_WIN_SHARE` (0.6) and better than
 * its own Block takes its look, source, and User ownership from that Block and nothing from its own.
 */
export function matchMovedSentences(
  targetAt: number | null,
  ownSentences: readonly SourceSentence[],
  newText: string,
  allSources: readonly SourceBlock[],
): MovedSentencePlan {
  const cleaned = stripMarkdownForMatch(newText).trim();
  if (cleaned === "" || allSources.length === 0) {
    return {
      hasAnyOther: false,
      allFromOther: false,
      matchedSources: [],
      otherTokens: [],
      bySentence: [],
    };
  }
  const rawSpans = sentenceSpans(cleaned);
  const spans = rawSpans.length > 0 ? rawSpans : [{ from: 0, to: cleaned.length }];
  const matchedSet = new Set<SourceBlock>();
  const usedSentences = new Set<SourceSentence>();
  const matchedSources: SourceBlock[] = [];
  const otherTokens: FormattingOldToken[] = [];
  const bySentence: MovedSentenceMatch[] = [];
  let nonEmpty = 0;
  let otherCount = 0;

  for (const span of spans) {
    const piece = cleaned.slice(span.from, span.to).trim();
    const newWords = plainWordsOf(piece);
    if (newWords.length === 0) continue;
    nonEmpty += 1;

    let ownBest = 0;
    for (const own of ownSentences) {
      const share = sentenceShare(own.words, newWords);
      if (share > ownBest) ownBest = share;
    }

    let best: { source: SourceBlock; sentence: SourceSentence; share: number } | null = null;
    for (const src of allSources) {
      if (src.at === targetAt) continue;
      for (const sent of src.sentences) {
        if (usedSentences.has(sent)) continue;
        const share = sentenceShare(sent.words, newWords);
        if (share >= POOL_WIN_SHARE && share > ownBest && (!best || share > best.share)) {
          best = { source: src, sentence: sent, share };
        }
      }
    }

    if (best) {
      otherCount += 1;
      usedSentences.add(best.sentence);
      if (!matchedSet.has(best.source)) {
        matchedSet.add(best.source);
        matchedSources.push(best.source);
      }
      otherTokens.push(...best.sentence.tokens);
      bySentence.push({ words: newWords, tokens: best.sentence.tokens });
    } else {
      bySentence.push({ words: newWords, tokens: null });
    }
  }

  return {
    hasAnyOther: otherCount > 0,
    allFromOther: nonEmpty > 0 && otherCount === nonEmpty,
    matchedSources,
    otherTokens,
    bySentence,
  };
}

/** Extends `removedPool` with changed `SourceBlock`s that donated sentences to this target. */
export function movedPoolFor(
  removedPool: readonly RemovedKeepsEntry[],
  matchedSources: readonly SourceBlock[],
): readonly RemovedKeepsEntry[] {
  if (matchedSources.length === 0) return removedPool;
  const existing = new Set(removedPool.map((entry) => entry.at));
  const extra: RemovedKeepsEntry[] = [];
  for (const src of matchedSources) {
    if (existing.has(src.at)) continue;
    existing.add(src.at);
    extra.push({
      at: src.at,
      selection: src.keeps.selection,
      named: src.keeps.named,
      plain: src.selection.plain,
    });
  }
  return extra.length > 0 ? [...removedPool, ...extra].sort((a, b) => a.at - b.at) : removedPool;
}

export interface SwappedListReplacement {
  readonly at: number;
  readonly list: Y.XmlElement;
  readonly name: string;
  readonly text: string;
  readonly source: SourceBlock;
}

/**
 * Detects a list whose every item is either removed or rewritten (with no list marker) to text
 * moved from a non-list Block (paragraph, heading, or quote) in the same call, so swapping a
 * paragraph with a list turns the list into that plain Block instead of leaving it a bullet item.
 */
export function detectSwappedListToPlain(
  pending: readonly {
    readonly at: number;
    readonly element: Y.XmlElement;
    readonly name: string;
    readonly text: string;
    readonly remove: boolean;
    readonly part: unknown;
  }[],
  allSources: readonly SourceBlock[],
  sourceByAt: ReadonlyMap<number, SourceBlock>,
): { claimedAt: Set<number>; replacements: SwappedListReplacement[] } {
  const byList = new Map<Y.XmlElement, (typeof pending)[number][]>();
  for (const entry of pending) {
    const item = listItemOf(entry.element);
    const list =
      item?.parent instanceof Y.XmlElement && LISTS.has(item.parent.nodeName) ? item.parent : null;
    if (!item || !list) continue;
    byList.set(list, [...(byList.get(list) ?? []), entry]);
  }
  const claimedAt = new Set<number>();
  const replacements: SwappedListReplacement[] = [];
  for (const [list, entries] of byList) {
    if (entries.length !== list.length) continue;
    if (list.toArray().some((child) => child instanceof Y.XmlElement && child.length > 1)) {
      continue;
    }
    const rewrites = entries.filter((e) => !e.remove);
    if (rewrites.length !== 1) continue;
    const single = rewrites[0];
    if (single?.part !== "whole") continue;
    if (readBlockMarker(single.text.trimStart()) !== null) continue;
    const own = sourceByAt.get(single.at);
    const match = matchMovedSentences(single.at, own?.sentences ?? [], single.text, allSources);
    if (!match.allFromOther || match.matchedSources.length !== 1) continue;
    const donor = match.matchedSources[0];
    if (
      !donor ||
      donor.kind === "bullet" ||
      donor.kind === "numbered" ||
      donor.kind === "task" ||
      donor.kind === "task:done"
    ) {
      continue;
    }
    for (const entry of entries) claimedAt.add(entry.at);
    replacements.push({
      at: single.at,
      list,
      name: single.name,
      text: single.text,
      source: donor,
    });
  }
  return { claimedAt, replacements };
}

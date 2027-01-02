/**
 * Per-call word-overlap inverted index and match cache for `matchMovedSentences`, pruning
 * candidates whose multiset word-overlap upper bound cannot reach `POOL_WIN_SHARE` (0.6) or beat
 * the best share found so far while preserving exact tie-breaking order.
 */
import { sentenceSpans } from "../../shared/sentences";
import { plainWordsOf } from "../proposals/diff";
import { matchSentenceRun } from "./droppedSentenceMatch";
import type { FormattingOldToken } from "./keptFormatting";
import { POOL_WIN_SHARE } from "./movedKeeps";
import {
  type MovedSentenceMatch,
  type MovedSentencePlan,
  type SourceBlock,
  type SourceSentence,
  stripMarkdownForMatch,
} from "./swappedBlocks";

interface IndexedEntry {
  readonly order: number;
  readonly source: SourceBlock;
  readonly sentence: SourceSentence;
  readonly len: number;
  readonly counts: Map<string, number>;
}

interface Posting {
  readonly ids: number[];
  readonly counts: number[];
}

export interface MovedSentenceIndex {
  readonly sources: readonly SourceBlock[];
  diffCount: number;
  match(
    targetAt: number | null,
    ownSentences: readonly SourceSentence[],
    newText: string,
  ): MovedSentencePlan;
}

const EMPTY_PLAN: MovedSentencePlan = {
  hasAnyOther: false,
  allFromOther: false,
  matchedSources: [],
  otherTokens: [],
  bySentence: [],
};

const wordsEqual = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

const wordCountsOf = (words: readonly string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  return counts;
};

const multisetOverlap = (
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>,
): number => {
  let sum = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const [w, c] of small) {
    const other = large.get(w);
    if (other !== undefined) sum += c < other ? c : other;
  }
  return sum;
};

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

/** Builds a lazy per-call index and cache over `sources` for `matchMovedSentences`. */
export function createMovedSentenceIndex(sources: readonly SourceBlock[]): MovedSentenceIndex {
  let built = false;
  let entries: IndexedEntry[] = [];
  const exactByKey = new Map<string, number[]>();
  const byWord = new Map<string, Posting>();
  const countsBySentence = new Map<SourceSentence, Map<string, number>>();
  let overlap = new Int32Array(0);
  const touched: number[] = [];
  const cache = new Map<string, MovedSentencePlan>();

  const ensureBuilt = () => {
    if (built) return;
    built = true;
    entries = [];
    for (const source of sources) {
      for (const sentence of source.sentences) {
        const order = entries.length;
        const counts = wordCountsOf(sentence.words);
        entries.push({ order, source, sentence, len: sentence.words.length, counts });
        countsBySentence.set(sentence, counts);
        const key = sentence.words.join("\u0000");
        const exact = exactByKey.get(key);
        if (exact) exact.push(order);
        else exactByKey.set(key, [order]);
        for (const [word, count] of counts) {
          let posting = byWord.get(word);
          if (!posting) {
            posting = { ids: [], counts: [] };
            byWord.set(word, posting);
          }
          posting.ids.push(order);
          posting.counts.push(count);
        }
      }
    }
    overlap = new Int32Array(entries.length);
  };

  const index: MovedSentenceIndex = {
    sources,
    diffCount: 0,
    match(targetAt, ownSentences, newText) {
      const cleaned = stripMarkdownForMatch(newText).trim();
      if (cleaned === "" || sources.length === 0) return EMPTY_PLAN;
      const cacheKey = `${targetAt ?? "new"}\u0000${cleaned}`;
      const cached = cache.get(cacheKey);
      if (cached) return cached;

      ensureBuilt();
      if (entries.length === 0) return EMPTY_PLAN;

      const rawSpans = sentenceSpans(cleaned);
      const spans = rawSpans.length > 0 ? rawSpans : [{ from: 0, to: cleaned.length }];
      const matchedSet = new Set<SourceBlock>();
      const usedSentences = new Set<SourceSentence>();
      const matchedSources: SourceBlock[] = [];
      const otherTokens: FormattingOldToken[] = [];
      const bySentence: MovedSentenceMatch[] = [];
      let nonEmpty = 0;
      let otherCount = 0;

      const acceptMatch = (entry: IndexedEntry, newWords: readonly string[]) => {
        otherCount += 1;
        usedSentences.add(entry.sentence);
        if (!matchedSet.has(entry.source)) {
          matchedSet.add(entry.source);
          matchedSources.push(entry.source);
        }
        otherTokens.push(...entry.sentence.tokens);
        bySentence.push({ words: newWords, tokens: entry.sentence.tokens });
      };

      for (const span of spans) {
        const piece = cleaned.slice(span.from, span.to).trim();
        const newWords = plainWordsOf(piece);
        const newLen = newWords.length;
        if (newLen === 0) continue;
        nonEmpty += 1;

        let ownBest = 0;
        for (const own of ownSentences) {
          if (wordsEqual(own.words, newWords)) {
            ownBest = 1;
            break;
          }
        }
        if (ownBest >= 1) {
          bySentence.push({ words: newWords, tokens: null });
          continue;
        }

        const newCounts = wordCountsOf(newWords);
        for (const own of ownSentences) {
          const ownLen = own.words.length;
          const denom = ownLen > newLen ? ownLen : newLen;
          const minLen = ownLen < newLen ? ownLen : newLen;
          if (minLen / denom < POOL_WIN_SHARE || minLen / denom <= ownBest) continue;
          const ownCounts = countsBySentence.get(own) ?? wordCountsOf(own.words);
          const bound = multisetOverlap(ownCounts, newCounts) / denom;
          if (bound < POOL_WIN_SHARE || bound <= ownBest) continue;
          index.diffCount += 1;
          const share = sentenceShare(own.words, newWords);
          if (share > ownBest) ownBest = share;
          if (ownBest >= 1) break;
        }
        if (ownBest >= 1) {
          bySentence.push({ words: newWords, tokens: null });
          continue;
        }

        const exactList = exactByKey.get(newWords.join("\u0000"));
        if (exactList) {
          let exactHit: IndexedEntry | undefined;
          for (const id of exactList) {
            const entry = entries[id];
            if (entry && entry.source.at !== targetAt && !usedSentences.has(entry.sentence)) {
              exactHit = entry;
              break;
            }
          }
          if (exactHit) {
            acceptMatch(exactHit, newWords);
            continue;
          }
        }

        touched.length = 0;
        for (const [word, nCount] of newCounts) {
          const posting = byWord.get(word);
          if (!posting) continue;
          const { ids, counts } = posting;
          for (let k = 0; k < ids.length; k++) {
            const id = ids[k] as number;
            const prev = overlap[id] as number;
            if (prev === 0) touched.push(id);
            const c = counts[k] as number;
            overlap[id] = prev + (c < nCount ? c : nCount);
          }
        }

        const candidates: { entry: IndexedEntry; bound: number }[] = [];
        for (let k = 0; k < touched.length; k++) {
          const id = touched[k] as number;
          const ov = overlap[id] as number;
          overlap[id] = 0;
          const entry = entries[id];
          if (!entry || entry.source.at === targetAt || usedSentences.has(entry.sentence)) continue;
          const denom = entry.len > newLen ? entry.len : newLen;
          const bound = ov / denom;
          if (bound >= POOL_WIN_SHARE && bound > ownBest) candidates.push({ entry, bound });
        }

        candidates.sort((a, b) => b.bound - a.bound || a.entry.order - b.entry.order);

        let best: { entry: IndexedEntry; share: number } | null = null;
        for (const { entry, bound } of candidates) {
          if (
            best &&
            (bound < best.share || (bound === best.share && entry.order > best.entry.order))
          ) {
            break;
          }
          index.diffCount += 1;
          const share = sentenceShare(entry.sentence.words, newWords);
          if (
            share >= POOL_WIN_SHARE &&
            share > ownBest &&
            (!best ||
              share > best.share ||
              (share === best.share && entry.order < best.entry.order))
          ) {
            best = { entry, share };
          }
        }

        if (best) acceptMatch(best.entry, newWords);
        else bySentence.push({ words: newWords, tokens: null });
      }

      const plan: MovedSentencePlan = {
        hasAnyOther: otherCount > 0,
        allFromOther: nonEmpty > 0 && otherCount === nonEmpty,
        matchedSources,
        otherTokens,
        bySentence,
      };
      cache.set(cacheKey, plan);
      return plan;
    },
  };

  return index;
}

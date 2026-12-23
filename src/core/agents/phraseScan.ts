/**
 * The sentences of one Document that may hold a phrase, read Passage by Passage with the text
 * read for a phrase kept within a budget (#3989).
 */
import type { WindowedPassage } from "../documents/search";
import { citeSpansOf, type PassageSentenceSpan, sentenceSpansOf } from "./passageSentences";
import {
  isPureHanPhrase,
  mayHold,
  mayHoldRaw,
  type Phrase,
  type PlacedSentence,
  rawCharactersOf,
  wordSet,
} from "./phraseMatches";

export interface PhraseSentence extends PlacedSentence {
  from: WindowedPassage;
  span: PassageSentenceSpan | null;
}

/** The text read so far in a search, and when to let other work run. */
export interface ScanBudget {
  chars: number;
  ranUntil: number;
}

export interface PhraseScanLimits {
  /** The most characters one search reads. */
  maxChars: number;
  /** Passages read at a time. */
  batch: number;
  /** Milliseconds a scan runs before it lets other work, a Stop among it, through. */
  sliceMs: number;
}

/**
 * Every sentence of `documentId` in Passages that may hold one of `phrases`, or `exceeded` when
 * reading it passes the budget.
 */
export async function readPhraseSentences(
  task: {
    documentId: string;
    phrases: readonly Phrase[];
    passagesBetween: (documentId: string, from: number, to: number) => WindowedPassage[];
    repeatedOf: (previous: WindowedPassage | undefined, passage: WindowedPassage) => number;
    stopped: () => void;
  },
  budget: ScanBudget,
  limits: PhraseScanLimits,
): Promise<{ sentences: PhraseSentence[]; exceeded: boolean }> {
  const { documentId, phrases, passagesBetween, repeatedOf, stopped } = task;
  const characters = phrases.map(rawCharactersOf);
  const pureHan = phrases.map(isPureHanPhrase);
  const sentences: PhraseSentence[] = [];
  let previous: WindowedPassage | undefined;
  let order = 0;
  for (let at = 0; ; ) {
    // Let a Stop through on a long scan: the matching itself never waits (#3970).
    if (Date.now() > budget.ranUntil) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      budget.ranUntil = Date.now() + limits.sliceMs;
    }
    stopped();
    const batch = passagesBetween(documentId, at, at + limits.batch - 1);
    const first = batch[0];
    if (!first || first.position < at) break;
    for (const passage of batch) {
      const before = previous;
      previous = passage;
      const index = order;
      order += 1;
      budget.chars += passage.text.length;
      if (budget.chars > limits.maxChars) return { sentences, exceeded: true };
      let mayMatch = false;
      let needsWordSet = false;
      for (let p = 0; p < phrases.length; p += 1) {
        const raw = characters[p];
        if (!raw || !mayHoldRaw(passage.text, raw)) continue;
        if (pureHan[p]) {
          mayMatch = true;
          break;
        }
        needsWordSet = true;
      }
      if (!mayMatch) {
        if (!needsWordSet) continue;
        const words = wordSet(passage.text);
        if (!phrases.some((phrase) => mayHold(words, phrase))) continue;
      }
      // A sentence too long for a handle still holds its phrase: it is counted, never shown.
      const handled = new Map(
        citeSpansOf(passage.text, passage.documentKind).map((span) => [span.start, span]),
      );
      // Each sentence by its place: what a Passage repeats of the one before is read once (#3970).
      const repeats = repeatedOf(before, passage);
      const end = passage.text.trimEnd().length;
      for (const each of sentenceSpansOf(passage.text, {
        requireWord: true,
        documentKind: passage.documentKind,
      })) {
        sentences.push({
          text: each.text,
          overlap: each.end <= repeats ? "repeated" : each.start < repeats ? "runsOn" : "new",
          passage: index,
          endsPassage: each.end >= end,
          quotable: handled.has(each.start),
          from: passage,
          span: handled.get(each.start) ?? null,
        });
      }
    }
    const last = batch.at(-1);
    if (!last || last.position < at) break;
    at = last.position + 1;
  }
  return { sentences, exceeded: false };
}

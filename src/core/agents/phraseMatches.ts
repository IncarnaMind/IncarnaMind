/**
 * The sentences of many Documents that hold any of a few phrases (#3970): one search answers a
 * request that needs the same facts from each Document, as a reader finds them by their words.
 */

/** The most phrases one search takes. */
export const MAX_PHRASES = 8;
/** The longest phrase, in characters. */
export const MAX_PHRASE_CHARS = 200;
/** The sentences shown for each phrase in one Document; the rest are counted. */
export const SHOWN_PER_PHRASE = 3;

/** Text as a phrase is matched in it: case and runs of white space set aside. */
export function matchable(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, " ").trim();
}

/** What one Document holds of the phrases. */
export interface DocumentHits<S> {
  /** The sentences shown, in reading order. */
  shown: S[];
  /** How many more sentences hold a phrase, past `SHOWN_PER_PHRASE` for each. */
  more: number;
  /** The index of each phrase no sentence holds. */
  missing: number[];
}

/**
 * The sentences, in reading order, that hold any of `phrases` (each `matchable`): a sentence the
 * same as one already kept, or inside it, as Passages that overlap repeat it, counts once.
 */
export function documentHits<S extends { text: string }>(
  sentences: Iterable<S>,
  phrases: readonly string[],
): DocumentHits<S> {
  const counts = phrases.map(() => 0);
  const kept: string[] = [];
  const shown: S[] = [];
  let more = 0;
  for (const sentence of sentences) {
    const words = matchable(sentence.text);
    const holds = phrases.flatMap((phrase, index) => (words.includes(phrase) ? [index] : []));
    if (holds.length === 0 || kept.some((each) => each.includes(words))) continue;
    kept.push(words);
    for (const index of holds) counts[index] = (counts[index] ?? 0) + 1;
    if (holds.some((index) => (counts[index] ?? 0) <= SHOWN_PER_PHRASE)) shown.push(sentence);
    else more += 1;
  }
  return {
    shown,
    more,
    missing: counts.flatMap((count, index) => (count === 0 ? [index] : [])),
  };
}

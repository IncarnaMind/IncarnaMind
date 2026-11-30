/**
 * The sentences of many Documents that hold any of a few phrases (#3970): one search answers a
 * request that needs the same facts from each Document, as a reader finds them by their words. A
 * phrase is the words such sentences share: a sentence holds it with its words in order, a figure,
 * a name or a few words between them, so a phrase written as a sentence with what changes left out
 * still finds every such sentence.
 */

/** The most phrases one search takes. */
export const MAX_PHRASES = 8;
/** The most parts those phrases make once each is taken apart at its sentence ends. */
export const MAX_PHRASE_PARTS = 16;
/** The longest phrase, in characters. */
export const MAX_PHRASE_CHARS = 400;
/** The sentences shown for each phrase in one Document; the rest are counted. */
export const SHOWN_PER_PHRASE = 3;
/**
 * How many sentences kept just before a sentence it is looked for inside: more than an overlap
 * between Passages holds, so a repeat is still found, and the work stays linear.
 */
const OVERLAP_SENTENCES = 64;
/** The most words between two of a phrase's in a sentence that holds it: a figure, a name. */
const MAX_GAP = 4;

/** A word, a number with its separators (84,871 or 79.6), or one Chinese or Japanese character. */
const WORD =
  /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+(?:[.,'’](?:(?!\p{Script=Han})[\p{L}\p{N}])+)*/gu;
/** Words a phrase needn't find in a sentence. */
const STOP_WORDS = new Set(
  (
    "a an the of in on at to for by with from and or its it is are was were be this that these " +
    "those their his her our we they as 的 了"
  ).split(" "),
);
/** Where a phrase is taken apart: the end of a sentence it holds. */
const PHRASE_ENDS = /(?<=[.!?])\s+|[。！？；;\n]+/u;
const TRAILING = /[\s.!?。！？;；,，:：]+$/u;

/** Text as a phrase is matched in it: case and runs of white space set aside. */
export function matchable(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, " ").trim();
}

function wordsOf(text: string): string[] {
  return text.toLowerCase().match(WORD) ?? [];
}

/** A phrase as it is matched: its words in a row, and those a sentence must hold in order. */
export interface Phrase {
  text: string;
  plain: string;
  words: readonly string[];
}

/**
 * The phrases a search looks for: each given phrase taken apart at its sentence ends, every part
 * once; a part with no word to find is left out.
 */
export function phrasesFrom(given: readonly string[]): Phrase[] {
  const phrases = new Map<string, Phrase>();
  for (const each of given) {
    for (const part of each.split(PHRASE_ENDS)) {
      const text = part.replace(TRAILING, "").trim();
      const all = wordsOf(text);
      const words = all.filter((word) => !STOP_WORDS.has(word));
      const kept = words.length > 0 ? words : all;
      if (kept.length === 0 || phrases.has(kept.join(" "))) continue;
      phrases.set(kept.join(" "), { text, plain: matchable(text), words: kept });
    }
  }
  return [...phrases.values()];
}

/** Whether `words` hold each of `phrase` in order, at most `MAX_GAP` others between two of them. */
function heldInOrder(words: readonly string[], phrase: readonly string[]): boolean {
  let reached: number[] = [];
  for (const [index, word] of phrase.entries()) {
    const next: number[] = [];
    for (const [at, each] of words.entries()) {
      if (each !== word) continue;
      if (index === 0 || reached.some((before) => at > before && at - before - 1 <= MAX_GAP)) {
        next.push(at);
      }
    }
    if (next.length === 0) return false;
    reached = next;
  }
  return true;
}

/** The words of a Passage, for `mayHold`. */
export function wordSet(text: string): Set<string> {
  return new Set(wordsOf(text));
}

/** Whether a Passage's words could hold the phrase in one of its sentences. */
export function mayHold(passage: ReadonlySet<string>, phrase: Phrase): boolean {
  return phrase.words.every((word) => passage.has(word));
}

/** How a sentence holds a phrase: 0 its words in a row, 1 in order with others between. */
function rankOf(plain: string, words: readonly string[], phrase: Phrase): 0 | 1 | null {
  if (plain.includes(phrase.plain)) return 0;
  return heldInOrder(words, phrase.words) ? 1 : null;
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
 * The sentences, in reading order, that hold any of `phrases`: for each phrase those that hold its
 * words in a row first. A sentence the same as one already kept counts once, and so does one inside
 * a sentence kept just before it, as Passages that overlap repeat it.
 */
export function documentHits<S extends { text: string }>(
  sentences: Iterable<S>,
  phrases: readonly Phrase[],
): DocumentHits<S> {
  const seen = new Set<string>();
  const recent: string[] = [];
  const found: { sentence: S; holds: { index: number; rank: 0 | 1 }[] }[] = [];
  for (const sentence of sentences) {
    const plain = matchable(sentence.text);
    const words = wordsOf(sentence.text);
    const holds = phrases.flatMap((phrase, index) => {
      const rank = rankOf(plain, words, phrase);
      return rank === null ? [] : [{ index, rank }];
    });
    if (holds.length === 0 || seen.has(plain)) continue;
    if (recent.some((each) => each.includes(plain))) continue;
    seen.add(plain);
    recent.push(plain);
    if (recent.length > OVERLAP_SENTENCES) recent.shift();
    found.push({ sentence, holds });
  }
  const chosen = new Set<number>();
  for (const index of phrases.keys()) {
    const holders = found.flatMap((each, at) =>
      each.holds.flatMap((hold) => (hold.index === index ? [{ at, rank: hold.rank }] : [])),
    );
    holders.sort((a, b) => a.rank - b.rank || a.at - b.at);
    for (const holder of holders.slice(0, SHOWN_PER_PHRASE)) chosen.add(holder.at);
  }
  const shown = found.flatMap((each, at) => (chosen.has(at) ? [each.sentence] : []));
  return {
    shown,
    more: found.length - shown.length,
    missing: [...phrases.keys()].filter(
      (index) => !found.some((each) => each.holds.some((hold) => hold.index === index)),
    ),
  };
}

/**
 * The sentences of many Documents that hold any of a few phrases (#3970): one search answers a
 * request that needs the same facts from each Document, as a reader finds them by their words. A
 * phrase is the words such sentences share: a sentence holds it with its words in order, a figure,
 * a name or a few words between them, so a phrase written as a sentence with what changes left out
 * still finds every such sentence.
 */

import { normaliseText, rawForms } from "../../shared/text";

/** The most phrases one search takes. */
export const MAX_PHRASES = 8;
/** The most parts those phrases make once each is taken apart at its sentence ends. */
export const MAX_PHRASE_PARTS = 16;
/** The longest phrase, in characters. */
export const MAX_PHRASE_CHARS = 400;
/** The sentences shown for each phrase in one Document; the rest are counted. */
export const SHOWN_PER_PHRASE = 3;
/** The most words between two of a phrase's in a sentence that holds it: a figure, a name. */
const MAX_GAP = 4;

/** A word, a number with its separators (84,871 or 79.6), or one Chinese or Japanese character. */
const WORD =
  /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+(?:[.,'’](?:(?!\p{Script=Han})[\p{L}\p{N}])+)*/gu;
const HAN_CHARACTER = /^\p{Script=Han}$/u;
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

/**
 * What `normaliseText` may change in text besides folding its white space: anything but printable
 * ASCII and white space, the backtick, which becomes a quote mark, and a hyphen that ends a line.
 */
const RENORMALISED = /[^\t\n\v\f\r\x20-\x5f\x61-\x7e]|-[ \t]*[\n\r\v\f]/;

/**
 * Text as a phrase is matched in it, by the one normaliser quotes are matched by: full-width forms,
 * quote marks and runs of white space folded, case set aside ("O’Brien" reads "o'brien", "２０２５"
 * "2025"). Only matching reads it so: what is shown stays word for word.
 */
export function matchable(text: string): string {
  // Normalising every Passage was most of a phrase search over a large Library (#3970).
  if (!RENORMALISED.test(text)) return text.replace(/\s+/g, " ").trim().toLowerCase();
  return normaliseText(text).toLowerCase();
}

function wordsOf(text: string): string[] {
  return matchable(text).match(WORD) ?? [];
}

/** A phrase as it is matched: its words in a row, and those a sentence must hold in order. */
export interface Phrase {
  text: string;
  plain: string;
  words: readonly string[];
}

/** What one search takes of the phrases it is given (#4033). */
export interface TakenPhrases {
  /** The phrases it looks for, in order. */
  phrases: Phrase[];
  /** How many of the given phrases it looks for whole, from the first. */
  whole: number;
  /** Whether it looks for the first sentences of the next given phrase, which alone has more. */
  inPart: boolean;
}

/**
 * The phrases a search looks for: each given phrase taken apart at its sentence ends, every part
 * once; a part with no word to find is left out. It takes the given phrases whole and in order, at
 * most `MAX_PHRASES` of them and `MAX_PHRASE_PARTS` parts, or the first parts of one that alone
 * has more; the rest wait for another call. `textOf` is asked only of those it reaches.
 */
export function phrasesFrom<T>(given: readonly T[], textOf: (each: T) => string): TakenPhrases {
  const phrases = new Map<string, Phrase>();
  let whole = 0;
  for (const each of given.slice(0, MAX_PHRASES)) {
    const parts = new Map<string, Phrase>();
    for (const part of textOf(each).split(PHRASE_ENDS)) {
      const text = part.replace(TRAILING, "").trim();
      const all = wordsOf(text);
      const words = all.filter((word) => !STOP_WORDS.has(word));
      const kept = words.length > 0 ? words : all;
      const key = kept.join(" ");
      if (kept.length === 0 || phrases.has(key) || parts.has(key)) continue;
      parts.set(key, { text, plain: matchable(text), words: kept });
    }
    if (phrases.size + parts.size > MAX_PHRASE_PARTS) {
      if (phrases.size > 0) break;
      return { phrases: [...parts.values()].slice(0, MAX_PHRASE_PARTS), whole, inPart: true };
    }
    for (const [key, part] of parts) phrases.set(key, part);
    whole += 1;
  }
  return { phrases: [...phrases.values()], whole, inPart: false };
}

/** Whether `words` hold each of `phrase` in order, at most `MAX_GAP` others between two of them. */
function heldInOrder(words: readonly string[], phrase: readonly string[]): boolean {
  let reached: number[] = [];
  for (const [index, word] of phrase.entries()) {
    const next: number[] = [];
    // `reached` is in order, so a place too far behind one word is too far behind the next.
    let from = 0;
    for (const [at, each] of words.entries()) {
      if (each !== word) continue;
      if (index === 0) {
        next.push(at);
        continue;
      }
      while (from < reached.length && at - (reached[from] ?? at) - 1 > MAX_GAP) from += 1;
      const before = reached[from];
      if (before !== undefined && before < at) next.push(at);
    }
    if (next.length === 0) return false;
    reached = next;
  }
  return true;
}

/** Each Chinese character a phrase's sentences must hold, as the forms text may give it in. */
export function rawCharactersOf(phrase: Phrase): readonly (readonly string[])[] {
  return [...new Set(phrase.words.filter((word) => HAN_CHARACTER.test(word)))].map(rawForms);
}

/**
 * Whether a Passage's own text could hold a phrase of these characters (`rawCharactersOf`), before
 * it is normalised: most of a scan of Chinese was normalising Passages that can't (#3989).
 */
export function mayHoldRaw(text: string, characters: readonly (readonly string[])[]): boolean {
  return characters.every((forms) => forms.some((form) => text.includes(form)));
}

/** The words of a Passage, for `mayHold`. */
export function wordSet(text: string): Set<string> {
  return new Set(wordsOf(text));
}

/** Whether a Passage's words could hold the phrase in one of its sentences. */
export function mayHold(passage: ReadonlySet<string>, phrase: Phrase): boolean {
  return phrase.words.every((word) => passage.has(word));
}

/** A letter or digit that runs on into the next one as one word: Chinese characters never do. */
const JOINS = /(?!\p{Script=Han})[\p{L}\p{N}]/u;
/** What `WORD` keeps inside one word between letters or digits, as in 4,200 or 79.6. */
const INSIDE = /[.,'’]/u;

/** Whether the word at `at` in `text` runs on from `step` (-1 or 1) of it, as `WORD` reads it. */
function runsOn(text: string, at: number, step: -1 | 1): boolean {
  const next = text[at + step] ?? "";
  return JOINS.test(next) || (INSIDE.test(next) && JOINS.test(text[at + 2 * step] ?? ""));
}

/** Whether `plain` holds `phrase` whole at a place where it neither starts nor ends inside a word. */
function heldWhole(plain: string, phrase: string): boolean {
  const opens = JOINS.test(phrase.at(0) ?? "");
  const closes = JOINS.test(phrase.at(-1) ?? "");
  for (let at = plain.indexOf(phrase); at >= 0; at = plain.indexOf(phrase, at + 1)) {
    const end = at + phrase.length - 1;
    if (!(opens && runsOn(plain, at, -1)) && !(closes && runsOn(plain, end, 1))) return true;
  }
  return false;
}

/** How a sentence holds a phrase: 0 its words in a row, 1 in order with others between. */
function rankOf(plain: string, words: readonly string[], phrase: Phrase): 0 | 1 | null {
  if (heldWhole(plain, phrase.plain)) return 0;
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
 * Where a sentence stands to the text its Passage repeats from the one before: wholly inside it,
 * so read already; running on past it, so the Passage before held only its start; or past it.
 */
export type Overlap = "repeated" | "runsOn" | "new";

/**
 * A sentence by its place: its Passage's order in the Document, and whether it ends that Passage;
 * `quotable` when it is short enough to be shown with its handle.
 */
export interface PlacedSentence {
  text: string;
  overlap: Overlap;
  passage: number;
  endsPassage: boolean;
  quotable: boolean;
}

/**
 * The sentences, in reading order, that hold any of `phrases`: for each phrase those short enough to
 * quote that hold its words in a row first, the rest counted. Each place counts once: a sentence the Passage before already held is left
 * out, and one that runs on past it takes the place of its start there (#3970). The same words at
 * two places are two sentences.
 */
export function documentHits<S extends PlacedSentence>(
  sentences: Iterable<S>,
  phrases: readonly Phrase[],
): DocumentHits<S> {
  const found: { sentence: S; holds: { index: number; rank: 0 | 1 }[] }[] = [];
  for (const sentence of sentences) {
    if (sentence.overlap === "repeated") continue;
    const last = found.at(-1)?.sentence;
    if (
      sentence.overlap === "runsOn" &&
      last?.endsPassage &&
      last.passage === sentence.passage - 1
    ) {
      found.pop();
    }
    const plain = matchable(sentence.text);
    const words = plain.match(WORD) ?? [];
    const holds = phrases.flatMap((phrase, index) => {
      const rank = rankOf(plain, words, phrase);
      return rank === null ? [] : [{ index, rank }];
    });
    if (holds.length > 0) found.push({ sentence, holds });
  }
  const chosen = new Set<number>();
  for (const index of phrases.keys()) {
    const holders = found.flatMap((each, at) =>
      each.sentence.quotable
        ? each.holds.flatMap((hold) => (hold.index === index ? [{ at, rank: hold.rank }] : []))
        : [],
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

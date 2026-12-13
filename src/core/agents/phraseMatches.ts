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
/** One word in gap units: CJK particles (`的`, `了`) take half a word so `了 南通 市 的 6` fits beside English `-ed` and `'s`. */
const WORD_UNIT = 2;
const MAX_GAP_UNITS = MAX_GAP * WORD_UNIT;
/** Max word-unit gap when a dropped slot caused two separate words to segment as one word in the phrase (e.g. `每股` vs `每10股`). */
const MAX_SPLIT_WORD_GAP = 2 * WORD_UNIT;

/** A word, a number with its separators (84,871 or 79.6), or one Chinese or Japanese character. */
const WORD =
  /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+(?:[.,'’](?:(?!\p{Script=Han})[\p{L}\p{N}])+)*/gu;
const HAN_ANY = /\p{Script=Han}/u;
const HAN_CHARACTER = /^\p{Script=Han}$/u;
const NON_SPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const CJK_PARTICLES = new Set(["的", "了"]);
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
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

interface WordToken {
  word: string;
  wordStart: number;
  wordEnd: number;
  startsWord: boolean;
  endsWord: boolean;
  segment: number;
}

function tokenisePlain(plain: string): WordToken[] {
  if (!NON_SPACED.test(plain)) {
    const matched = plain.match(WORD) ?? [];
    return matched.map((word, index) => ({
      word,
      wordStart: index * WORD_UNIT,
      wordEnd: (index + 1) * WORD_UNIT,
      startsWord: true,
      endsWord: true,
      segment: index,
    }));
  }
  const tokens: WordToken[] = [];
  let units = 0;
  let segIndex = 0;
  for (const part of segmenter.segment(plain)) {
    if (!part.isWordLike) continue;
    const text = part.segment;
    if (HAN_ANY.test(text)) {
      const pieces = text.match(WORD) ?? [];
      if (pieces.length === 0) continue;
      const cost = CJK_PARTICLES.has(text) ? 1 : WORD_UNIT;
      const wordStart = units;
      const wordEnd = units + cost;
      units = wordEnd;
      const segment = segIndex++;
      for (let i = 0; i < pieces.length; i += 1) {
        const word = pieces[i];
        if (word === undefined) continue;
        tokens.push({
          word,
          wordStart,
          wordEnd,
          startsWord: i === 0,
          endsWord: i === pieces.length - 1,
          segment,
        });
      }
      continue;
    }
    const pieces = text.includes("_") ? (text.match(WORD) ?? []) : [text];
    for (const word of pieces) {
      const wordStart = units;
      const wordEnd = units + WORD_UNIT;
      units = wordEnd;
      tokens.push({
        word,
        wordStart,
        wordEnd,
        startsWord: true,
        endsWord: true,
        segment: segIndex++,
      });
    }
  }
  return tokens;
}

function wordsOf(text: string): string[] {
  return tokenisePlain(matchable(text)).map((token) => token.word);
}

/** A phrase as it is matched: its words in a row, and those a sentence must hold in order. */
export interface Phrase {
  text: string;
  plain: string;
  words: readonly string[];
  /** Whether `words[i]` belongs to the same segmented word in the phrase as `words[i - 1]`. */
  sameWord: readonly boolean[];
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
      const plain = matchable(text);
      const all = tokenisePlain(plain);
      const filtered = all.filter((token) => !STOP_WORDS.has(token.word));
      const kept = filtered.length > 0 ? filtered : all;
      const words = kept.map((token) => token.word);
      const key = words.join(" ");
      if (words.length === 0 || phrases.has(key) || parts.has(key)) continue;
      const sameWord = kept.map(
        (token, index) => index > 0 && token.segment === kept[index - 1]?.segment,
      );
      parts.set(key, { text, plain, words, sameWord });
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

/** Gap units between `tokens[before]` and `tokens[at]`, counting any skipped prefix or suffix inside a segment. */
function gapUnits(tokens: readonly WordToken[], before: number, at: number): number {
  if (at === before + 1) return 0;
  const prev = tokens[before];
  const token = tokens[at];
  if (!prev || !token) return Number.POSITIVE_INFINITY;
  if (prev.segment === token.segment) return WORD_UNIT;
  let gap = Math.max(0, token.wordStart - prev.wordEnd);
  if (!prev.endsWord) gap += WORD_UNIT;
  if (!token.startsWord) gap += WORD_UNIT;
  return gap;
}

/**
 * Whether `tokens` hold each of `phrase` in order, at most `MAX_GAP` words between different words
 * of the phrase, while characters of the same multi-character CJK word stay together (or split
 * only across clean whole-word boundaries by a short slot).
 */
function heldInOrder(tokens: readonly WordToken[], phrase: Phrase): boolean {
  let reached: number[] = [];
  for (const [index, word] of phrase.words.entries()) {
    const next: number[] = [];
    const tight = phrase.sameWord[index] === true;
    const maxUnits = tight ? MAX_SPLIT_WORD_GAP : MAX_GAP_UNITS;
    let from = 0;
    for (let at = 0; at < tokens.length; at += 1) {
      const token = tokens[at];
      if (!token || token.word !== word) continue;
      if (index === 0) {
        next.push(at);
        continue;
      }
      while (from < reached.length) {
        const candidate = reached[from];
        if (
          candidate === undefined ||
          candidate >= at ||
          gapUnits(tokens, candidate, at) <= maxUnits
        ) {
          break;
        }
        from += 1;
      }
      if (!tight) {
        const before = reached[from];
        if (before !== undefined && before < at && gapUnits(tokens, before, at) <= maxUnits) {
          next.push(at);
        }
        continue;
      }
      for (let k = from; k < reached.length; k += 1) {
        const before = reached[k];
        if (before === undefined || before >= at) break;
        const prev = tokens[before];
        if (
          at === before + 1 ||
          (prev?.endsWord && token.startsWord && gapUnits(tokens, before, at) <= MAX_SPLIT_WORD_GAP)
        ) {
          next.push(at);
          break;
        }
      }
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

/** Whether every word of `phrase` is a Han character, so `mayHoldRaw` already checks every word. */
export function isPureHanPhrase(phrase: Phrase): boolean {
  return phrase.words.length > 0 && phrase.words.every((word) => HAN_CHARACTER.test(word));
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
function rankOf(plain: string, tokensOf: () => readonly WordToken[], phrase: Phrase): 0 | 1 | null {
  if (heldWhole(plain, phrase.plain)) return 0;
  if (!phrase.words.every((word) => plain.includes(word))) return null;
  return heldInOrder(tokensOf(), phrase) ? 1 : null;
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
    let tokens: WordToken[] | undefined;
    const tokensOf = () => {
      if (tokens === undefined) tokens = tokenisePlain(plain);
      return tokens;
    };
    const holds = phrases.flatMap((phrase, index) => {
      const rank = rankOf(plain, tokensOf, phrase);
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

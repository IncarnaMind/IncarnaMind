/**
 * Keyword search terms (ADR-0009): text is normalised, its traditional
 * Chinese characters are read as simplified ones, then it is split into words
 * with `Intl.Segmenter`, which finds the words in Chinese and Japanese text
 * too. The FTS5 index stores the words joined by spaces, so its default
 * `unicode61` tokenizer sees the same words; queries go through the same steps,
 * minus a short list of stopwords, an English possessive's "'s" and the
 * space-joined run of single Han characters that stands for a split name (see
 * `keywordTerms`). `Intl.Segmenter` uses the ICU data bundled
 * with Node and Electron, so this adds no dependency.
 *
 * The characters are folded one by one, by the Citation check's table
 * (../../shared/hanVariants), before the text is split, so both scripts split
 * into the same words: split first, "聯合國大會" is one word and "联合国大会"
 * three, and the evaluation's Chinese fixtures, turned into traditional
 * characters by OpenCC, gave 7% other Chinese words than in simplified ones.
 * Only the index and the queries are folded: a Passage's stored text, which
 * Citations quote and the viewer shows, keeps the characters it was written in.
 */
import { SIMPLIFIED } from "../../shared/hanVariants";
import { normaliseText } from "../../shared/text";

// The "zh" locale makes ICU use its Chinese and Japanese dictionary; other scripts split as usual.
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const sentenceSegmenter = new Intl.Segmenter("zh", { granularity: "sentence" });

/** Keeps a pasted paragraph from becoming a huge query. */
const MAX_TERMS = 64;

// Generic stopwords: function words and question words, not tuned to any evaluation set.
const STOPWORDS: ReadonlySet<string> = new Set([
  ..."a an and are as at be by can could did do does for from had has have how i in into is it its of on or should than that the their them then there these they this those to was were what when where which who why will with would you your about".split(
    " ",
  ),
  ..."的 了 是 在 和 与 及 或 什么 哪 哪些 多少 如何 怎么 怎样 为什么 吗 呢 吧 这个 那个 这 那 一个 分别 时 时候 里 中 上 对 把 被 有 都 要 会 能 可以 谁 为 每 个".split(
    " ",
  ),
]);

/** The blocks the traditional characters of `SIMPLIFIED` are in: CJK Unified Ideographs and Extension A. */
const HAN = /[\u3400-\u9fff]/g;

/** Text with each traditional Chinese character read as its simplified one. */
const simplified = (text: string) => text.replace(HAN, (char) => SIMPLIFIED.get(char) ?? char);

/** The words in normalised text, folded to simplified characters and lowercased, in order. */
function words(normalised: string): string[] {
  const found: string[] = [];
  for (const segment of segmenter.segment(simplified(normalised))) {
    if (segment.isWordLike) found.push(segment.segment.toLowerCase());
  }
  return found;
}

/** What the keyword index stores for a piece of text: its words, joined by spaces. */
export function keywordText(text: string): string {
  return words(normaliseText(text)).join(" ");
}

/** Whether a word (lowercased, as `keywordText` gives it) is left out of searches. */
export const isStopword = (word: string) => STOPWORDS.has(word);

/** A single Han character: the segmenter's pieces of a name it has no word for. */
const SINGLE_HAN = /^[㐀-鿿]$/;

/** An English possessive: "costco's" (curly apostrophes are straight by now). */
const POSSESSIVE = /^(.+)'s$/;

const MAX_BOUNDED_QUERY_CHARS = 2_000;

function scanTerms(
  query: string,
  maxTerms: number,
  alsoLeftOut?: ReadonlySet<string>,
): { normalised: string; terms: string[]; cutoff: number | null } {
  const normalised = normaliseText(query);
  const terms: string[] = [];
  const seen = new Set<string>();
  let cutoff: number | null = null;
  const pushTerm = (term: string, endOffset: number) => {
    if (seen.has(term) || seen.size >= maxTerms) return;
    seen.add(term);
    terms.push(term);
    if (seen.size >= maxTerms) cutoff = endOffset;
  };
  let run: string[] = [];
  let runEnd = 0;
  const endRun = () => {
    if (run.length > 0) pushTerm(run.join(" "), runEnd);
    run = [];
  };
  for (const segment of segmenter.segment(simplified(normalised))) {
    if (!segment.isWordLike) {
      endRun();
      if (seen.size >= maxTerms) break;
      continue;
    }
    const word = segment.segment.toLowerCase().replace(POSSESSIVE, "$1");
    const segEnd = segment.index + segment.segment.length;
    if (STOPWORDS.has(word) || alsoLeftOut?.has(word)) {
      endRun();
      if (seen.size >= maxTerms) break;
    } else if (SINGLE_HAN.test(word)) {
      run.push(word);
      runEnd = segEnd;
    } else {
      endRun();
      pushTerm(word, segEnd);
      if (seen.size >= maxTerms) break;
    }
  }
  endRun();
  return { normalised, terms, cutoff };
}

/**
 * The words a search looks for: each distinct word of the query that isn't a
 * stopword, in order. An English possessive is searched without its "'s": the
 * index stores "costco's" as the tokens "costco" and "s", so "costco" finds it,
 * and a Passage that says "Costco" too. A run of single Han characters (a name
 * the segmenter split, 五|粮|液) is one term, those characters joined by spaces:
 * a phrase that matches the same run in the index. `alsoLeftOut`: words left out besides the stopwords.
 */
export function keywordTerms(query: string, alsoLeftOut?: ReadonlySet<string>): string[] {
  return scanTerms(query, MAX_TERMS, alsoLeftOut).terms;
}

const ASKS = /[?？]["'”’」』）)\]]*$/;

/**
 * What a long request asks past the terms `kept` from its start: its questions, or its sentences
 * when it has none, the last ones up to `maxTerms` between them.
 */
function askedLate(query: string, kept: readonly string[], maxTerms: number): string {
  const sentences = [...sentenceSegmenter.segment(query)]
    .map((each) => each.segment.trim())
    .filter((sentence) => sentence !== "");
  const questions = sentences.filter((sentence) => ASKS.test(sentence));
  const known = new Set(kept);
  const late: string[] = [];
  const terms = new Set<string>();
  for (const sentence of (questions.length > 0 ? questions : sentences).reverse()) {
    const own = scanTerms(sentence, maxTerms).terms;
    if (own.every((term) => known.has(term))) continue;
    if (late.length > 0 && new Set([...terms, ...own]).size > maxTerms) break;
    for (const term of own) terms.add(term);
    late.unshift(sentence);
  }
  return late.join("\n");
}

/** The start of `text` that holds its first `maxTerms` terms, with those terms. */
function boundedStart(text: string, maxTerms: number): { text: string; terms: string[] } {
  const { normalised, terms, cutoff } = scanTerms(text, maxTerms);
  return { text: cutoff === null ? normalised : normalised.slice(0, cutoff), terms };
}

/** The terms alone, a line each, leaving out those that would pass the character limit. */
function joinedTerms(terms: readonly string[]): string {
  let joined = "";
  for (const term of terms) {
    const line = term.replaceAll(" ", "");
    if (joined.length + line.length < MAX_BOUNDED_QUERY_CHARS) joined += `${line}\n`;
  }
  return joined.trimEnd();
}

/**
 * Bounds a pasted search query by distinct term count rather than position, so repeated
 * boilerplate collapses once and emojis stay whole (#4915). Past `MAX_TERMS`, a question late in
 * the request, or its end when it asks none, takes up to half of the terms; what stands between and
 * isn't a question isn't searched for (#4936).
 */
export function boundClosestQuery(query: string): string {
  const { normalised, terms, cutoff } = scanTerms(query, MAX_TERMS);
  if (terms.length === 0) return normalised.length <= MAX_BOUNDED_QUERY_CHARS ? query : "";
  if (cutoff === null) {
    return query.length <= MAX_BOUNDED_QUERY_CHARS ? query : joinedTerms(terms);
  }
  const half = Math.floor(MAX_TERMS / 2);
  const late = askedLate(query, terms, half);
  if (late === "") {
    return cutoff <= MAX_BOUNDED_QUERY_CHARS ? normalised.slice(0, cutoff) : joinedTerms(terms);
  }
  const end = boundedStart(late, half);
  const start = boundedStart(query, MAX_TERMS - end.terms.length);
  const bounded = `${start.text}\n${end.text}`;
  return bounded.length <= MAX_BOUNDED_QUERY_CHARS
    ? bounded
    : joinedTerms([...new Set([...start.terms, ...end.terms])]);
}

/** A number of four digits or more, with commas in threes or without. */
const NUMBER = /^(?:\d{1,3}(?:,\d{3})+|\d{4,})(?:\.\d+)?$/;
export const withoutCommas = (word: string) =>
  NUMBER.test(word) ? word.replaceAll(",", "") : null;

/** A number written the other way: 41,250 for 41250, and 41250 for 41,250; null for any other word. */
export function otherForm(word: string): string | null {
  const plain = withoutCommas(word);
  if (plain === null || plain !== word) return plain;
  const [whole = "", ...decimals] = word.split(".");
  return [whole.replace(/\B(?=(?:\d{3})+$)/g, ","), ...decimals].join(".");
}

/** A hyphenated word of non-CJK letters (e.g. "self-reported") in normalised query text. */
const HYPHEN_WORD = /\b\p{L}+(?:-\p{L}+)+\b/gu;

const quoted = (term: string) => `"${term.replaceAll('"', '""')}"`;

/**
 * A multi-character Chinese word (`南京`) also matches as a prefix (`南京市`) so Check and AI
 * search don't miss words segmented as longer compounds; a space-joined single-Han run (`五 粮 液`)
 * stays exact.
 */
const TWO_PLUS_HAN = /^[\u3400-\u9fff]{2,}$/;
const ASCII_WORD = /^[a-z]{3,}$/;

/** Regular English singular/plural counterparts of an ASCII word, with no custom word list. */
function englishCounterparts(word: string): string[] {
  if (!ASCII_WORD.test(word) || STOPWORDS.has(word)) return [];
  const out: string[] = [];
  if (/[^aeiou]y$/.test(word)) out.push(`${word.slice(0, -1)}ies`);
  else if (/(?:s|x|z|ch|sh)$/.test(word)) out.push(`${word}es`);
  else out.push(`${word}s`);
  if (word.length >= 4 && word.endsWith("ies")) out.push(`${word.slice(0, -3)}y`);
  else if (word.length >= 5 && /(?:ches|shes|xes|zes|sses)$/.test(word))
    out.push(word.slice(0, -2));
  else if (word.length >= 4 && word.endsWith("s") && !/(?:ss|us|is)$/.test(word)) {
    out.push(word.slice(0, -1));
  }
  return out.filter((each) => each !== word && !STOPWORDS.has(each));
}

/** Formats precomputed `keywordTerms` into an FTS5 OR query, or null when empty. */
export function keywordQueryFromTerms(terms: readonly string[]): string | null {
  if (terms.length === 0) return null;
  const parts: string[] = [];
  const seen = new Set<string>();
  const add = (expr: string) => {
    if (!seen.has(expr)) {
      seen.add(expr);
      parts.push(expr);
    }
  };
  for (const term of terms) {
    add(TWO_PLUS_HAN.test(term) ? `${quoted(term)}*` : quoted(term));
    const other = otherForm(term);
    if (other !== null) add(quoted(other));
    for (const alt of englishCounterparts(term)) add(quoted(alt));
  }
  return parts.join(" OR ");
}

/**
 * The FTS5 query for a search: each of its terms (see `keywordTerms`) as a
 * phrase, any of them. Null when nothing is left to search for.
 */
export function keywordQuery(query: string): string | null {
  const terms = keywordTerms(query);
  const extra: string[] = [];
  for (const match of normaliseText(query).matchAll(HYPHEN_WORD)) {
    const joined = match[0].replaceAll("-", "").toLowerCase();
    if (joined && !terms.includes(joined) && !extra.includes(joined)) extra.push(joined);
  }
  return keywordQueryFromTerms(extra.length > 0 ? [...terms, ...extra] : terms);
}

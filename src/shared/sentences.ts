/**
 * The sentences of a paragraph's text, as checks and note health count them
 * (#96): read by the core from the Mind's Yjs document and by the editor
 * from its own, the same way. In that text an inline node (a Citation, a
 * formula, a footnote) is one U+FFFC and a line break is "\n", so offsets
 * are the core's `TextPlace` offsets.
 */

import { recordCiteSpans } from "../core/recordCites/parser";
import { citedCases } from "./caseCitations";
import { NAME_REACH, SOURCE_NUMBER, segmentsOf, startsAName, stopGoesOn } from "./sentenceStops";
import { onOneLine, wrapsAsSpaces } from "./wrappedLines";

/** An inline node in a paragraph's text. */
export const INLINE_NODE = "￼";

/** Where a sentence is in its paragraph's text, without the spaces around it. */
export interface SentenceSpan {
  from: number;
  to: number;
}

/** A footnote's number after a sentence's full stop: "…visits.¹ The service…". */
const NOTE_NUMBER = /(?<=[.!?。！？]["'”’)）」』]?)[¹²³⁰⁴-⁹]+/gu;

const isSpace = (char: string | undefined) => char !== undefined && /\s/u.test(char);

/**
 * Holds a letter or a digit: a stray mark or a lone Citation isn't a sentence. A browser's PDF
 * writes some Chinese characters as radicals, which are Han but not letters.
 */
export const hasWords = (text: string) => /[\p{L}\p{N}\p{Script=Han}]/u.test(text);

/** The number or letter typed before a heading or a list's line ("1. Summary", "2.1. 全年", "II. Use"): it says nothing to check. */
const LINE_NUMBER = /^(?:\d{1,3}(?:\.\d{1,3})*|[A-Za-z]|[IVXivx]+)[.．]$/u;

/** Whether the words from `from` to `to` only number the line they start, with more of it to come. */
export const numbersItsLine = (text: string, from: number, to: number) =>
  LINE_NUMBER.test(text.slice(from, to)) &&
  text.slice(text.lastIndexOf("\n", from) + 1, from).trim() === "" &&
  hasWords(text.slice(to).split("\n", 1)[0] ?? "");

/** The words a brief puts before its cites: "See also Smith Dep. 45:3–12." */
const CITATION_SIGNAL =
  /\b(?:see|also|cf|accord|but|e\.g|compare|with|and|generally|contra)\b\.?,?/giu;

/** Whether a sentence holds record cites and nothing else ("Smith Dep. 45:3–12.", "Id."), the cites it holds being `cites`. */
function onlyRecordCites(text: string, from: number, to: number, cites: readonly SentenceSpan[]) {
  if (cites.length === 0) return false;
  let rest = "";
  let at = from;
  for (const cite of cites) {
    rest += text.slice(at, Math.max(at, cite.from));
    at = Math.max(at, cite.to);
  }
  rest += text.slice(at, to);
  return !hasWords(rest.replace(CITATION_SIGNAL, ""));
}

const CHINESE = /\p{Script=Han}/u;
const LETTER = /\p{L}/u;
const FULL_STOP = /[.!?。！？]/u;
const CHINESE_FULL_STOP = /[。！？]/u;
const ENGLISH_STOP_AT_END = /[.!?][^.!?\p{L}\p{N}\n。！？]*$/u;
const PAIRED_MARKS = new Map([
  ["“", "”"],
  ['"', '"'],
  ["‘", "’"],
  ["「", "」"],
  ["『", "』"],
  ["（", "）"],
  ["(", ")"],
  ["《", "》"],
]);
const CHINESE_MARKS = new Set(["「", "『", "（", "《"]);
// Chinese puts a sentence's own full stop outside the brackets or title marks inside it.
const NEVER_END_A_SENTENCE = new Set(["（", "(", "《"]);
const ENGLISH_MARKS = new Set(["“", '"', "‘", "("]);
const WORD_CHARACTER = /[\p{L}\p{N}]/u;

interface Enclosed extends SentenceSpan {
  lastStopEndsSentence: boolean;
  /** Its last sentence has a Citation of its own inside it: so has each before it that has one. */
  citesItsSentences: boolean;
}

const STOP = /[.!?。！？]/u;

/** Whether a Citation's marker stands right before or right after the stop at `at`. */
const citedAt = (text: string, at: number) =>
  text.charAt(at - 1) === INLINE_NODE || text.charAt(at + 1) === INLINE_NODE;

/**
 * Whether the quotation or bracket from `from` to `to` (its closing mark) ends its last
 * sentence with a Citation of its own, inside it: "(Revenue rose[^1]. Costs fell[^2].)".
 */
function citesItsSentences(text: string, from: number, to: number): boolean {
  for (let at = to - 1; at > from; at--) {
    const char = text.charAt(at);
    if (STOP.test(char)) return citedAt(text, at);
    if (char !== INLINE_NODE && !isSpace(char)) return false;
  }
  return false;
}

function inChineseSentence(text: string, open: number, close: number | null): boolean {
  if (CHINESE_MARKS.has(text.charAt(open))) return true;
  for (let at = open - 1; at >= 0; at--) {
    const char = text.charAt(at);
    if (LETTER.test(char)) return CHINESE.test(char);
    if (FULL_STOP.test(char)) break;
  }
  // A quotation that starts its sentence ("“…”是原话。") is in the language of what follows it.
  for (let at = (close ?? text.length) + 1; at < text.length; at++) {
    const char = text.charAt(at);
    if (LETTER.test(char)) return CHINESE.test(char);
    if (FULL_STOP.test(char)) return CHINESE_FULL_STOP.test(char);
  }
  return false;
}

function spaceBeforeNextWord(text: string, at: number): boolean {
  let spaced = false;
  for (let next = at; next < text.length; next++) {
    const char = text.charAt(next);
    if (isSpace(char)) spaced = true;
    else if (char !== INLINE_NODE) return spaced && hasWords(char);
  }
  return false;
}

/** An apostrophe between two letters of a word ("didn’t") closes no quotation; Chinese has none. */
const apostrophe = (text: string, at: number) =>
  [text.charAt(at - 1), text.charAt(at + 1)].every(
    (char) => LETTER.test(char) && !CHINESE.test(char),
  );

/** Whether a space comes after `at` and then anything more: a new sentence, whatever it opens with. */
function spaceBeforeMore(text: string, at: number): boolean {
  let spaced = false;
  for (let next = at; next < text.length; next++) {
    const char = text.charAt(next);
    if (isSpace(char)) spaced = true;
    else if (char !== INLINE_NODE) return spaced;
  }
  return false;
}

function closingMark(text: string, at: number, close: string, end: number): number | null {
  const open = text.charAt(at);
  let depth = 0;
  for (let next = at + 1; next < end; next++) {
    const char = text.charAt(next);
    if (char === close && (close === "’" || close === "'") && apostrophe(text, next)) continue;
    if (char === close) {
      if (depth === 0) return next;
      depth--;
    } else if (char === open) depth++;
  }
  return null;
}

/**
 * Whether a straight double quote at `open` and one at `close` open and close a quotation: the
 * first stands before a word and the second after one. A straight mark closed nowhere on its
 * line, or one that starts another quotation, leaves the plain split.
 */
function quotesAPair(text: string, open: number, close: number): boolean {
  if (text.charAt(open) !== '"') return true;
  const before = text.charAt(open - 1);
  const after = text.charAt(close + 1);
  return !WORD_CHARACTER.test(before) && !WORD_CHARACTER.test(after);
}

function enclosedQuotations(text: string): Enclosed[] {
  const chinese = CHINESE.test(text);
  const sentenceEnds = /[。！？\n]/gu;
  const found: Enclosed[] = [];
  let sentenceEnd = -1;
  for (let at = 0; at < text.length; at++) {
    const open = text.charAt(at);
    const mark = PAIRED_MARKS.get(open);
    if (mark === undefined) continue;
    if (sentenceEnd <= at) {
      sentenceEnds.lastIndex = at + 1;
      sentenceEnd = sentenceEnds.exec(text)?.index ?? text.length;
    }
    // A mark not closed before its sentence's own full stop or line break quotes up to it: a
    // straight mark would otherwise pair with the next sentence's.
    const close = closingMark(text, at, mark, sentenceEnd);
    if (chinese && inChineseSentence(text, at, close)) {
      // "…six weeks.” 我们同意…": Chinese leaves no space inside a sentence, so one after a
      // quoted sentence starts the next.
      const lastStopEndsSentence =
        close !== null && !NEVER_END_A_SENTENCE.has(open) && spaceBeforeNextWord(text, close + 1);
      const to = close ?? sentenceEnd;
      found.push({
        from: at,
        to,
        lastStopEndsSentence,
        citesItsSentences: citesItsSentences(text, at, to),
      });
      at = close ?? sentenceEnd;
    } else if (
      close !== null &&
      ENGLISH_MARKS.has(open) &&
      quotesAPair(text, at, close) &&
      // A single mark before a word ("‘90s", "‘Twas") stands for an apostrophe, and one after a
      // plural ("tenants’") closes nothing: a quoted sentence ends at a stop inside its marks.
      (open !== "‘" || !WORD_CHARACTER.test(text.charAt(close - 1)))
    ) {
      // English closes a quoted sentence inside its marks, so the stop that is the quotation's
      // last character ends its sentence when a space comes before the next word (#3019).
      found.push({
        from: at,
        to: close,
        lastStopEndsSentence: spaceBeforeMore(text, close + 1),
        citesItsSentences: citesItsSentences(text, at, close),
      });
      at = close;
    } else if (close !== null && !(open === '"' && ENGLISH_MARKS.has(open))) at = close;
  }
  return found;
}

/**
 * The sentences of a paragraph's text, in order. A Citation's marker right
 * after a sentence's full stop ("…quarter.[1] Next") belongs to that
 * sentence, though the segmenter starts the next one at it. A court
 * decision's citation stays in one sentence: the segmenter ends one at the
 * "v." and at the "(Tex." inside it. So does a record cite, which the
 * segmenter ends at "Dep." or "Compl."; and a sentence of record cites alone
 * belongs to the sentence before it, the one it supports (#1709). A Chinese
 * sentence that quotes English, in quotation marks, brackets or a title, ends
 * at its own 。, not at a full stop inside them; a quoted sentence that a
 * space follows ends it, as “…six weeks.” 我们同意… does (#3009). An English
 * sentence that quotes two sentences, in quotation marks or brackets, is one
 * sentence too: a stop inside a closed quotation ends nothing, and the one
 * that is its last character ends it when a space comes next (#3019). A line
 * wrapped by hand goes on in the next (#5021).
 */
export const sentenceSpans = (written: string, figures: readonly number[] = []): SentenceSpan[] =>
  spansOf(wrapsAsSpaces(written), figures, false);

/** `sentenceSpans` of a Document's own text, a PDF's say, whose line breaks its reader has judged. */
export const sentenceSpansByLine = (written: string): SentenceSpan[] => spansOf(written, [], false);

/** `sentenceSpans` as checks cut before #5013 and #5021: where the results they left are. */
export const earlierSentenceSpans = (
  written: string,
  figures: readonly number[] = [],
): SentenceSpan[] => spansOf(written, figures, true);

function spansOf(written: string, figures: readonly number[], earlier: boolean): SentenceSpan[] {
  // Read as a Citation's marker is: it belongs to the sentence it follows.
  const asMarker = (mark: string) => INLINE_NODE.repeat(mark.length);
  const noted = written.replace(NOTE_NUMBER, asMarker);
  const text = earlier ? noted : noted.replace(SOURCE_NUMBER, asMarker);
  if (figures.length > 0) {
    const characters = text.split("");
    for (const at of figures) if (characters[at] === INLINE_NODE) characters[at] = "0";
    return spansOf(characters.join(""), [], earlier);
  }
  const decisions = citedCases(text);
  const records = recordCiteSpans(text);
  // The cites come in order, so each segment looks at the one place they have reached, not at all
  // of them (#2523).
  const unbrokenCitations: SentenceSpan[] = [...decisions, ...records].sort(
    (a, b) => a.from - b.from,
  );
  const decisionStarts = new Set(decisions.map((each) => each.from));
  const spans: SentenceSpan[] = [];
  let citationAt = 0;
  const overlapsCitation = (previousTo: number, from: number): boolean => {
    while ((unbrokenCitations[citationAt]?.to ?? Number.POSITIVE_INFINITY) <= from) citationAt++;
    const citation = unbrokenCitations[citationAt];
    return citation !== undefined && citation.from < previousTo;
  };
  const enclosures = enclosedQuotations(text);
  let enclosedAt = 0;
  const goesOnPast = (stop: number): boolean => {
    while ((enclosures[enclosedAt]?.to ?? Number.POSITIVE_INFINITY) <= stop) enclosedAt++;
    const enclosed = enclosures[enclosedAt];
    if (enclosed === undefined || enclosed.from >= stop) return false;
    // Each quoted sentence with a Citation of its own is a sentence (#3019).
    if (enclosed.citesItsSentences && citedAt(text, stop)) return false;
    return !enclosed.lastStopEndsSentence || hasWords(text.slice(stop, enclosed.to));
  };
  let englishStop: number | null = null;
  for (const { from: start, to: end } of segmentsOf(text, earlier)) {
    let from = start;
    let to = end;
    const previous = spans.at(-1);
    while (from < to && (text[from] === INLINE_NODE || isSpace(text[from]))) {
      if (text[from] === INLINE_NODE && previous) previous.to = from + 1;
      from++;
    }
    while (to > from && isSpace(text[to - 1])) to--;
    const before = previous && text.slice(previous.from, previous.to);
    const joined =
      before !== undefined &&
      (stopGoesOn(before, text.slice(from, from + NAME_REACH), {
        nextLine: text.slice(previous?.to, from).includes("\n"),
        startsDecision: decisionStarts.has(from),
        earlier,
      }) ||
        (englishStop !== null && goesOnPast(englishStop)));
    if (numbersItsLine(text, from, to) && (earlier || !startsAName(text, from))) {
      englishStop = null;
      continue;
    }
    if (previous && joined && from < to) previous.to = to;
    else if (previous && overlapsCitation(previous.to, from)) {
      previous.to = to;
    } else if (from < to && hasWords(text.slice(from, to))) spans.push({ from, to });
    else if (previous && from < to) previous.to = to;
    const stop = ENGLISH_STOP_AT_END.exec(text.slice(start, end));
    englishStop = stop ? start + stop.index : null;
  }
  const kept: SentenceSpan[] = [];
  let recordAt = 0;
  for (const span of spans) {
    while ((records[recordAt]?.from ?? Number.POSITIVE_INFINITY) < span.from) recordAt++;
    const inside: SentenceSpan[] = [];
    let scan = recordAt;
    let after: number | null = null;
    while ((records[scan]?.from ?? Number.POSITIVE_INFINITY) <= span.to) {
      const record = records[scan];
      if (!record) break;
      if (record.to <= span.to) inside.push(record);
      // A cite that starts where this sentence ends may be inside the next one, which starts there
      // too when no space stands between them.
      else if (record.from === span.to && after === null) after = scan;
      scan++;
    }
    recordAt = after ?? scan;
    const previous = kept.at(-1);
    if (previous && onlyRecordCites(text, span.from, span.to, inside)) previous.to = span.to;
    else kept.push(span);
  }
  return kept;
}

const SENTENCE_END = new RegExp(`[.!?。！？]["'”’)）\\]】${INLINE_NODE}\\s]*$`, "u");

/**
 * Whether the text of an Analysis table's caption line only names its table, as a heading does
 * (#2378): one sentence at most, none ended ("Sales vs. budget" ends none), and no number typed
 * beside the marker. A sentence or a figure the User types into the line is read, checked and
 * counted as any is.
 */
export function onlyNamesItsTable(text: string): boolean {
  if (/\p{N}/u.test(text)) return false;
  const spans = sentenceSpans(text);
  return (
    spans.length <= 1 && !spans.some((span) => SENTENCE_END.test(text.slice(span.from, span.to)))
  );
}

/** The text of a sentence as checks compare it: without inline nodes, spaces collapsed. */
export const comparableSentence = (text: string): string =>
  text.replaceAll(INLINE_NODE, "").replace(/\s+/gu, " ").trim();

/** The words of the sentence at `span` of a paragraph's text, on one line. */
export const wordsAt = (text: string, { from, to }: SentenceSpan): string =>
  onOneLine(text.slice(from, to));

/** The longest sentence Cite… starts with: a paragraph without a full stop gives its last words. */
const LONGEST_START = 400;

/**
 * The sentence being written (#281): the last of the text before the caret,
 * which may not have its full stop yet; empty when nothing is written. Inline
 * nodes are left out, as the words around them are what is searched.
 */
export function lastSentence(text: string): string {
  const spans = sentenceSpans(text);
  const last = spans.at(-1);
  if (!last) return "";
  const sentence = wordsAt(text, last).replaceAll(INLINE_NODE, "").trim();
  if (sentence.length <= LONGEST_START) return sentence;
  const tail = sentence.slice(-LONGEST_START);
  const word = tail.search(/\s/u);
  return word === -1 ? tail : tail.slice(word + 1).trim();
}

/**
 * A sentence as a check's own "edited" comparison reads it. Tidy's changes alone — a space
 * between Chinese and Latin, and a comma's width — are not an edit; the sentence it shows
 * keeps the text as written.
 */
export const comparableCheckSentence = (text: string): string =>
  comparableSentence(text)
    .replace(/(?<=\p{Script=Han})\s+(?=[A-Za-z0-9])|(?<=[A-Za-z0-9])\s+(?=\p{Script=Han})/gu, "")
    .replace(/，/g, ",");

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’.,-]*/gu;

/** How many words a sentence has, and how many characters of Chinese, Japanese or Korean. */
export function wordsIn(text: string): { words: number; cjk: number } {
  const plain = comparableSentence(text);
  return {
    words: plain.replace(CJK, " ").match(WORD)?.length ?? 0,
    cjk: plain.match(CJK)?.length ?? 0,
  };
}

/**
 * Whether a sentence makes a claim worth a Citation, for note health: at
 * least three words, or four characters of Chinese, Japanese or Korean. A
 * word or two ("Thanks!", "Next steps") claims nothing.
 */
export function isClaim(text: string): boolean {
  const { words, cjk } = wordsIn(text);
  return cjk >= 4 || words + cjk >= 3;
}

/**
 * What a check reads of a footnote's text: its own sentences, and not the source it names (#4978).
 * Only a text that is a source from end to end is passed over; in doubt it is asked or named.
 */
import { DATE, PAGE, saidIn } from "./saidIn";
import { type SentenceSpan, sentenceSpans } from "./sentences";

const YEAR = "[([]\\d{4}[a-z]?[)\\]]";
/** What a source ends with: a sentence after it is no part of it. */
const COMPLETE =
  /https?:|\bdoi\b|\bibid\b|^\s*同上|\bpp?\.\s?\d|\.(?:pdf|docx?|pptx?|xlsx?)\b|^\s*(?:sources?|(?:资料|数据)?来源)\s*[:：]/i;
/** An author with a year, or a kind of publication, which a title and a journal may follow. */
const OPEN = new RegExp(`\\bet al\\b|${YEAR}|\\[[A-Z](?:/OL)?\\]`, "i");
/** The numbers a source is found by: its address, date, pages, volume and number. */
const OF_A_SOURCE = new RegExp(
  `https?:\\S+|\\bdoi:?\\s*\\S+|${DATE}|${PAGE}|(?:\\bno\\.|\\bvol\\.|\\breport)\\s*\\d+|\\d+\\s*\\(\\d+\\)(?:\\s*:\\s*\\d+\\s*[-–]\\s*\\d+)?|[,:]\\s*\\d+\\s*[-–]\\s*\\d+(?=\\.?\\s*$)|(?<![\\p{Script=Latin}\\d])\\p{Script=Latin}+-?\\d[\\p{Script=Latin}\\d-]*`,
  "giu",
);
const HOLDS_DATE = new RegExp(DATE, "iu");

const QUOTED = /https?:\S+|“[^”]*”|"[^"]*"|《[^》]*》/gu;
const STATES =
  /\b(?:is|are|was|were|be|been|has|have|had|do|does|did|will|would|can|could|should|must|may not|not|never|shows?|showed|finds?|found|says?|said|states?|reports? that|reported|according to)\b|[了是为已未将被没不]|下降|上升|增长|减少|增加/u;
/** An author with a year, "et al." or "ibid", and what goes on in lower case after it. */
const GOES_ON = new RegExp(
  `(?:\\bet al\\b\\.?(?:,?\\s*${YEAR})?|\\bibid\\b\\.?|${YEAR})[,;]?\\s+(\\p{Ll}.*)$`,
  "isu",
);
const OF_A_REFERENCE =
  /\b(?:and|in|at|of|the|by|for|from|on|also|pp?|para|paras|chs?|chapters?|vols?|no|nos|eds?|edn|edition|figs?|figures?|tables?|sections?|see|cited|quoted|press|forthcoming|unpublished|available|accessed|retrieved|online|et|al|n|note|supra|above|below)\b/gu;
const POINTS_ON = /^(.*?)[,;，；(（—–]\s*(?:(?:see|cf)\b|参见|參見|详见|见|見)/isu;
const AFTER_ADDRESS =
  /https?:\S+\s+(?!(?:last |date )?(?:accessed|retrieved|viewed|and|pp?)\b)[\p{L}\d]/iu;
const LOWER_CASE_WORD = /(?<![\p{L}'’.-])\p{Ll}{2,}/u;

const holdsFigure = (words: string): boolean => /\d/.test(words.replace(OF_A_SOURCE, " "));

/** Whether a sentence that names a source says something too. */
function saysMore(words: string): boolean {
  const own = words.replace(QUOTED, " ");
  const after = GOES_ON.exec(own)?.[1]?.replace(OF_A_REFERENCE, " ");
  const before = POINTS_ON.exec(own)?.[1]?.replace(OF_A_REFERENCE, " ");
  return (
    STATES.test(own) ||
    (after !== undefined && LOWER_CASE_WORD.test(after)) ||
    (before !== undefined && (LOWER_CASE_WORD.test(before) || /\p{Script=Han}{2}/u.test(before))) ||
    /^\s*同上\s*[,，]?\s*[^\s,，.。]/u.test(own.replace(new RegExp(PAGE, "giu"), " ")) ||
    AFTER_ADDRESS.test(words)
  );
}

const isSource = (words: string): boolean =>
  (COMPLETE.test(words) || OPEN.test(words)) && !holdsFigure(words) && !saysMore(words);

/**
 * Authors a reference begins with, which the sentences are cut after: "Smith, J.", "Jones, 2021.", "张三."
 * A name starts only where no letter stands before it: else a sentence in capitals can be cut into
 * names in more ways than can be tried, and the check hangs.
 */
const AUTHORS =
  /^(?:(?:(?<![\p{L}'’.-])(?:\p{Lu}[\p{L}'’.-]*|and|de|van|von)|&)[\s,;]*)+(?:(?<=\p{Lu}\.)|,\s*\d{4}[a-z]?\.)$|^[\p{Script=Han}·]{2,4}(?:[,，]\s*[\p{Script=Han}·]{2,4})*\.$/u;
const NAME = /^\p{Lu}[\p{L}'’-]*(?:\s+(?:\p{Lu}[\p{L}'’-]*|and|&|of|for|the))+\.$/u;
const ACCESSED =
  /^\s*(?:last\s+)?(?:accessed|retrieved|viewed)\b|^\s*(?:访问|检索)(?:日期|时间)?/iu;

const isWhenRead = (words: string): boolean =>
  ACCESSED.test(words) &&
  !/[\p{L}\d]/u.test(words.replace(ACCESSED, " ").replace(new RegExp(DATE, "giu"), " "));

/**
 * A footnote's sentences to ask, and the first line of what is left that may say something. A
 * sentence before a source is asked. One after a source that is complete is too when it holds a
 * figure or a date, and is named otherwise. What follows an author and a year may be the title or
 * the journal: passed over while nothing else is said, and named otherwise.
 */
export function readNote(
  text: string,
  spans: SentenceSpan[] = sentenceSpans(text),
): { asked: SentenceSpan[]; unread: string | null } {
  const wordsOf = (span: SentenceSpan) => text.slice(span.from, span.to);
  if (!spans.some((span) => isSource(wordsOf(span)))) return { asked: spans, unread: null };
  const asked: SentenceSpan[] = [];
  const left: { words: string; mayBeTitle: boolean }[] = [];
  let source: "none" | "open" | "complete" = "none";
  for (const span of spans) {
    const words = wordsOf(span);
    const isChinese = /\p{Script=Han}.*。/su.test(words);
    if (isSource(words)) source = COMPLETE.test(words) || isChinese ? "complete" : "open";
    else if (AUTHORS.test(words)) source = "open";
    else if (holdsFigure(words)) asked.push(span);
    else if (source === "none") {
      if (!NAME.test(words)) asked.push(span);
    } else if (source === "open" && !isChinese) left.push({ words, mayBeTitle: true });
    else if (isWhenRead(words)) continue;
    else if (HOLDS_DATE.test(words)) asked.push(span);
    else left.push({ words, mayBeTitle: false });
  }
  const isOneReference = asked.length === 0 && left.every(({ mayBeTitle }) => mayBeTitle);
  return {
    asked,
    unread: isOneReference ? null : saidIn(left.map(({ words }) => words).join("\n")),
  };
}

/** Whether a footnote is a source from end to end, which the check of its sentence looks for itself. */
export function isOnlyASource(text: string): boolean {
  const { asked, unread } = readNote(text);
  return asked.length === 0 && unread === null;
}

/** What a check reads of a footnote's text: its own sentences, and not the source it names (#4978). */
import { DATE, PAGE, saidIn } from "./saidIn";
import { type SentenceSpan, sentenceSpans } from "./sentences";

const SOURCE =
  /https?:|\bdoi\b|\bibid\b|\bet al\b|\bpp?\.\s?\d|[([]\d{4}[a-z]?[)\]]|\[[A-Z](?:\/OL)?\]|\.(?:pdf|docx?|pptx?|xlsx?)\b|^\s*(?:sources?|(?:资料|数据)?来源)\s*[:：]/i;
/** The numbers a source is found by: its address, date, pages, volume and number. */
const OF_A_SOURCE = new RegExp(
  `https?:\\S+|\\bdoi:?\\s*\\S+|${DATE}|${PAGE}|(?:\\bno\\.|\\bvol\\.|\\breport)\\s*\\d+|\\d+\\s*\\(\\d+\\)|[,:]\\s*\\d+\\s*[-–]\\s*\\d+(?=\\.?\\s*$)|(?<![\\p{Script=Latin}\\d])\\p{Script=Latin}+-?\\d[\\p{Script=Latin}\\d-]*`,
  "giu",
);

const holdsFigure = (text: string): boolean => /\d/.test(text.replace(OF_A_SOURCE, " "));

/** Whether a footnote, or a sentence of one, is a source and nothing else, which the check of its sentence looks for itself. */
export const namesASource = (text: string): boolean => SOURCE.test(text) && !holdsFigure(text);

/**
 * A footnote's sentences to ask, and the first line of what is left that may say something. What
 * follows a source without a figure of its own may be more of the source, a title or a journal, so
 * it is named rather than asked.
 */
export function readNote(text: string): { asked: SentenceSpan[]; unread: string | null } {
  if (namesASource(text)) return { asked: [], unread: null };
  const spans = sentenceSpans(text).map((span) => ({
    span,
    words: text.slice(span.from, span.to),
  }));
  const source = spans.findIndex(({ words }) => namesASource(words));
  const asked = spans.filter(
    ({ words }, at) => !namesASource(words) && (source < 0 || at < source || holdsFigure(words)),
  );
  const left = spans.filter((each) => !asked.includes(each) && !namesASource(each.words));
  return {
    asked: asked.map(({ span }) => span),
    unread: saidIn(left.map(({ words }) => words).join("\n")),
  };
}

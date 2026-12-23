/**
 * Where a paragraph's sentences are while results stand on some of them that a check cut the way
 * checks did before #5013: such a result stays on its words, and is asked again, whole, only once
 * the User edits them.
 */
import {
  comparableCheckSentence,
  comparableSentence,
  earlierSentenceSpans,
  hasWords,
  type SentenceSpan,
  sentenceSpans,
} from "./sentences";

/** A check's result by its place in the text; `text` is the words it judged, unless they are known to stand. */
export interface PlacedResult extends SentenceSpan {
  text?: string;
}

/** A stretch the two ways of cutting read differently, with the sentences each finds in it. */
export interface Recut {
  now: SentenceSpan[];
  earlier: SentenceSpan[];
}

/** Both cuts of a text side by side: what they agree on as it is, and what they don't by `Recut`. */
function sideBySide(
  now: readonly SentenceSpan[],
  earlier: readonly SentenceSpan[],
): (SentenceSpan | Recut)[] {
  const found: (SentenceSpan | Recut)[] = [];
  let [a, b] = [0, 0];
  while (a < now.length || b < earlier.length) {
    const recut: Recut = { now: [], earlier: [] };
    const [left, right] = [now[a], earlier[b]];
    if (left && right && left.from === right.from && left.to === right.to) {
      found.push(left);
      a++;
      b++;
      continue;
    }
    let end = Math.min(left?.from ?? Infinity, right?.from ?? Infinity) + 1;
    for (;;) {
      const [one, other] = [now[a], earlier[b]];
      if (one && one.from < end) {
        recut.now.push(one);
        end = Math.max(end, one.to);
        a++;
      } else if (other && other.from < end) {
        recut.earlier.push(other);
        end = Math.max(end, other.to);
        b++;
      } else break;
    }
    found.push(recut);
  }
  return found;
}

const isRecut = (each: SentenceSpan | Recut): each is Recut => "earlier" in each;

/** The stretches of a text its sentences are cut differently in since #5013. */
export const recutsOf = (text: string, figures: readonly number[] = []): Recut[] =>
  sideBySide(sentenceSpans(text, figures), earlierSentenceSpans(text, figures)).filter(isRecut);

/** The sentences of a text, those of each stretch `keeps` names as they were cut before #5013. */
export function sentenceSpansKeeping(
  text: string,
  keeps: (recut: Recut) => boolean,
  figures: readonly number[] = [],
): SentenceSpan[] {
  return sideBySide(sentenceSpans(text, figures), earlierSentenceSpans(text, figures)).flatMap(
    (each) => (isRecut(each) ? (keeps(each) ? each.earlier : each.now) : [each]),
  );
}

const overlap = (a: SentenceSpan, b: SentenceSpan) => a.from < b.to && b.from < a.to;

/** Whether `span` is the sentence a result judged, its words as they were. */
function isJudged(text: string, span: SentenceSpan, result: PlacedResult): boolean {
  if (!overlap(span, result)) return false;
  if (result.text !== undefined)
    return (
      comparableCheckSentence(text.slice(span.from, span.to)) ===
      comparableCheckSentence(result.text)
    );
  return !(
    hasWords(text.slice(span.from, result.from)) ||
    hasWords(text.slice(result.to, span.to)) ||
    span.from > result.from ||
    span.to < result.to
  );
}

/** The sentences of a text that holds `results`, in order. */
export function sentenceSpansWith(
  text: string,
  results: readonly PlacedResult[],
  figures: readonly number[] = [],
): SentenceSpan[] {
  const now = sentenceSpans(text, figures);
  let at = 0;
  const allStand = results.every((result) => {
    while ((now[at]?.to ?? Infinity) <= result.from) at++;
    const span = now[at];
    return span !== undefined && isJudged(text, span, result);
  });
  if (allStand) return now;
  return sentenceSpansKeeping(
    text,
    ({ earlier }) => {
      const on = results.filter((result) => earlier.some((span) => overlap(span, result)));
      return (
        on.length > 0 && on.every((result) => earlier.some((span) => isJudged(text, span, result)))
      );
    },
    figures,
  );
}

/** The sentence at `at`, by each way of cutting that gives other words: what an earlier version kept of it is compared with both. */
export function sentencesAt(text: string, at: number, figures: readonly number[] = []): string[] {
  const words = [sentenceSpans(text, figures), earlierSentenceSpans(text, figures)].flatMap(
    (spans) => {
      const span = spans.find((each) => each.from <= at && at < each.to);
      return span ? [text.slice(span.from, span.to)] : [];
    },
  );
  return words.filter(
    (each, index) => index === 0 || comparableSentence(each) !== comparableSentence(words[0] ?? ""),
  );
}

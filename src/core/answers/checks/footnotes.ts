/** A footnote's text as checks read it: sentences of its own, said of the sentence its number stands on (#4978). */
import * as Y from "yjs";
import { INLINE_NODE } from "../../../shared/sentences";
import { FOOTNOTE_NODE } from "../../api";
import { isLeftOut } from "../../leftOut";
import { layout } from "../../proposals/write";
import { type TableLayouts, tableCellContext } from "./figureOccurrences";
import { readTextOf, sentenceSpansIn } from "./readText";
import { wordsOf } from "./sentences";

export const isFootnote = (element: Y.XmlElement): boolean => element.nodeName === FOOTNOTE_NODE;

/** The paragraph or heading a footnote's number stands in; any other element itself. */
export const holderOf = (element: Y.XmlElement): Y.XmlElement =>
  isFootnote(element) && element.parent instanceof Y.XmlElement ? element.parent : element;

/** Where the sentence a footnote's number stands on is in its paragraph; null for anything else. */
export function notedSentence(footnote: Y.XmlElement): { from: number; to: number } | null {
  const holder = holderOf(footnote);
  if (holder === footnote) return null;
  const start = layout(holder).find(({ node }) => node === footnote)?.start;
  if (start === undefined) return null;
  const read = readTextOf(holder);
  const spans = sentenceSpansIn(holder, read);
  let at = (read.offsetOf(start) ?? 0) - 1;
  while (at >= 0 && (read.text[at] === INLINE_NODE || /\s/u.test(read.text[at] ?? ""))) at--;
  const span = spans.find(({ from, to }) => from <= at && at < to) ?? spans[0];
  return span ? { from: read.at(span.from), to: read.at(span.to - 1) + 1 } : null;
}

/** The sentence a footnote is said of, a cell's with what names it; null for any other element. */
export function notedWords(element: Y.XmlElement, layouts?: TableLayouts): string | null {
  const place = notedSentence(element);
  if (!place || (layouts?.isGiven && isLeftOut(element))) return null;
  const holder = holderOf(element);
  if (layouts?.omit?.has(holder)) return null;
  const words = wordsOf(holder, place.from, place.to);
  return tableCellContext(holder, words, layouts) ?? words;
}

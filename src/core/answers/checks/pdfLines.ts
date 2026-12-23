/**
 * What of a PDF's pages is the page's own, not the document's words (#4992): its running lines and
 * its number, which no check asks. And a sentence the page ends halfway, read whole: half of one
 * can be called wrong, or supported, for what it leaves out.
 */
import { sentenceSpans } from "../../../shared/sentences";
import { normaliseText } from "../../../shared/text";
import { MID_SENTENCE, widthOf } from "../../../shared/wrappedLines";
import { BOILERPLATE_PARAMETERS } from "../../documents/boilerplate";
import type { PagePart } from "../../documents/extract";
import { isPageNumber } from "../../documents/printedPages";
import {
  type DocumentPage,
  endsSentence,
  HEADING,
  isCaption,
  joinLines,
  type PageParagraph,
  SHORT,
} from "./claims";

// A word the page broke at a hyphen is mended in a whole page's text, and not in one line of it.
export const squeezed = (text: string): string =>
  normaliseText(text)
    .replace(/[\s-]+/gu, "")
    .toLowerCase();

export const filledLines = (text: string): string[] =>
  text.split("\n").filter((line) => line.trim() !== "");

/** A number alone, "412", may be a figure set large, so it has to be the page's own. */
function isItsNumber(line: string, page: DocumentPage): boolean {
  if (!isPageNumber(normaliseText(line))) return false;
  const named = page.label?.printed ?? String(page.page);
  return /\p{L}/u.test(line) || [...line.matchAll(/\d+/gu)].some(([number]) => number === named);
}

/** Lines this near a page's top or foot may be its running lines. */
const EDGE_LINES = 2;
/** A line stands at the edge of this many pages, or more, where it is a running line. */
const RUNS_OVER = 3;

/** What a line reads as on every page: itself, or itself with a number that counts the pages. */
function readings(line: string, page: number): string[] {
  const key = squeezed(line);
  if (key === "" || endsSentence(line.trim())) return [];
  const counted = [...key.matchAll(/\d{1,4}/gu)].map(
    ({ 0: number, index }) =>
      `${key.slice(0, index)}{${Number(number) - page}}${key.slice(index + number.length)}`,
  );
  return [key, ...counted];
}

/** A page's running line: said once, where it first stands, since a title can state something. */
type Running = (line: string, page: number) => "first" | "again" | null;

/** The lines that stand at the edge of page after page: a chapter's title, a report's name and its page. */
export function runningLines(pages: readonly DocumentPage[]): Running {
  const stands = new Map<string, Set<number>>();
  for (const { page, text, kind } of pages) {
    if (kind !== "page") continue;
    const lines = filledLines(text);
    for (const line of [...lines.slice(0, EDGE_LINES), ...lines.slice(-EDGE_LINES)]) {
      for (const key of readings(line, page)) {
        stands.set(key, (stands.get(key) ?? new Set<number>()).add(page));
      }
    }
  }
  return (line, page) => {
    const on = readings(line, page).flatMap((key) => {
      const each = stands.get(key);
      return each && each.size >= RUNS_OVER ? [Math.min(...each)] : [];
    });
    if (on.length === 0) return null;
    return Math.min(...on) === page ? "first" : "again";
  };
}

/** A part of a page as a check reads it; `running`, a running line where it first stands. */
export type ReadPart = PagePart & { running?: true };

/**
 * The page's parts without the lines at its edges that are the page's own: its number, and its
 * running lines, which its stored text was read without and the parts read from the file still hold.
 */
export function withoutPageLines(
  parts: readonly PagePart[],
  page: DocumentPage,
  running: Running,
): ReadPart[] {
  if (page.kind !== "page") return [...parts];
  const stored = squeezed(page.text);
  const edges = new Map<PagePart, string[]>();
  const linesOf = (part: PagePart | undefined) => {
    if (part?.kind !== "text") return [];
    const lines = edges.get(part) ?? filledLines(part.text);
    edges.set(part, lines);
    return lines;
  };
  const peel = (lines: string[], at: 0 | -1): string[] => {
    const kept: string[] = [];
    const drop = () => (at === 0 ? lines.shift() : lines.pop());
    for (let peeled = 0; peeled < BOILERPLATE_PARAMETERS.edgeLines; peeled++) {
      const line = lines.at(at);
      if (line === undefined) break;
      const runs = running(line, page.page);
      const isOwn =
        runs !== null ||
        isItsNumber(line, page) ||
        (stored !== "" && !stored.includes(squeezed(line)));
      if (!isOwn) break;
      drop();
      if (runs === "first" && !isPageNumber(normaliseText(line))) kept.push(line);
    }
    return kept;
  };
  const foot = peel(linesOf(parts.at(-1)), -1).reverse();
  const head = peel(linesOf(parts[0]), 0);
  const said = (lines: readonly string[]) =>
    lines.map((text): ReadPart => ({ kind: "text", text, running: true }));
  const body = parts.flatMap((part): ReadPart[] => {
    const lines = edges.get(part);
    if (!lines) return [part];
    return lines.length > 0 ? [{ kind: "text", text: lines.join("\n") }] : [];
  });
  return [...said(head), ...body, ...said(foot)];
}

const FOOTNOTE = /^(?:\d{1,2}|[¹²³⁰⁴-⁹]+|[①-⑳]|[*†‡])\s*\p{L}/u;
const LIST_ITEM = /^(?:[•●▪·–—-]\s|\d{1,2}[.)）、]|[（(][\p{L}\p{N}]{1,2}[)）]|[①-⑳])/u;

/** Chinese and Japanese have no capital to begin a sentence with, so only the line's width tells. */
const WIDE_START = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const BROKEN_WORD = /\p{L}-$/u;

/** Whether it holds a whole sentence, as a heading or a chart's label doesn't. */
const isProse = (text: string): boolean =>
  sentenceSpans(text).some(({ from, to }) => endsSentence(text.slice(from, to)));

/**
 * Whether the page ended `before` partway through a sentence that `after` goes on with. Where a
 * new sentence could begin there instead, only a line that can't end one goes on.
 */
function goesOn(before: PageParagraph, after: PageParagraph): boolean {
  const line = before.lastLine;
  if (before.heading || after.heading || isCaption(before.text) || isCaption(after.text))
    return false;
  if (endsSentence(line) || LIST_ITEM.test(after.text) || HEADING.test(after.text)) return false;
  if (BROKEN_WORD.test(line)) return true;
  const full = widthOf(line) >= before.full * SHORT;
  if (/^["“‘'(]?\p{Ll}/u.test(after.text)) return full || MID_SENTENCE.test(line);
  if (!isProse(after.text)) return false;
  return MID_SENTENCE.test(line) || (full && (WIDE_START.test(after.text) || isProse(before.text)));
}

/** A sentence that runs over a page's end: its paragraph's words on the first page, and what the next page keeps. */
export interface OverPage {
  text: string;
  /** How much of `text` is on the first page. */
  first: number;
  rest: string;
}

/**
 * `before`, a page's last paragraph, with the end of its last sentence from `after`, the next
 * page's first; null when the page ended a sentence there.
 */
export function overPage(
  before: PageParagraph,
  after: PageParagraph,
  runsOn: (before: PageParagraph, after: PageParagraph) => boolean = goesOn,
): OverPage | null {
  if (after.page !== before.page + 1 || !runsOn(before, after)) return null;
  const whole = joinLines(before.text, after.text);
  const first = whole.length - after.text.length;
  const sentence = sentenceSpans(whole).find((span) => span.from < first && span.to > first);
  if (!sentence) return null;
  return {
    text: whole.slice(0, sentence.to),
    first,
    rest: whole.slice(sentence.to).trim(),
  };
}

/** Where, among a page's last paragraphs, its running text ends: before its footnotes, where it has any. */
export function lastOfText(paragraphs: readonly PageParagraph[]): number {
  const rule = paragraphs.findIndex((each) => each.underRule);
  if (rule > 0) return rule - 1;
  let at = paragraphs.length - 1;
  while (at > 0 && FOOTNOTE.test(paragraphs[at]?.text ?? "")) at--;
  return at;
}

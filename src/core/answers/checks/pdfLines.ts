/**
 * What of a PDF's pages is the page's own, not the document's words (#4992): its running lines and
 * its number, which no check asks. And a sentence the page ends halfway, read whole: half of one
 * can be called wrong, or supported, for what it leaves out.
 */

import { readFigures } from "../../../shared/figures";
import { isClaim, sentenceSpans } from "../../../shared/sentences";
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

/**
 * A page's number set apart from a running line's words, at the line's start or end: "— 1 —",
 * "| 2", "第1页 共2页", "Page 1 of 2". "On page 1" among the words is a sentence's own.
 */
const NUMBERED =
  "第\\s*(\\d{1,4})\\s*页(?:\\s*[,，/]?\\s*共\\s*\\d{1,4}\\s*页)?|(?:page|pg|p)\\b\\.?\\s*(\\d{1,4})(?:\\s*(?:of|/)\\s*\\d{1,4})?|[—–-]\\s*(\\d{1,4})\\s*[—–-]";
const PAGE_MARKS = [
  new RegExp(`^\\s*(?:${NUMBERED})(?:\\s*[|·•]|\\t|\\s{2}|\\s*$)`, "iu"),
  new RegExp(`(?:[|·•]\\s*|\\t|\\s{2})(?:${NUMBERED})\\s*$`, "iu"),
  /^\s*(\d{1,4})\s*[|·•]|[|·•]\s*(\d{1,4})\s*$/u,
  /\s(?:第\s*(\d{1,4})\s*页(?:\s*[,，/]?\s*共\s*\d{1,4}\s*页)?|Page (\d{1,4}) of \d{1,4}|[—–-]\s*(\d{1,4})\s*[—–-])\s*$/u,
];

/** A running line's words with their signs: "-$12" on one page isn't "$12" on the other. */
const signed = (line: string): string =>
  normaliseText(line)
    .replace(/(?<=\p{L})-\s*(?=\p{L})|\s+/gu, "")
    .toLowerCase();

const givesAFigure = (line: string): boolean =>
  readFigures(line).some(
    ({ unit, currency, scale }) => unit.kind !== "plain" || currency !== null || scale !== 1,
  );

/** A line's words without its page's number, and whether it had it. */
function withoutPageMark(
  line: string,
  page: DocumentPage,
): { words: string; rest: string; marked: boolean } {
  const named = page.label?.printed ?? String(page.page);
  const mark = PAGE_MARKS.map((each) => each.exec(line)).find((found) =>
    found?.slice(1).includes(named),
  );
  const rest = mark ? line.replace(mark[0], "") : line;
  return { words: signed(rest), rest, marked: Boolean(mark) };
}

/** A repeated line is read once unless it only names this page or the Document. */
function firstStanding(
  line: string,
  page: DocumentPage | undefined,
  titles: readonly string[],
): "first" | "again" {
  const rest = page ? withoutPageMark(line, page).rest : line;
  const key = squeezed(rest);
  return key === "" || titles.some((title) => squeezed(title) === key) ? "again" : "first";
}

/**
 * The running lines of two pages, too few for a line's repeating alone to tell: one in the same
 * place on both, word for word, or with each page's own number, which is the page's (#5023).
 */
function runningOverTwo(
  first: DocumentPage,
  second: DocumentPage,
  titles: readonly string[],
): Running {
  const said = new Map<string, "first" | "again">();
  const linesOf = [filledLines(first.text), filledLines(second.text)] as const;
  for (const at of [0, 1, -1, -2]) {
    const [one, other] = linesOf.map((lines) => lines.at(at));
    if (one === undefined || other === undefined || endsSentence(one.trim())) continue;
    const [here, there] = [withoutPageMark(one, first), withoutPageMark(other, second)];
    if (here.words === "" || here.words !== there.words || here.marked !== there.marked) continue;
    if (!here.marked && !isClaim(one)) continue;
    said.set(`${first.page} ${signed(one)}`, firstStanding(one, first, titles));
    said.set(`${second.page} ${signed(other)}`, "again");
  }
  return (line, page) => said.get(`${page} ${signed(line)}`) ?? null;
}

/** The lines that stand at the edge of page after page: a chapter's title, a report's name and its page. */
export function runningLines(
  pages: readonly DocumentPage[],
  titles: readonly string[] = [],
): Running {
  const [one, other, ...more] = pages;
  if (one?.kind === "page" && other?.kind === "page" && more.length === 0)
    return runningOverTwo(one, other, titles);
  const stands = new Map<string, Set<number>>();
  const firstLabel = new Map<string, number>();
  for (const page of pages)
    for (const line of page.label?.running ?? []) {
      const key = squeezed(withoutPageMark(line, page).rest);
      if (!firstLabel.has(key)) firstLabel.set(key, page.page);
    }
  for (const { page, text, kind } of pages) {
    if (kind !== "page") continue;
    const lines = filledLines(text);
    for (const line of [...lines.slice(0, EDGE_LINES), ...lines.slice(-EDGE_LINES)]) {
      for (const key of readings(line, page)) {
        stands.set(key, (stands.get(key) ?? new Set<number>()).add(page));
      }
    }
  }
  const byPage = new Map(pages.map((each) => [each.page, each]));
  return (line, page) => {
    const own = byPage.get(page);
    if (own?.label?.running?.includes(line.trim())) {
      const key = squeezed(withoutPageMark(line, own).rest);
      return firstLabel.get(key) === page ? firstStanding(line, own, titles) : "again";
    }
    const on = readings(line, page).flatMap((key) => {
      const each = stands.get(key);
      return each && each.size >= RUNS_OVER ? [Math.min(...each)] : [];
    });
    if (on.length === 0) return null;
    return Math.min(...on) === page ? firstStanding(line, own, titles) : "again";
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
      const { rest, marked } = withoutPageMark(line, page);
      if (runs === "first" && !isPageNumber(normaliseText(line))) {
        if (at === 0) kept.push(rest.trim());
        else if (!marked || givesAFigure(rest)) kept.push(line);
      }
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

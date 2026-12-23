/**
 * A quote as a person reads it (#905). The Citation check matches a quote against a PDF's text
 * with its line breaks and the hyphens that split words at them; a card shows the words: a
 * hyphen that split a word at a line end is gone ("em-\nploy" reads "employ"), a quote that stops
 * at one runs to the end of the word, and a real hyphen stays. A browser's PDF that says ⽐ for 比
 * reads 比 (#5023). Shown only; matching is unchanged.
 */
import { LIST_NUMBER_END } from "./listNumbers";
import { type Inline, parseInlineMarkdown } from "./markdownParse";
import { vaultShownSlice } from "./obsidianQuote";
import type { TextRange } from "./quoteMatch";
import { foldRadicals, isCjk } from "./text";
import type { UnitTable } from "./units";

const SOFT_HYPHEN = "\u00ad";
const HYPHENS: ReadonlySet<string> = new Set(["-", "\u2010", "\u2011"]);

const LINE_END_HYPHEN = /([-\u2010-\u2015\u00ad])[^\S\n]*\r?\n[^\S\n]*(?=[\p{L}\p{N}])/gu;
const ANY_HYPHEN = /[-\u2010\u2011\u00ad]/u;
const WORD_CHARACTER = /[\p{L}\p{N}'’-]/u;
const LETTER = /\p{L}/u;
const UPPERCASE = /\p{Lu}/u;
const LOWERCASE = /\p{Ll}/u;
const CONTINUES = /^[^\S\n]*\r?\n[^\S\n]*(\p{L}[\p{L}\p{N}'’]*)/u;
const WHITESPACE_RUN = /\s+/gu;

// A hyphen only splits a word in a script written with spaces.
const isSpacedLetter = (character: string | undefined) =>
  character !== undefined && LETTER.test(character) && !isCjk(character);

function wordBefore(text: string, at: number): string {
  let start = at;
  while (start > 0 && WORD_CHARACTER.test(text.charAt(start - 1))) start--;
  return text.slice(start, at);
}

function wordAfter(text: string, at: number): string {
  let end = at;
  while (end < text.length && WORD_CHARACTER.test(text.charAt(end))) end++;
  return text.slice(at, end);
}

const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const hasWord = (evidence: string, word: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escapePattern(word)}(?![\\p{L}\\p{N}])`, "iu").test(evidence);

/**
 * The same rule as matching (a hyphen of its own either side of the break, or a small letter
 * before a capital), then what the page writes elsewhere, whole: "longterm" joins, "long-term" keeps.
 */
function isRealHyphen(before: string, after: string, evidence: string): boolean {
  if (before.includes("-") || after.includes("-")) return true;
  if (LOWERCASE.test(before.at(-1) ?? "") && UPPERCASE.test(after[0] ?? "")) return true;
  if (hasWord(evidence, `${before}${after}`)) return false;
  return hasWord(evidence, `${before}-${after}`);
}

/**
 * What a line break in a quote is: "join", a break a PDF's layout put in, which goes; "keep", one
 * the Document shows as its own (a text file's lines, a Word file's paragraphs, a transcript's
 * turns), which stays, so a quote that spans two turns reads as two (#3587).
 */
export type QuoteLines = "join" | "keep";

/** Stands for the end of a table's row in a text being read: the one break of a "join" that stays. */
const ROW_END = "\u2028";

/** A table the quoted text holds, by its cells. */
type QuoteTable = Pick<UnitTable, "headings" | "rows">;

/**
 * Where a row of these tables starts or ends in `text`. Told by the row's own words, since the text
 * a PDF is kept as closes the line breaks beside Chinese, a table's among them.
 */
function rowEdges(text: string, tables: readonly QuoteTable[]): ReadonlySet<number> {
  const edges = new Set<number>();
  if (tables.length === 0) return edges;
  const places = [...text.matchAll(/\S/g)].map(({ index }) => index);
  const closed = text.replace(WHITESPACE_RUN, "");
  const inNumber = (at: number) =>
    /^\d[.,]?\d/u.test(text.slice(at - 1)) && /\S/u.test(text[at] ?? "");
  for (const cells of tables.flatMap(({ headings, rows }) => [headings, ...rows])) {
    const row = cells.join("").replace(WHITESPACE_RUN, "");
    if (cells.filter(Boolean).length < 2) continue;
    for (let at = closed.indexOf(row); at >= 0; at = closed.indexOf(row, at + row.length)) {
      const start = places[at] ?? 0;
      const end = (places[at + row.length - 1] ?? 0) + 1;
      if (inNumber(start) || inNumber(end)) continue;
      edges.add(start).add(end);
    }
  }
  return edges;
}

/** `text` from `start` to `end`, a table's rows told from a paragraph's lines (#4992). */
function sliceWithRows(text: string, start: number, end: number, edges: ReadonlySet<number>) {
  const within = [...edges].filter((at) => at > start && at < end).sort((a, b) => a - b);
  return [start, ...within]
    .map((from, index) => text.slice(from, within[index] ?? end))
    .join(ROW_END);
}

function read(raw: string, evidence: string, lines: QuoteLines = "join"): string {
  const joined = raw.replace(LINE_END_HYPHEN, (match, hyphen: string, offset: number) => {
    if (hyphen === SOFT_HYPHEN) return "";
    const letters = isSpacedLetter(raw[offset - 1]) && isSpacedLetter(raw[offset + match.length]);
    if (letters && HYPHENS.has(hyphen)) {
      const before = wordBefore(raw, offset);
      const after = wordAfter(raw, offset + match.length);
      return isRealHyphen(before, after, evidence) ? hyphen : "";
    }
    // A dash, or a hyphen before a digit, stays with the break gone ("COVID-19", "1990–1995").
    return /\s/u.test(raw[offset - 1] ?? " ") ? match : hyphen;
  });
  // Chinese and Japanese put no space between words, so a line break between them leaves none;
  // a space the writer typed (before a Latin word or a figure) stays.
  return foldRadicals(joined)
    .replace(WHITESPACE_RUN, (run, offset: number) => {
      if (run.includes(ROW_END)) return "\n";
      if (!run.includes("\n")) return run === LIST_NUMBER_END ? run : " ";
      if (lines === "keep") return run.replace(/[^\S\n]+/gu, "");
      const before = joined.charAt(offset - 1);
      const after = joined.charAt(offset + run.length);
      return (before !== "" && isCjk(before)) || (after !== "" && isCjk(after)) ? "" : " ";
    })
    .trim();
}

function wholeWord(text: string, { end }: TextRange): number {
  const stopsAtHyphen = ANY_HYPHEN.test(text[end - 1] ?? "") && isSpacedLetter(text[end - 2]);
  const hyphenFollows = isSpacedLetter(text[end - 1]) && ANY_HYPHEN.test(text[end] ?? "");
  if (!stopsAtHyphen && !hyphenFollows) return end;
  const from = end + (hyphenFollows ? 1 : 0);
  const next = CONTINUES.exec(text.slice(from));
  return next ? from + next[0].length : end;
}

const STRAY_OPEN_MARK = /^(\*\*|__|~~|[*_])(?=\S)/;
const STRAY_CLOSE_MARK = /(?<=\S)(\*\*|__|~~|[*_])$/;

function inlinesToPlain(source: string, inlines: readonly Inline[]): string {
  let out = "";
  for (const inline of inlines) {
    if (inline.kind === "text" || inline.kind === "code") {
      out += source.slice(inline.start, inline.end);
    } else if (inline.kind === "image") {
      out += inline.alt;
    } else if (inline.kind === "break") {
      out += "\n";
    } else if ("children" in inline) {
      out += inlinesToPlain(source, inline.children);
    }
  }
  return out;
}

/**
 * A quote from a Markdown Document with inline Markdown stripped (#3918): parses inline syntax
 * only so leading signs, numbers, or symbols (`- 5 points`, `2024. ...`, `# of stores`, `+ 12%`,
 * `> 40%`) stay intact, with one edge rule for an unmatched emphasis mark at the start or end.
 * Shown only; matching and opening still use the raw text.
 */
export function plainMarkdownQuote(raw: string, options?: { vault?: boolean }): string {
  const source = options?.vault ? vaultShownSlice(raw, 0, raw.length) : raw;
  const extracted = inlinesToPlain(source, parseInlineMarkdown(source));
  if (extracted === "") return source;
  let plain = extracted;
  const trimmed = source.trim();
  const open = STRAY_OPEN_MARK.exec(trimmed)?.[1];
  if (open && plain.startsWith(open) && STRAY_OPEN_MARK.test(plain)) {
    const stripped = plain.slice(open.length);
    if (stripped.trim() !== "") plain = stripped;
  }
  const close = STRAY_CLOSE_MARK.exec(trimmed)?.[1];
  const closeIndex = close ? trimmed.length - close.length : -1;
  const escaped = closeIndex > 0 && trimmed[closeIndex - 1] === "\\";
  if (close && !escaped && plain.endsWith(close) && STRAY_CLOSE_MARK.test(plain)) {
    const stripped = plain.slice(0, -close.length);
    if (stripped.trim() !== "") plain = stripped;
  }
  return plain;
}

/**
 * The quote found at `ranges` of a text (one for each part of a quote with an ellipsis, see
 * `findQuote`), read as words, a part that stops at a split word run to its end.
 */
export function readableQuote(
  text: string,
  ranges: readonly TextRange[],
  lines: QuoteLines = "join",
  options?: { markdown?: boolean; vault?: boolean; tables?: readonly QuoteTable[] },
): string {
  const rows = rowEdges(text, options?.tables ?? []);
  return ranges
    .map((range) => {
      const end = wholeWord(text, range);
      const slice = options?.vault
        ? vaultShownSlice(text, range.start, end)
        : sliceWithRows(text, range.start, end, rows);
      const shown = options?.markdown ? plainMarkdownQuote(slice) : slice;
      return read(shown, text, lines);
    })
    .join(" … ");
}

/** A quote read with nothing else to go by: a break in it is joined unless the hyphens are real by the rule. */
export const readableQuoteText = (
  quote: string,
  options?: { markdown?: boolean; vault?: boolean },
): string =>
  read(options?.markdown ? plainMarkdownQuote(quote, { vault: options.vault }) : quote, "");

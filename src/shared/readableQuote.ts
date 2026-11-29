/**
 * A quote as a person reads it (#905). The Citation check matches a quote against a PDF's text
 * with its line breaks and the hyphens that split words at them; a card shows the words: a
 * hyphen that split a word at a line end is gone ("em-\nploy" reads "employ"), a quote that stops
 * at one runs to the end of the word, and a real hyphen stays. Shown only; matching is unchanged.
 */
import { type Block, type Inline, parseMarkdown } from "./markdownParse";
import type { TextRange } from "./quoteMatch";
import { isCjk } from "./text";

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
  return joined
    .replace(WHITESPACE_RUN, (run, offset: number) => {
      if (!run.includes("\n")) return " ";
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
    } else {
      out += inlinesToPlain(source, inline.children);
    }
  }
  return out;
}

function blocksToPlain(source: string, blocks: readonly Block[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.kind === "heading" || block.kind === "paragraph") {
      parts.push(inlinesToPlain(source, block.inlines));
    } else if (block.kind === "quote") {
      parts.push(blocksToPlain(source, block.blocks));
    } else if (block.kind === "list") {
      for (const item of block.items) {
        const lead = inlinesToPlain(source, item.inlines);
        const child = blocksToPlain(source, item.children);
        parts.push(lead && child ? `${lead}\n${child}` : lead || child);
      }
    } else if (block.kind === "verbatim" || block.kind === "frontMatter") {
      parts.push(source.slice(block.start, block.end));
    } else if (block.kind === "table") {
      parts.push(block.head.map((cell) => inlinesToPlain(source, cell)).join(" "));
      for (const row of block.rows) {
        parts.push(row.map((cell) => inlinesToPlain(source, cell)).join(" "));
      }
    }
  }
  return parts.filter((part) => part !== "").join("\n");
}

/**
 * A quote from a Markdown Document as the viewer renders its words (#3918): parsed by the same
 * Markdown reader, with one edge rule for a quote cut mid-emphasis (an unmatched emphasis mark
 * left at the very start or end). Shown only; matching and opening still use the raw text.
 */
export function plainMarkdownQuote(source: string): string {
  const extracted = blocksToPlain(source, parseMarkdown(source));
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
  options?: { markdown?: boolean },
): string {
  return ranges
    .map((range) => {
      const slice = text.slice(range.start, wholeWord(text, range));
      const shown = options?.markdown ? plainMarkdownQuote(slice) : slice;
      return read(shown, text, lines);
    })
    .join(" … ");
}

/** A quote read with nothing else to go by: a break in it is joined unless the hyphens are real by the rule. */
export const readableQuoteText = (quote: string, options?: { markdown?: boolean }): string =>
  read(options?.markdown ? plainMarkdownQuote(quote) : quote, "");

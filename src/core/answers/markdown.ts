/**
 * Turns the Markdown a chat model writes into the node types of Notes:
 * paragraphs, headings 1-6, bullet and ordered lists (nested), block quotes,
 * horizontal rules, fenced code blocks with their language, GitHub's pipe
 * tables (the first row as the heading row, each column's alignment, and
 * "<br>" as a line break in a cell), and math as KaTeX formulas (`$…$` or
 * `\(…\)` inline, `$$…$$` or `\[…\]` as a block), with bold, italic,
 * strikethrough, inline code and links. Anything else (HTML) stays as text.
 * A line break inside a paragraph is kept. A display formula ends at a blank
 * line, so its body never holds one: a `\[` (or `$$`) is a formula only when
 * its closer comes before the next blank line, on a later line too. A `\[`
 * that never closes stays text, its words kept (#2422); a `$$` that never
 * closes runs to the end when no blank line follows it (#2435).
 *
 * While an Answer streams, the text is cut off at an arbitrary point. With
 * `streaming`, what would still change how it looks is held back (a half-typed
 * list marker or fence, an unclosed formula or link, a table's heading row
 * until the row under it is complete) and what is open is shown closed (bold,
 * inline code, a code block), so the Answer grows without flickering between
 * raw Markdown and formatting. A table grows a row at a time.
 */

import type { MarkJSON, NodeJSON } from "../../shared/blockJson";
import {
  hasTablePipe,
  rowCells,
  type TableAlign,
  tableCellRanges,
  tableStart,
} from "../../shared/markdownTables";

export interface MarkdownOptions {
  /** The text may continue: hold back, or close, what is unfinished at its end. */
  streaming?: boolean;
  /** While streaming, draw a table row only once its line ends (`\n`) (#4046). */
  completeTableRows?: boolean;
}

/** Markdown as Blocks; at least one (an empty paragraph). */
export function markdownToBlocks(markdown: string, options: MarkdownOptions = {}): NodeJSON[] {
  const streaming = options.streaming ?? false;
  const completeTableRows = options.completeTableRows ?? false;
  let text = markdown.replace(/\r\n?/g, "\n");
  if (streaming) {
    // A last line that is only the start of a marker ("1", "-", "##", "``", "$") could still become anything.
    const lineStart = text.lastIndexOf("\n") + 1;
    if (PARTIAL_MARKER.test(text.slice(lineStart))) text = text.slice(0, lineStart);
  }
  const blocks = parseBlocks(text.split("\n"), streaming, completeTableRows);
  return blocks.length > 0 ? blocks : [{ type: "paragraph" }];
}

const PARTIAL_MARKER = /^[ \t]*(?:[-*+_]{1,2}|\d{1,9}[.)]?|#{1,6}|>|[`~]{1,2}|\$|\\)$/;

/** The level the export writes above a list that starts a level deeper, which its indent alone can't say. */
const START_LEVEL = /^<!-- start-level: ([1-8]) -->$/;
const FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
const MATH_BLOCK = /^ {0,3}(\$\$|\\\[)(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>/;
/** A row that starts with a pipe: perhaps a table's heading row, once the row under it is written. */
const PIPE_ROW = /^ {0,3}[|｜]/;
/** A delimiter row, or what one looks like while it is still being written. */
const PARTIAL_DELIMITER = /^[ \t|｜:-]*$/;
/** A line break written into a table cell, where a row can't break. */
const BREAK_TAG = /<br[ \t]*\/?>/gi;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
/** Holding back an unclosed formula or link stops after this many characters: it was plain text after all. */
const MAX_PENDING = 300;

const isBlank = (line: string) => line.trim() === "";

function indentOf(line: string): number {
  let width = 0;
  for (const char of line) {
    if (char === " ") width++;
    else if (char === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

/** Removes up to `width` columns of indentation. */
function dedent(line: string, width: number): string {
  let removed = 0;
  let index = 0;
  while (index < line.length && removed < width) {
    const char = line[index];
    if (char === " ") removed++;
    else if (char === "\t") removed += 4 - (removed % 4);
    else break;
    index++;
  }
  return line.slice(index);
}

function startsBlock(line: string): boolean {
  return (
    FENCE.test(line) ||
    MATH_BLOCK.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    LIST_ITEM.test(line)
  );
}

/**
 * While the text streams, whether `lines[i]` may be a table's heading row
 * whose delimiter row is still being written (or is written, but its line
 * hasn't ended: a ":" may still align its last column). Shown before then,
 * it would flash as a paragraph of pipes.
 */
function tablePending(lines: readonly string[], i: number, open: boolean): boolean {
  if (!open) return false;
  const line = lines[i] as string;
  if (i === lines.length - 1) return PIPE_ROW.test(line);
  if (i + 1 !== lines.length - 1) return false;
  return (
    (PIPE_ROW.test(line) && PARTIAL_DELIMITER.test(lines[i + 1] as string)) ||
    tableStart(lines, i) !== null
  );
}

/** `open`: the last line may continue, so what ends there is unfinished. */
function parseBlocks(
  lines: readonly string[],
  open: boolean,
  completeTableRows = false,
): NodeJSON[] {
  const blocks: NodeJSON[] = [];
  /** A `\[` before this line has no `\]` before its blank line, so it is text without looking again (#2438). */
  let noCloserUntil = 0;
  /** The same for a `$$` and its closer. */
  let noDollarCloserUntil = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    if (isBlank(line)) {
      i++;
      continue;
    }
    const declared = START_LEVEL.exec(line.trim());
    if (declared) {
      // The export indents the list three spaces a level (#1419); only under its comment, so a
      // model's indented line is never read as a list.
      const level = Number(declared[1]);
      const width = 3 * level;
      let end = i + 1;
      while (end < lines.length) {
        if (isBlank(lines[end] as string)) {
          let next = end;
          while (next < lines.length && isBlank(lines[next] as string)) next++;
          if (next < lines.length && indentOf(lines[next] as string) >= width) end = next;
          else break;
        } else if (indentOf(lines[end] as string) >= width) end++;
        else break;
      }
      const inner = parseBlocks(
        lines.slice(i + 1, end).map((each) => dedent(each, width)),
        open && end >= lines.length,
        completeTableRows,
      );
      const [first] = inner;
      if (first?.type === "orderedList") first.attrs = { ...first.attrs, startLevel: level };
      blocks.push(...inner);
      i = end;
      continue;
    }
    const isLast = i === lines.length - 1;

    const fence = FENCE.exec(line);
    if (fence) {
      // The fence line itself may still be getting its language.
      if (open && isLast) break;
      const [, indent = "", marker = "```", language = ""] = fence;
      const closer = new RegExp(
        `^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}[ \\t]*$`,
      );
      const code: string[] = [];
      i++;
      while (i < lines.length && !closer.test(lines[i] as string)) {
        code.push(dedent(lines[i] as string, indent.length));
        i++;
      }
      i++; // The closing fence, if any: an unclosed block runs to the end.
      blocks.push(codeBlock(language, code.join("\n")));
      continue;
    }

    const math = MATH_BLOCK.exec(line);
    if (math) {
      const [, opener = "$$", rest = ""] = math;
      const closer = opener === "$$" ? "$$" : "\\]";
      // A line below one that found no closer before its blank line is text at once: rescanning for each is quadratic (#2438).
      const textOnly =
        (opener === "\\[" && i < noCloserUntil) || (opener === "$$" && i < noDollarCloserUntil);
      const body: string[] = [];
      let closed = false;
      let after = "";
      let remaining = rest;
      let end = i;
      /** The formula can never close: the scan met a settled blank line, or an earlier one proved there is none before it. */
      let ended = textOnly;
      if (!textOnly)
        for (;;) {
          const close = remaining.indexOf(closer);
          if (close >= 0) {
            body.push(remaining.slice(0, close));
            after = remaining.slice(close + closer.length);
            closed = true;
            break;
          }
          body.push(remaining);
          end++;
          if (end >= lines.length) break;
          if (isBlank(lines[end] as string)) {
            // While the text streams, its last line may still grow a closer on it.
            ended = !open || end < lines.length - 1;
            break;
          }
          remaining = lines[end] as string;
        }
      // An unclosed formula would show as a KaTeX error until it's complete; one that ended at a blank line never closes.
      if (!closed && open && !ended) break;
      // A "$$" that never closes runs to the end; a "\[" that never closes is text, its paragraph keeping the words (#2422).
      if (closed || (opener === "$$" && !ended)) {
        i = closed ? end + 1 : lines.length;
        const latex = body.join("\n").trim();
        if (latex) blocks.push({ type: "blockMath", attrs: { latex } });
        if (after.trim()) blocks.push(paragraph(after.trim(), open && i >= lines.length));
        continue;
      }
      if (!closed) {
        if (opener === "\\[") noCloserUntil = Math.max(noCloserUntil, end);
        else noDollarCloserUntil = Math.max(noDollarCloserUntil, end);
      }
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const [, hashes = "#", title = ""] = heading;
      blocks.push({
        type: "heading",
        attrs: { level: hashes.length },
        content: parseInline(title, open && isLast),
      });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: "horizontalRule" });
      i++;
      continue;
    }

    if (tablePending(lines, i, open)) break;
    const align = tableStart(lines, i);
    if (align) {
      const table = parseTable(lines, i, align, open, completeTableRows);
      blocks.push(table.block);
      i = table.next;
      continue;
    }

    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length) {
        const current = lines[i] as string;
        if (QUOTE.test(current)) quoted.push(current.replace(/^ {0,3}> ?/, ""));
        else if (
          !isBlank(current) &&
          !startsBlock(current) &&
          !tableStart(lines, i) &&
          !tablePending(lines, i, open) &&
          quoted.length > 0
        )
          quoted.push(current);
        else break;
        i++;
      }
      const content = parseBlocks(quoted, open && i >= lines.length, completeTableRows);
      blocks.push({
        type: "blockquote",
        content: content.length ? content : [{ type: "paragraph" }],
      });
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const list = parseList(lines, i, open, completeTableRows);
      blocks.push(list.block);
      i = list.next;
      continue;
    }

    const text: string[] = [line];
    i++;
    // A table may follow a paragraph's last line with no blank line between, as models write them.
    while (
      i < lines.length &&
      !isBlank(lines[i] as string) &&
      !startsBlock(lines[i] as string) &&
      !tableStart(lines, i) &&
      !tablePending(lines, i, open)
    ) {
      text.push(lines[i] as string);
      i++;
    }
    blocks.push(paragraph(text.join("\n"), open && i >= lines.length));
  }
  return blocks;
}

/**
 * A table from its heading row at `start` to the first blank line, line
 * without a pipe, or other kind of Block. Every row has the heading row's
 * columns: missing cells are empty, and extra ones' text is kept in the last
 * (`rowCells`). While the text
 * streams, the last row shows as far as it is written, once it has any text.
 */
function parseTable(
  lines: readonly string[],
  start: number,
  align: readonly TableAlign[],
  open: boolean,
  completeTableRows = false,
): { block: NodeJSON; next: number } {
  const rows = [tableRow(lines[start] as string, align, true, false)];
  let i = start + 2;
  while (i < lines.length) {
    const line = lines[i] as string;
    if (isBlank(line) || !hasTablePipe(line) || startsBlock(line)) break;
    const writing = open && i === lines.length - 1;
    if (writing && completeTableRows) break;
    if (!writing || tableCellRanges(line).some((cell) => cell.end > cell.start)) {
      rows.push(tableRow(line, align, false, writing));
    }
    i++;
  }
  return { block: { type: "table", content: rows }, next: i };
}

/** Parses one table row line into its TipTap JSON row node (#4046). */
export const parseTableRow = (
  line: string,
  align: readonly TableAlign[],
  header = false,
  open = false,
): NodeJSON => tableRow(line, align, header, open);

/**
 * A row's cells, each a paragraph, with their column's alignment and the
 * attributes the editor stores for a cell (it spans one column and one row).
 */
function tableRow(
  line: string,
  align: readonly TableAlign[],
  header: boolean,
  open: boolean,
): NodeJSON {
  const written = Math.min(tableCellRanges(line).length, align.length);
  const { cells } = rowCells(line, align.length);
  return {
    type: "tableRow",
    content: align.map((columnAlign, column) => ({
      type: header ? "tableHeader" : "tableCell",
      attrs: { colspan: 1, rowspan: 1, ...(columnAlign ? { align: columnAlign } : {}) },
      // The cell being written is the last one there is.
      content: [paragraph(withLineBreaks(cells[column] ?? ""), open && column === written - 1)],
    })),
  };
}

/** A cell's "<br>"s as line breaks, outside its code. */
const withLineBreaks = (cell: string) =>
  cell
    .split(/(`+[^`]*`+)/)
    .map((part, index) => (index % 2 === 0 ? part.replace(BREAK_TAG, "\n") : part))
    .join("");

/** Fence names models use for languages that highlight.js knows by another name. */
const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  node: "javascript",
  ts: "typescript",
  tsx: "typescript",
  py: "python",
  python3: "python",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  yml: "yaml",
  md: "markdown",
  c: "cpp",
  "c++": "cpp",
  rs: "rust",
  golang: "go",
  html: "xml",
};

function codeBlock(language: string, code: string): NodeJSON {
  const lower = language.toLowerCase();
  const name = Object.hasOwn(LANGUAGE_ALIASES, lower) ? (LANGUAGE_ALIASES[lower] as string) : lower;
  return {
    type: "codeBlock",
    attrs: { language: name || null },
    content: code ? [{ type: "text", text: code }] : [],
  };
}

function paragraph(text: string, open: boolean): NodeJSON {
  return { type: "paragraph", content: parseInline(text.trim(), open) };
}

interface ListMarker {
  indent: number;
  marker: string;
  /** Where the item's content starts, in columns. */
  contentIndent: number;
  first: string;
}

function listMarker(line: string): ListMarker | null {
  if (RULE.test(line)) return null;
  const match = LIST_ITEM.exec(line);
  if (!match) return null;
  const [, indent = "", marker = "-", spacing = "", first = ""] = match;
  const gap = spacing.length === 0 || spacing.length > 4 ? 1 : spacing.length;
  return {
    indent: indent.length,
    marker,
    contentIndent: indent.length + marker.length + gap,
    first: spacing.length > 4 ? `${spacing.slice(1)}${first}` : first,
  };
}

const isOrdered = (marker: string) => /\d/.test(marker);
/** Items continue a list when they use the same kind of marker: the same bullet, or the same number delimiter. */
const sameList = (a: string, b: string) =>
  isOrdered(a) ? isOrdered(b) && a.slice(-1) === b.slice(-1) : a === b;

function parseList(
  lines: readonly string[],
  start: number,
  open: boolean,
  completeTableRows = false,
): { block: NodeJSON; next: number } {
  const firstMarker = listMarker(lines[start] as string) as ListMarker;
  const ordered = isOrdered(firstMarker.marker);
  const items: NodeJSON[] = [];
  let i = start;

  while (i < lines.length) {
    const item = listMarker(lines[i] as string);
    if (!item || !sameList(firstMarker.marker, item.marker)) break;
    const itemLines = [item.first];
    i++;
    while (i < lines.length) {
      const line = lines[i] as string;
      if (isBlank(line)) {
        let next = i;
        while (next < lines.length && isBlank(lines[next] as string)) next++;
        if (next < lines.length && indentOf(lines[next] as string) >= item.contentIndent) {
          for (; i < next; i++) itemLines.push("");
          continue;
        }
        break;
      }
      if (indentOf(line) >= item.contentIndent) {
        itemLines.push(dedent(line, item.contentIndent));
      } else if (
        !startsBlock(line) &&
        !tableStart(lines, i) &&
        !tablePending(lines, i, open) &&
        !isBlank(itemLines.at(-1) ?? "")
      ) {
        // A lazy continuation of the item's paragraph.
        itemLines.push(line.trimStart());
      } else {
        break;
      }
      i++;
    }
    const content = parseBlocks(itemLines, open && i >= lines.length, completeTableRows);
    if (content[0]?.type !== "paragraph") content.unshift({ type: "paragraph" });
    items.push({ type: "listItem", content });

    // Blank lines between items keep the list going.
    let next = i;
    while (next < lines.length && isBlank(lines[next] as string)) next++;
    const following = next < lines.length ? listMarker(lines[next] as string) : null;
    if (
      following &&
      following.indent <= firstMarker.indent + 3 &&
      sameList(firstMarker.marker, following.marker)
    ) {
      i = next;
    } else {
      break;
    }
  }

  const block: NodeJSON = ordered
    ? {
        type: "orderedList",
        attrs: { start: Number.parseInt(firstMarker.marker, 10) || 1 },
        content: items,
      }
    : { type: "bulletList", content: items };
  return { block, next: i };
}

// ---------------------------------------------------------------------------
// Inline content

type Token =
  | { kind: "text"; text: string; marks: MarkJSON[] }
  | { kind: "math"; latex: string }
  | { kind: "break" }
  | {
      kind: "delimiter";
      char: "*" | "_" | "~";
      count: number;
      canOpen: boolean;
      canClose: boolean;
      marks: MarkJSON[];
    };

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const isWhitespace = (char: string | undefined) => char === undefined || /\s/.test(char);
const isUnicodePunctuation = (char: string | undefined) =>
  char !== undefined && /[\p{P}\p{S}]/u.test(char);
/**
 * Chinese writes its punctuation with no spaces around it. Beside a `**` or `~~` delimiter, a
 * full-width or CJK punctuation mark counts like a letter, never like the ASCII punctuation
 * CommonMark would hold the emphasis back for: `**上限：**5000 元` and `每月5000**（含税）**` are bold
 * (#1774), as markdown-cjk-friendly reads them. A lone `*` and `_`'s intraword rule keep it
 * punctuation, so `3*（2+1）*4` stays as written and `（_强调_）` is italic.
 */
const isCjkPunctuation = (char: string | undefined) =>
  char !== undefined &&
  /[\u3000-\u303f\ufe10-\ufe19\ufe30-\ufe4f\uff00-\uffef]/u.test(char) &&
  /[\p{P}\p{S}]/u.test(char);
const isPunctuation = (char: string | undefined) =>
  isUnicodePunctuation(char) && !isCjkPunctuation(char);
/**
 * Chinese has no spaces, so CommonMark's flanking rule leaves `**仍未确定：**下一步` unclosed
 * (#790). Beside punctuation, a CJK letter counts like a space, as in markdown-cjk-friendly.
 */
const isCjk = (char: string | undefined) =>
  char !== undefined &&
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u.test(
    char,
  );

const CODE: MarkJSON = { type: "code", attrs: {} };

/** The link mark with every attribute of the editor's Link, so the editor sees it unchanged. */
const linkMark = (href: string): MarkJSON => ({
  type: "link",
  attrs: {
    href,
    target: "_blank",
    rel: "noopener noreferrer nofollow",
    class: null,
    title: null,
  },
});

const isSafeHref = (href: string) => /^(https?:|mailto:)/i.test(href);

/** Inline Markdown as text with marks, formulas and line breaks. */
function parseInline(source: string, open: boolean): NodeJSON[] {
  const tokens = tokenize(source, open);
  matchDelimiters(tokens, open);
  return toNodes(tokens);
}

function runLength(source: string, index: number, char: string): number {
  let end = index;
  while (source[end] === char) end++;
  return end - index;
}

/** The index of the next run of exactly `length` backticks, or -1. */
function closingBackticks(source: string, from: number, length: number): number {
  let index = source.indexOf("`", from);
  while (index >= 0) {
    const run = runLength(source, index, "`");
    if (run === length) return index;
    index = source.indexOf("`", index + run);
  }
  return -1;
}

/** A closing `$`: not after whitespace, and not followed by a digit (so "$5 and $10" stays text). */
export function closingDollar(source: string, from: number): number {
  for (let index = from; index < source.length; index++) {
    const char = source[index];
    if (char === "\\") {
      index++;
      continue;
    }
    if (char === "\n" && source[index + 1] === "\n") return -1;
    if (
      char === "$" &&
      index > from &&
      !isWhitespace(source[index - 1]) &&
      !/\d/.test(source[index + 1] ?? "")
    ) {
      return index;
    }
  }
  return -1;
}

function closingBracket(source: string, from: number): number {
  let depth = 0;
  for (let index = from; index < source.length; index++) {
    const char = source[index];
    if (char === "\\") index++;
    else if (char === "[") depth++;
    else if (char === "]") {
      depth--;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function tokenize(source: string, open: boolean): Token[] {
  const tokens: Token[] = [];
  let text = "";
  const flush = () => {
    if (text) tokens.push({ kind: "text", text, marks: [] });
    text = "";
  };
  /** The rest is unfinished: show nothing of it until it is. */
  const holdBack = (from: number) => open && source.length - from <= MAX_PENDING;

  let i = 0;
  while (i < source.length) {
    const char = source[i] as string;
    const next = source[i + 1];

    if (char === "\\") {
      if (next === "(") {
        const end = source.indexOf("\\)", i + 2);
        if (end >= 0) {
          flush();
          const latex = source.slice(i + 2, end).trim();
          if (latex) tokens.push({ kind: "math", latex });
          i = end + 2;
          continue;
        }
        if (holdBack(i)) break;
      }
      if (next === "\n") {
        flush();
        tokens.push({ kind: "break" });
        i += 2;
        continue;
      }
      if (next !== undefined && ASCII_PUNCTUATION.test(next)) {
        text += next;
        i += 2;
        continue;
      }
      if (next === undefined && open) break;
      text += char;
      i++;
      continue;
    }

    if (char === "\n") {
      text = text.replace(/[ \t]+$/, "");
      flush();
      tokens.push({ kind: "break" });
      i++;
      while (source[i] === " " || source[i] === "\t") i++;
      continue;
    }

    if (char === "`") {
      const run = runLength(source, i, "`");
      const close = closingBackticks(source, i + run, run);
      if (close >= 0 || open) {
        flush();
        let code = source.slice(i + run, close >= 0 ? close : undefined).replace(/\n/g, " ");
        if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ")) code = code.slice(1, -1);
        if (code) tokens.push({ kind: "text", text: code, marks: [CODE] });
        if (close < 0) break; // Still being written: shown as code already.
        i = close + run;
        continue;
      }
      text += source.slice(i, i + run);
      i += run;
      continue;
    }

    if (char === "$") {
      const run = runLength(source, i, "$");
      if (run === 2) {
        const close = source.indexOf("$$", i + 2);
        if (close > i + 2) {
          flush();
          tokens.push({ kind: "math", latex: source.slice(i + 2, close).trim() });
          i = close + 2;
          continue;
        }
        if (close < 0 && holdBack(i)) break;
      } else if (run === 1 && !isWhitespace(next)) {
        const close = closingDollar(source, i + 1);
        if (close >= 0) {
          flush();
          tokens.push({ kind: "math", latex: source.slice(i + 1, close) });
          i = close + 1;
          continue;
        }
        if (!/\d/.test(next ?? "") && holdBack(i)) break;
      } else if (run === 1 && next === undefined && open) {
        break;
      }
      text += source.slice(i, i + run);
      i += run;
      continue;
    }

    if (char === "!" && next === "[") {
      // An image: kept as a link to it.
      i++;
      continue;
    }

    if (char === "[") {
      const close = closingBracket(source, i);
      if (close < 0) {
        if (holdBack(i) && !source.includes("\n", i)) break;
      } else if (source[close + 1] === "(") {
        const end = source.indexOf(")", close + 2);
        if (end >= 0) {
          flush();
          const href = (
            source
              .slice(close + 2, end)
              .trim()
              .split(/\s+/)[0] ?? ""
          ).replace(/^<|>$/g, "");
          const label = parseInlineTokens(source.slice(i + 1, close));
          if (isSafeHref(href)) for (const token of label) addMark(token, linkMark(href));
          tokens.push(...label);
          i = end + 1;
          continue;
        }
        if (holdBack(i)) break;
      } else if (close === source.length - 1 && open && !source.startsWith("[cite:", i)) {
        break; // "[label]" may still get its "(url)".
      }
      text += char;
      i++;
      continue;
    }

    if (char === "<") {
      const autolink = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(source.slice(i));
      if (autolink?.[1]) {
        flush();
        tokens.push({ kind: "text", text: autolink[1], marks: [linkMark(autolink[1])] });
        i += autolink[0].length;
        continue;
      }
    }

    if (char === "*" || char === "_" || char === "~") {
      const run = runLength(source, i, char);
      if (open && i + run === source.length) break;
      if (char === "~" && run !== 2) {
        text += source.slice(i, i + run);
        i += run;
        continue;
      }
      const before = i > 0 ? source[i - 1] : undefined;
      const after = source[i + run];
      // A lone `*` beside CJK punctuation follows CommonMark and counts it as punctuation, so
      // `3*（2+1）*4` stays as written; `**` and `~~` let it stand like a letter (#1774).
      const punctuation = char === "*" && run === 1 ? isUnicodePunctuation : isPunctuation;
      const leftFlanking =
        !isWhitespace(after) &&
        (!punctuation(after) ||
          isWhitespace(before) ||
          punctuation(before) ||
          isCjk(before) ||
          isCjkPunctuation(before));
      const rightFlanking =
        !isWhitespace(before) &&
        (!punctuation(before) ||
          isWhitespace(after) ||
          punctuation(after) ||
          isCjk(after) ||
          isCjkPunctuation(after));
      flush();
      tokens.push({
        kind: "delimiter",
        char,
        count: run,
        // "_" doesn't emphasise inside words (snake_case), but may open or close beside punctuation.
        canOpen:
          char === "_"
            ? leftFlanking && (!rightFlanking || isUnicodePunctuation(before))
            : leftFlanking,
        canClose:
          char === "_"
            ? rightFlanking && (!leftFlanking || isUnicodePunctuation(after))
            : rightFlanking,
        marks: [],
      });
      i += run;
      continue;
    }

    text += char;
    i++;
  }
  flush();
  return tokens;
}

/** Which of bold, italic and strikethrough a character is in. */
export interface Look {
  bold?: true;
  italic?: true;
  strike?: true;
}

const withoutDelimiters = (text: string) => text.replace(/[*_~]/g, "");

/** `\*`, `\_`, `\~`, `\\` and `\<removed>` as the characters they stand for. */
export const withoutEmphasisEscapes = (text: string) =>
  text.replace(/\\([\\*_~]|<(?=\/?removed[\s/>]))/gi, "$1");

/** The characters that would read as emphasis or an escape in `text`, each escaped, so they stay as typed. */
export const escapeEmphasis = (text: string) => text.replace(/[\\*_~]/g, "\\$&");

/**
 * A typed `<removed>` escaped: unescaped, it is the mark around what a rewrite takes out
 * (#2180). Apart from `escapeEmphasis` because the words it is made of arrive one at a time.
 */
export const escapeRemovedMark = (text: string) => text.replace(/<(?=\/?removed[\s/>])/gi, "\\<");

/**
 * A line as its plain words with the look each character has from the
 * Markdown around it (#1897): `**Role.** The post` is "Role. The post" with
 * "Role." bold, and `price\\*volume` is "price*volume". Null when the line
 * holds anything else Markdown reads (code, a link), so it stays as it was
 * written. A formula is kept as
 * `$…$`.
 */
export function emphasisOf(source: string): { plain: string; looks: Look[] } | null {
  let plain = "";
  const looks: Look[] = [];
  const add = (text: string, look: Look) => {
    plain += text;
    for (let i = 0; i < text.length; i++) looks.push(look);
  };
  for (const token of parseInlineTokens(source)) {
    if (token.kind === "break") {
      add("\n", {});
    } else if (token.kind === "math") {
      add(`$${token.latex}$`, {});
    } else {
      const look: Look = {};
      for (const mark of token.marks) {
        if (mark.type !== "bold" && mark.type !== "italic" && mark.type !== "strike") return null;
        look[mark.type] = true;
      }
      add(token.kind === "text" ? token.text : token.char.repeat(token.count), look);
    }
  }
  const unescaped = source.replace(/\\([!-/:-@[-`{-~])/g, "$1");
  return withoutDelimiters(plain) === withoutDelimiters(unescaped) ? { plain, looks } : null;
}

/** A closed piece of inline Markdown (e.g. a link's label), with its emphasis matched. */
function parseInlineTokens(source: string): Token[] {
  const tokens = tokenize(source, false);
  matchDelimiters(tokens, false);
  return tokens;
}

function addMark(token: Token, mark: MarkJSON): void {
  if (token.kind !== "text" && token.kind !== "delimiter") return;
  // Code excludes every other mark.
  if (token.marks.some((each) => each.type === "code")) return;
  if (token.marks.some((each) => each.type === mark.type)) return;
  token.marks.push(mark);
}

const markFor = (char: string, count: number): MarkJSON => ({
  type: char === "~" ? "strike" : count >= 2 ? "bold" : "italic",
  attrs: {},
});

/** Pairs emphasis delimiters into bold, italic and strikethrough. With `open`, unclosed ones close at the end. */
function matchDelimiters(tokens: Token[], open: boolean): void {
  for (let closerAt = 0; closerAt < tokens.length; closerAt++) {
    const closer = tokens[closerAt] as Token;
    if (closer.kind !== "delimiter" || !closer.canClose || closer.count === 0) continue;
    for (let openerAt = closerAt - 1; openerAt >= 0; openerAt--) {
      const opener = tokens[openerAt] as Token;
      if (
        opener.kind !== "delimiter" ||
        opener.char !== closer.char ||
        !opener.canOpen ||
        opener.count === 0
      ) {
        continue;
      }
      if (closer.char === "~" && (opener.count < 2 || closer.count < 2)) continue;
      const used = closer.char === "~" || (opener.count >= 2 && closer.count >= 2) ? 2 : 1;
      const mark = markFor(closer.char, used);
      for (let k = openerAt + 1; k < closerAt; k++) addMark(tokens[k] as Token, mark);
      opener.count -= used;
      closer.count -= used;
      if (closer.count > 0) closerAt--; // Match what is left of the closer too.
      break;
    }
  }
  if (!open) return;
  for (let at = 0; at < tokens.length; at++) {
    const opener = tokens[at] as Token;
    if (opener.kind !== "delimiter" || !opener.canOpen || opener.count === 0) continue;
    if (opener.char === "~" && opener.count < 2) continue;
    const mark = markFor(opener.char, opener.count);
    for (let k = at + 1; k < tokens.length; k++) addMark(tokens[k] as Token, mark);
    opener.count = 0;
  }
}

function sameMarks(a: readonly MarkJSON[], b: readonly MarkJSON[]): boolean {
  if (a.length !== b.length) return false;
  const types = new Set(a.map((mark) => JSON.stringify(mark)));
  return b.every((mark) => types.has(JSON.stringify(mark)));
}

function toNodes(tokens: readonly Token[]): NodeJSON[] {
  const nodes: NodeJSON[] = [];
  const pushText = (text: string, marks: readonly MarkJSON[]) => {
    if (!text) return;
    const last = nodes.at(-1);
    if (last?.type === "text" && sameMarks(last.marks ?? [], marks)) {
      last.text = `${last.text ?? ""}${text}`;
      return;
    }
    nodes.push(
      marks.length > 0 ? { type: "text", text, marks: [...marks] } : { type: "text", text },
    );
  };
  for (const token of tokens) {
    if (token.kind === "text") pushText(token.text, token.marks);
    else if (token.kind === "delimiter") pushText(token.char.repeat(token.count), token.marks);
    else if (token.kind === "math") {
      if (token.latex) nodes.push({ type: "inlineMath", attrs: { latex: token.latex } });
    } else nodes.push({ type: "hardBreak" });
  }
  while (nodes[0]?.type === "hardBreak") nodes.shift();
  while (nodes.at(-1)?.type === "hardBreak") nodes.pop();
  return nodes;
}

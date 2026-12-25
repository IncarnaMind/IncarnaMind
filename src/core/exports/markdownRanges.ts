import type { TableAlign } from "../../shared/markdownTables";
import type { Block, Inline } from "../mindText";

/** 1-based inclusive line span of a top-level Block inside rendered Markdown (#4854). */
export interface MarkdownBlockRange {
  readonly startLine: number;
  readonly endLine: number;
}

/** 1-based start line and plain text of a rendered top-level heading Block (#4915). */
export interface MarkdownHeadingEntry {
  readonly startLine: number;
  readonly text: string;
}

/** Nearest heading at or above `startLine` in rendered Markdown, or "" when none precedes it. */
export function headingAboveLine(
  headings: readonly MarkdownHeadingEntry[],
  startLine: number,
): string {
  let heading = "";
  for (const entry of headings) {
    if (entry.startLine > startLine) break;
    heading = entry.text;
  }
  return heading;
}

function headingPlainText(inlines: readonly Inline[]): string {
  let out = "";
  for (const inline of inlines) {
    if (inline.kind === "text") out += inline.text;
    else if (inline.kind === "math") out += inline.latex;
    else if (inline.kind === "figure") out += inline.figure.shown;
    else if (inline.kind === "break") out += "\n";
  }
  return out.split("\n")[0]?.trim() ?? "";
}

function countLines(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) n += 1;
  return n;
}

/**
 * Renders top-level Blocks and records each `block.blockId`'s 1-based inclusive line span in the
 * full Markdown document, starting after `titlePart` when present. Produces the exact same joined
 * body as rendering without ranges.
 */
export function renderTopBlocksWithRanges(
  blocks: readonly Block[],
  renderBlock: (block: Block) => string,
  titlePart: string | null,
): {
  body: string;
  blockRanges: Map<string, MarkdownBlockRange>;
  headings: MarkdownHeadingEntry[];
} {
  const blockRanges = new Map<string, MarkdownBlockRange>();
  const headings: MarkdownHeadingEntry[] = [];
  const rendered: string[] = [];
  let line = titlePart !== null ? 1 + countLines(titlePart) + 2 : 1;
  for (const block of blocks) {
    const text = renderBlock(block);
    if (text.trim() === "") continue;
    rendered.push(text);
    const startLine = line;
    const endLine = startLine + countLines(text);
    if (block.blockId) {
      const prev = blockRanges.get(block.blockId);
      blockRanges.set(block.blockId, { startLine: prev ? prev.startLine : startLine, endLine });
      if (block.kind === "heading") {
        const headingText = headingPlainText(block.content);
        if (headingText !== "") headings.push({ startLine, text: headingText });
      }
    }
    line = endLine + 2;
  }
  return { body: rendered.join("\n\n"), blockRanges, headings };
}

const isBlankParagraph = (block: Block) =>
  block.kind === "paragraph" &&
  block.content.every(
    (each) => each.kind === "break" || (each.kind === "text" && !each.text.trim()),
  );

/**
 * The lists that come right after one of their own kind, blank paragraphs left out as Markdown
 * leaves them out: written with the same marker the two would be read as one, numbered through.
 * `levelTold`: a list that starts deeper has its level written above it, which parts it already.
 */
export function listsAfterTheirLike(blocks: readonly Block[], levelTold: boolean): Set<Block> {
  const after = new Set<Block>();
  let before: Block | undefined;
  for (const block of blocks) {
    if (isBlankParagraph(block)) continue;
    const alike =
      block.kind === "list" &&
      before?.kind === "list" &&
      block.ordered === before.ordered &&
      !(levelTold && block.numbering?.level);
    if (alike && before && !after.has(before)) after.add(block);
    before = block;
  }
  return after;
}

/** A break after a paragraph's last words shows nothing, and Markdown would show its backslash. */
export function withoutLastBreaks(content: readonly Inline[]): readonly Inline[] {
  return content.slice(0, content.findLastIndex((each) => each.kind !== "break") + 1);
}

/** A column's cell in a table's delimiter row, which says how the column is aligned. */
export function delimiter(align: TableAlign | undefined): string {
  switch (align) {
    case "left":
      return ":---";
    case "center":
      return ":---:";
    case "right":
      return "---:";
    default:
      return "---";
  }
}

/**
 * Text with CriticMarkup's delimiters escaped, so only the writer opens or closes a change or its
 * note. Not in a code span, which would show the backslash.
 */
export const notCriticMarkup = (text: string) =>
  text.replace(
    /\\[\\`]|(`+)(?!`).*?(?<!`)\1(?!`)|(\{)(?=\+\+|--|>>|~~|==)|(\+\+|--|<<|~~|==)\}/gs,
    (all, _code, opening, closing) => (opening ? "\\{" : closing ? `${closing}\\}` : all),
  );

export function codeSpan(text: string, inTable: boolean): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  // A space at both ends is taken off when the code is read.
  const pad = /^`|`$|^ .*[^ ].* $/s.test(text) ? " " : "";
  const code = inTable ? text.replace(/\|/g, "\\|") : text;
  return `${fence}${pad}${code}${pad}${fence}`;
}

/**
 * Escapes what would start a heading, a quote, a list or a thematic break at the start of a line of
 * a paragraph, without the spaces before its words: they show nothing, and would make a list item's
 * own list no longer its own, or the line code.
 */
export function escapeLineStart(line: string): string {
  const text = line.replace(/^[ \t]+/, "");
  // "\[" would begin a formula for readers that take LaTeX's brackets; its "\]" keeps it from being a link.
  if (text.startsWith("\\[")) return text.slice(1);
  if (/^(#{1,6}|[+-])([ \t]|$)/.test(text) || text.startsWith(">")) return `\\${text}`;
  if (/^(-+|=+)[ \t]*$/.test(text)) return `\\${text}`;
  const ordered = /^(\d{1,9})[.)]([ \t]|$)/.exec(text);
  if (ordered?.[1]) return `${ordered[1]}\\${text.slice(ordered[1].length)}`;
  return text;
}

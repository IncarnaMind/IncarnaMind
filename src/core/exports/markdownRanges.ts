import type { TableAlign } from "../../shared/markdownTables";
import type { Block } from "../mindText";

/** 1-based inclusive line span of a top-level Block inside rendered Markdown (#4854). */
export interface MarkdownBlockRange {
  readonly startLine: number;
  readonly endLine: number;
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
): { body: string; blockRanges: Map<string, MarkdownBlockRange> } {
  const blockRanges = new Map<string, MarkdownBlockRange>();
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
    }
    line = endLine + 2;
  }
  return { body: rendered.join("\n\n"), blockRanges };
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

/** Text with CriticMarkup's delimiters escaped, so only the writer opens or closes a change or its note. */
export const notCriticMarkup = (text: string) =>
  text.replace(/\{(?=\+\+|--|>>|~~|==)/g, "\\{").replace(/(\+\+|--|<<|~~|==)\}/g, "$1\\}");

export function codeSpan(text: string, inTable: boolean): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  const code = inTable ? text.replace(/\|/g, "\\|") : text;
  return `${fence}${pad}${code}${pad}${fence}`;
}

/**
 * Escapes what would start a heading, a quote, a list or a thematic break at
 * the start of a line of a paragraph.
 */
export function escapeLineStart(line: string): string {
  const indent = /^ {0,3}/.exec(line)?.[0] ?? "";
  const rest = line.slice(indent.length);
  if (/^(#{1,6}|[+-])([ \t]|$)/.test(rest) || rest.startsWith(">")) return `${indent}\\${rest}`;
  if (/^(-+|=+)[ \t]*$/.test(rest)) return `${indent}\\${rest}`;
  const ordered = /^(\d{1,9})[.)]([ \t]|$)/.exec(rest);
  if (ordered?.[1]) return `${indent}${ordered[1]}\\${rest.slice(ordered[1].length)}`;
  return line;
}

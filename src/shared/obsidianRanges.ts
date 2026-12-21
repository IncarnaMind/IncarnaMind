import { type Block, type Inline, parseMarkdown } from "./markdownParse";
import type { CodeRange } from "./obsidianInline";

export interface RawLine {
  start: number;
  end: number;
  text: string;
}

export function splitRawLines(source: string): RawLine[] {
  const lines: RawLine[] = [];
  let start = 0;
  while (start <= source.length) {
    const newline = source.indexOf("\n", start);
    const end = newline < 0 ? source.length : newline;
    const textEnd = end > start && source[end - 1] === "\r" ? end - 1 : end;
    lines.push({ start, end: textEnd, text: source.slice(start, textEnd) });
    if (newline < 0) break;
    start = newline + 1;
  }
  return lines;
}

function inlineBounds(inlines: readonly Inline[]): CodeRange | null {
  let min = Number.POSITIVE_INFINITY;
  let max = -1;
  const visit = (list: readonly Inline[]) => {
    for (const node of list) {
      if (node.kind === "text" || node.kind === "code" || node.kind === "embed") {
        if (node.start < min) min = node.start;
        if (node.end > max) max = node.end;
      } else if (
        node.kind === "strong" ||
        node.kind === "em" ||
        node.kind === "strike" ||
        node.kind === "highlight" ||
        node.kind === "link" ||
        node.kind === "wikilink"
      ) {
        visit(node.children);
      }
    }
  };
  visit(inlines);
  return max >= min ? { start: min, end: max } : null;
}

/**
 * Parses raw Markdown once with `parseMarkdown` to locate every code range (fenced at any list or
 * quote depth, indented, and inline) and every table/heading line where embeds must not add breaks.
 */
export function collectObsidianMarkdownRanges(source: string): {
  codeRanges: CodeRange[];
  verbatimRanges: CodeRange[];
  noBreakRanges: CodeRange[];
} {
  const blocks = parseMarkdown(source);
  const codeRanges: CodeRange[] = [];
  const verbatimRanges: CodeRange[] = [];
  const noBreakRanges: CodeRange[] = [];

  const visitInlines = (inlines: readonly Inline[]) => {
    for (const node of inlines) {
      if (node.kind === "code") {
        let ticks = 0;
        while (node.start - ticks > 0 && source[node.start - ticks - 1] === "`") ticks++;
        codeRanges.push({
          start: node.start - ticks,
          end: Math.min(source.length, node.end + ticks),
        });
      } else if (
        node.kind === "strong" ||
        node.kind === "em" ||
        node.kind === "strike" ||
        node.kind === "highlight" ||
        node.kind === "link" ||
        node.kind === "wikilink"
      ) {
        visitInlines(node.children);
      }
    }
  };

  const visitBlocks = (list: readonly Block[]) => {
    for (const block of list) {
      switch (block.kind) {
        case "verbatim":
          codeRanges.push({ start: block.start, end: block.end });
          verbatimRanges.push({ start: block.start, end: block.end });
          break;
        case "heading": {
          const bounds = inlineBounds(block.inlines);
          if (bounds) noBreakRanges.push(bounds);
          visitInlines(block.inlines);
          break;
        }
        case "paragraph":
          visitInlines(block.inlines);
          break;
        case "quote":
          visitBlocks(block.blocks);
          break;
        case "list":
          for (const item of block.items) {
            visitInlines(item.inlines);
            visitBlocks(item.children);
          }
          break;
        case "table": {
          const allCells = [...block.head, ...block.rows.flat()];
          let min = Number.POSITIVE_INFINITY;
          let max = -1;
          for (const cell of allCells) {
            const bounds = inlineBounds(cell);
            if (bounds) {
              if (bounds.start < min) min = bounds.start;
              if (bounds.end > max) max = bounds.end;
            }
            visitInlines(cell);
          }
          if (max >= min) noBreakRanges.push({ start: min, end: max });
          break;
        }
        default:
          break;
      }
    }
  };

  visitBlocks(blocks);
  codeRanges.sort((a, b) => a.start - b.start || a.end - b.end);
  verbatimRanges.sort((a, b) => a.start - b.start || a.end - b.end);
  noBreakRanges.sort((a, b) => a.start - b.start || a.end - b.end);
  return { codeRanges, verbatimRanges, noBreakRanges };
}

export function rangesOnLine(
  ranges: readonly CodeRange[],
  line: RawLine,
  cursor: { at: number },
): CodeRange[] {
  while (cursor.at < ranges.length && (ranges[cursor.at] as CodeRange).end <= line.start) {
    cursor.at++;
  }
  const out: CodeRange[] = [];
  for (let i = cursor.at; i < ranges.length; i++) {
    const r = ranges[i] as CodeRange;
    if (r.start >= line.end) break;
    const s = Math.max(r.start, line.start) - line.start;
    const e = Math.min(r.end, line.end) - line.start;
    if (e > s) out.push({ start: s, end: e });
  }
  return out;
}

export function overlapsRange(
  ranges: readonly CodeRange[],
  line: RawLine,
  cursor: { at: number },
): boolean {
  while (cursor.at < ranges.length && (ranges[cursor.at] as CodeRange).end <= line.start) {
    cursor.at++;
  }
  const r = ranges[cursor.at];
  return r !== undefined && r.start < line.end && r.end > line.start;
}

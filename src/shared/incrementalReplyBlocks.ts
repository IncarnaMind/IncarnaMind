/**
 * Incremental parser for streaming Note conversation replies (#4106): settles completed top-level
 * blocks and completed Markdown table rows once so each streaming chunk parses only the trailing
 * delta while matching `replyBlocks(text, citations, { streaming })` exactly.
 */

import { markdownToBlocks, parseTableRow } from "../core/answers/markdown";
import type { Citation, NoteCitation } from "../core/api";
import type { NodeJSON } from "./blockJson";
import { hasTablePipe, type TableAlign, tableCellRanges, tableStart } from "./markdownTables";
import { applyReplyCitations } from "./replyBlocks";

const TOKEN = /\[cite:([a-z0-9]{1,32})\]/g;
const START_LEVEL = /^<!-- start-level: ([1-8]) -->$/;
const FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
const FENCE_LINE = /^[ \t]*(?:`{3,}|~{3,})/;
const MATH_BLOCK = /^ {0,3}(\$\$|\\\[)(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>/;
const PIPE_ROW = /^ {0,3}[|｜]/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
const PARTIAL_MARKER = /^[ \t]*(?:[-*+_]{1,2}|\d{1,9}[.)]?|#{1,6}|>|[`~]{1,2}|\$|\\)$/;

const isBlank = (line: string) => line.trim() === "";
const hasFenceLine = (line: string): boolean => {
  if (FENCE_LINE.test(line)) return true;
  const item = LIST_ITEM.exec(line);
  return item !== null && FENCE_LINE.test(item[4] ?? "");
};
const startsBlock = (line: string) =>
  FENCE.test(line) ||
  MATH_BLOCK.test(line) ||
  HEADING.test(line) ||
  RULE.test(line) ||
  QUOTE.test(line) ||
  LIST_ITEM.test(line);

const sameCitation = (a: Citation | null, b: Citation | null): boolean =>
  a === b || (a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));

interface LineSpan {
  text: string;
  start: number;
  end: number;
  complete: boolean;
}

function scanLines(source: string, from: number): LineSpan[] {
  const lines: LineSpan[] = [];
  let pos = from;
  while (pos < source.length) {
    const nl = source.indexOf("\n", pos);
    if (nl === -1) {
      lines.push({ text: source.slice(pos), start: pos, end: source.length, complete: false });
      break;
    }
    lines.push({ text: source.slice(pos, nl), start: pos, end: nl + 1, complete: true });
    pos = nl + 1;
  }
  return lines;
}

/** Finds a settled non-table top-level block starting at `lines[i]`, or null if still open. */
function settledBlockSpan(
  lines: readonly LineSpan[],
  i: number,
  streaming: boolean,
): { chunkEnd: number; nextOffset: number; nextIdx: number } | null {
  const span = lines[i] as LineSpan;
  const done = (s: LineSpan | undefined) => s !== undefined && (s.complete || !streaming);
  if (HEADING.test(span.text) || RULE.test(span.text)) {
    return { chunkEnd: span.end, nextOffset: span.end, nextIdx: i + 1 };
  }
  const fence = FENCE.exec(span.text);
  if (fence) {
    const marker = fence[2] ?? "```";
    const closer = new RegExp(`^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}[ \\t]*$`);
    for (let end = i + 1; end < lines.length; end++) {
      const cand = lines[end] as LineSpan;
      if (done(cand) && closer.test(cand.text)) {
        return { chunkEnd: cand.end, nextOffset: cand.end, nextIdx: end + 1 };
      }
    }
    return null;
  }
  if (START_LEVEL.test(span.text.trim()) || MATH_BLOCK.test(span.text)) return null;
  if (LIST_ITEM.test(span.text)) {
    if (hasFenceLine(span.text)) return null;
    for (let end = i + 1; end < lines.length; end++) {
      const cand = lines[end] as LineSpan;
      if (!done(cand) || hasFenceLine(cand.text)) return null;
      if (!isBlank(cand.text)) continue;
      let next = end + 1;
      while (next < lines.length && isBlank((lines[next] as LineSpan).text)) {
        if (!done(lines[next])) return null;
        next++;
      }
      const following = lines[next];
      if (!done(following)) return null;
      if (
        !LIST_ITEM.test((following as LineSpan).text) &&
        !/^[ \t]/.test((following as LineSpan).text)
      ) {
        return { chunkEnd: cand.start, nextOffset: cand.end, nextIdx: end + 1 };
      }
      end = next - 1;
    }
    return null;
  }
  const isQuote = QUOTE.test(span.text);
  if (!isQuote && PIPE_ROW.test(span.text) && !done(lines[i + 1])) return null;
  for (let end = i + 1; end < lines.length; end++) {
    const cand = lines[end] as LineSpan;
    if (isBlank(cand.text)) {
      return done(cand) ? { chunkEnd: cand.start, nextOffset: cand.end, nextIdx: end + 1 } : null;
    }
    if (!done(cand)) return null;
    if (isQuote && QUOTE.test(cand.text)) continue;
    if (isQuote && FENCE_LINE.test(cand.text)) return null;
    if (startsBlock(cand.text)) {
      return { chunkEnd: cand.start, nextOffset: cand.start, nextIdx: end };
    }
    const after = lines[end + 1];
    if (done(after)) {
      if (tableStart([cand.text, (after as LineSpan).text], 0)) {
        return { chunkEnd: cand.start, nextOffset: cand.start, nextIdx: end };
      }
    } else if (PIPE_ROW.test(cand.text)) {
      return null;
    }
  }
  return null;
}

interface ActiveTable {
  align: readonly TableAlign[];
  settledRows: NodeJSON[];
  rowEndOffset: number;
}

export interface IncrementalReplyParser {
  update(text: string, citations: readonly NoteCitation[], streaming: boolean): NodeJSON[];
  reset(): void;
}

export function createIncrementalReplyParser(): IncrementalReplyParser {
  let settledBlocks: NodeJSON[] = [];
  let settledOffset = 0;
  let settledPrefix = "";
  let activeTable: ActiveTable | null = null;
  const settledTokens = new Map<string, Citation | null>();

  const reset = () => {
    settledBlocks = [];
    settledOffset = 0;
    settledPrefix = "";
    activeTable = null;
    settledTokens.clear();
  };

  const recordTokens = (chunk: string, byToken: ReadonlyMap<string, NoteCitation>) => {
    if (!chunk.includes("[cite:")) return;
    for (const match of chunk.matchAll(TOKEN)) {
      const token = match[1];
      if (token && !settledTokens.has(token)) {
        settledTokens.set(token, byToken.get(token)?.citation ?? null);
      }
    }
  };

  const tokensStillMatch = (byToken: ReadonlyMap<string, NoteCitation>): boolean => {
    for (const [token, prev] of settledTokens) {
      if (!sameCitation(prev, byToken.get(token)?.citation ?? null)) return false;
    }
    return true;
  };

  const parseChunk = (
    chunk: string,
    byToken: ReadonlyMap<string, NoteCitation>,
    streaming: boolean,
  ) =>
    applyReplyCitations(
      markdownToBlocks(chunk, streaming ? { streaming: true } : undefined),
      byToken,
    );

  const parseRow = (
    line: string,
    align: readonly TableAlign[],
    header: boolean,
    open: boolean,
    byToken: ReadonlyMap<string, NoteCitation>,
  ): NodeJSON => {
    const raw = parseTableRow(line, align, header, open);
    if (!open) recordTokens(line, byToken);
    return applyReplyCitations([raw], byToken)[0] ?? raw;
  };

  const renderOpenTable = (
    table: ActiveTable,
    tail: LineSpan | undefined,
    byToken: ReadonlyMap<string, NoteCitation>,
  ): NodeJSON[] => {
    if (!tail || tail.complete) {
      return [...settledBlocks, { type: "table", content: table.settledRows }];
    }
    const tailText = PARTIAL_MARKER.test(tail.text) ? "" : tail.text;
    if (tailText !== "" && !isBlank(tailText) && hasTablePipe(tailText) && !startsBlock(tailText)) {
      const rows = tableCellRanges(tailText).some((cell) => cell.end > cell.start)
        ? [...table.settledRows, parseRow(tailText, table.align, false, true, byToken)]
        : table.settledRows;
      return [...settledBlocks, { type: "table", content: rows }];
    }
    const tailBlocks = tailText.trim() !== "" ? parseChunk(tailText, byToken, true) : [];
    return [...settledBlocks, { type: "table", content: table.settledRows }, ...tailBlocks];
  };

  return {
    reset,
    update(text, citations, streaming) {
      const normalized = text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
      const byToken = new Map<string, NoteCitation>();
      for (const each of citations) byToken.set(each.token, each);

      const prefixEnd = activeTable ? activeTable.rowEndOffset : settledOffset;
      if (prefixEnd > 0 && (!normalized.startsWith(settledPrefix) || !tokensStillMatch(byToken))) {
        reset();
      }

      const advanceTable = (
        lines: readonly LineSpan[],
        fromIdx: number,
      ): { closedAt: number } | { open: ActiveTable; tail: LineSpan | undefined } => {
        const table = activeTable as ActiveTable;
        for (let idx = fromIdx; idx < lines.length; idx++) {
          const span = lines[idx] as LineSpan;
          if (!span.complete && streaming) return { open: table, tail: span };
          if (isBlank(span.text) || !hasTablePipe(span.text) || startsBlock(span.text)) {
            settledBlocks.push({ type: "table", content: table.settledRows });
            settledOffset = span.start;
            activeTable = null;
            return { closedAt: idx };
          }
          table.settledRows.push(parseRow(span.text, table.align, false, false, byToken));
          table.rowEndOffset = span.end;
        }
        if (!streaming) {
          settledBlocks.push({ type: "table", content: table.settledRows });
          settledOffset = normalized.length;
          activeTable = null;
          return { closedAt: lines.length };
        }
        return { open: table, tail: undefined };
      };

      const lines = scanLines(normalized, activeTable ? activeTable.rowEndOffset : settledOffset);
      let i = 0;

      if (activeTable) {
        const progressed = advanceTable(lines, 0);
        if ("open" in progressed) {
          settledPrefix = normalized.slice(0, progressed.open.rowEndOffset);
          return renderOpenTable(progressed.open, progressed.tail, byToken);
        }
        i = progressed.closedAt;
      }

      while (i < lines.length) {
        const span = lines[i] as LineSpan;
        if (!span.complete && streaming) break;
        if (isBlank(span.text)) {
          settledOffset = span.end;
          i++;
          continue;
        }
        const nextSpan = lines[i + 1];
        if (nextSpan && (nextSpan.complete || !streaming)) {
          const align = tableStart([span.text, nextSpan.text], 0);
          if (align) {
            const headerRow = parseRow(span.text, align, true, false, byToken);
            activeTable = { align, settledRows: [headerRow], rowEndOffset: nextSpan.end };
            const progressed = advanceTable(lines, i + 2);
            if ("open" in progressed) {
              settledPrefix = normalized.slice(0, progressed.open.rowEndOffset);
              return renderOpenTable(progressed.open, progressed.tail, byToken);
            }
            i = progressed.closedAt;
            continue;
          }
        }
        const settled = settledBlockSpan(lines, i, streaming);
        if (!settled) break;
        const chunk = normalized.slice(span.start, settled.chunkEnd);
        if (!FENCE.test(span.text)) recordTokens(chunk, byToken);
        settledBlocks.push(...parseChunk(chunk, byToken, false));
        settledOffset = settled.nextOffset;
        i = settled.nextIdx;
      }

      settledPrefix = normalized.slice(0, settledOffset);
      const tail = normalized.slice(settledOffset);
      const effectiveTail =
        streaming && PARTIAL_MARKER.test(tail.slice(tail.lastIndexOf("\n") + 1))
          ? tail.slice(0, tail.lastIndexOf("\n") + 1)
          : tail;
      if (effectiveTail.trim() === "") {
        return settledBlocks.length > 0 ? [...settledBlocks] : [{ type: "paragraph" }];
      }
      const tailBlocks = parseChunk(tail, byToken, streaming);
      if (
        settledBlocks.length > 0 &&
        tailBlocks.length === 1 &&
        tailBlocks[0]?.type === "paragraph" &&
        !tailBlocks[0].content?.length
      ) {
        return [...settledBlocks];
      }
      return [...settledBlocks, ...tailBlocks];
    },
  };
}

import { type ObsidianSpan, type TransformState, transformObsidianLine } from "./obsidianInline";
import {
  collectObsidianMarkdownRanges,
  overlapsRange,
  type RawLine,
  rangesOnLine,
  splitRawLines,
} from "./obsidianRanges";
import {
  extractObsidianFrontMatter,
  type ObsidianProperties,
  type ObsidianPropertyEntry,
  type ObsidianPropertyScalar,
  type ObsidianPropertyValue,
} from "./obsidianYaml";

export type {
  ObsidianProperties,
  ObsidianPropertyEntry,
  ObsidianPropertyScalar,
  ObsidianPropertyValue,
  ObsidianSpan,
};

export interface ObsidianCallout {
  /** Character offset in `body` where the callout quote line starts. */
  offset: number;
  /** Lowercased callout type (e.g. "note", "warning", "tip"). */
  type: string;
}

export interface ObsidianLineOffset {
  /** Offset in `body` where this raw source line's output starts (`start === end` when hidden). */
  start: number;
  /** Offset in `body` where this raw source line's output ends. */
  end: number;
}

export interface ObsidianNote {
  properties: ObsidianProperties;
  aliases: string[];
  /** Readable Markdown text used everywhere: Passages, search, laid-out copy, Check, Citations, viewer. */
  body: string;
  /** Spans in `body` for wikilinks, embeds, and `==highlights==`. */
  spans: ObsidianSpan[];
  /** Callout quotes in `body`, keyed by their starting offset. */
  callouts: ObsidianCallout[];
  /** Output span in `body` for every raw line of `source` (0-indexed, same count as `markdownUnits`). */
  lineOffsets: ObsidianLineOffset[];
  /** 0-based raw line indices inside a Markdown verbatim code block (fenced or indented). */
  codeLines: ReadonlySet<number>;
}

const CALLOUT_RE = /^((?: {0,3}> ?)+)\[!([a-zA-Z0-9_-]+)\]([+-])?(?:[ \t]+(.*))?$/;
const QUOTE_PREFIX_RE = /^((?: {0,3}> ?)+)/;

function capitalize(word: string): string {
  const first = word[0];
  return first ? first.toUpperCase() + word.slice(1).toLowerCase() : "";
}

function quoteDepthOf(prefix: string): number {
  let count = 0;
  for (const ch of prefix) if (ch === ">") count++;
  return count;
}

/**
 * Parses an Obsidian vault Markdown note into its Properties, aliases, single readable text `body`,
 * exact offsets in `body` for wikilinks, embeds, highlights, and callouts, and per-raw-line output
 * offsets so `obsidianUnits` keeps main's exact Unit numbers (Rule 1, #576).
 */
export function parseObsidianNote(source: string): ObsidianNote {
  const { properties, aliases, bodyStart } = extractObsidianFrontMatter(source);
  const rawLines = splitRawLines(source);
  const lineOffsets: ObsidianLineOffset[] = rawLines.map(() => ({ start: 0, end: 0 }));
  const codeLines = new Set<number>();

  if (bodyStart >= source.length) {
    return { properties, aliases, body: "", spans: [], callouts: [], lineOffsets, codeLines };
  }

  // Blank front matter with equal-length spaces so `parseMarkdown` offsets match `source` 1-to-1
  // and a horizontal `---` rule right after front matter isn't mistaken for YAML.
  const masked =
    bodyStart > 0
      ? source.slice(0, bodyStart).replace(/[^\n]/g, " ") + source.slice(bodyStart)
      : source;
  const { codeRanges, verbatimRanges, noBreakRanges } = collectObsidianMarkdownRanges(masked);

  const state: TransformState = { out: "", spans: [], inComment: false };
  const callouts: ObsidianCallout[] = [];
  const codeCursor = { at: 0 };
  const verbatimCursor = { at: 0 };
  const noBreakCursor = { at: 0 };
  let needNewline = false;

  for (let idx = 0; idx < rawLines.length; idx++) {
    const rawLine = rawLines[idx] as RawLine;
    if (rawLine.start < bodyStart) {
      lineOffsets[idx] = { start: 0, end: 0 };
      continue;
    }

    const line = rawLine.text;
    const inVerbatim = overlapsRange(verbatimRanges, rawLine, verbatimCursor);
    if (inVerbatim) codeLines.add(idx);
    const lineCodes = rangesOnLine(codeRanges, rawLine, codeCursor);
    const noEmbedBreak = overlapsRange(noBreakRanges, rawLine, noBreakCursor);

    if (inVerbatim && !state.inComment) {
      if (needNewline) state.out += "\n";
      const lineStart = state.out.length;
      state.out += line;
      lineOffsets[idx] = { start: lineStart, end: state.out.length };
      needNewline = true;
      continue;
    }

    if (!state.inComment && !inVerbatim) {
      const calloutMatch = CALLOUT_RE.exec(line);
      if (calloutMatch) {
        const quotePrefix = calloutMatch[1] ?? "";
        const type = calloutMatch[2] ?? "";
        const rawTitle = (calloutMatch[4] ?? "").trim();
        const titleOffsetInLine = rawTitle !== "" ? line.indexOf(rawTitle, quotePrefix.length) : -1;
        const titleCodes =
          titleOffsetInLine >= 0
            ? lineCodes
                .map((r) => ({
                  start: Math.max(0, r.start - titleOffsetInLine),
                  end: Math.min(rawTitle.length, r.end - titleOffsetInLine),
                }))
                .filter((r) => r.end > r.start)
            : [];
        if (needNewline) state.out += "\n";
        const lineStart = state.out.length;
        callouts.push({ offset: lineStart, type: type.toLowerCase() });
        state.out += quotePrefix;
        if (rawTitle !== "") {
          transformObsidianLine(rawTitle, state, "", false, titleCodes);
        } else {
          state.out += capitalize(type);
        }
        const nextLine = rawLines[idx + 1]?.text;
        if (nextLine !== undefined) {
          const nextQuote = QUOTE_PREFIX_RE.exec(nextLine);
          const nextPrefix = nextQuote?.[1];
          if (
            nextPrefix &&
            quoteDepthOf(nextPrefix) >= quoteDepthOf(quotePrefix) &&
            nextLine.slice(nextPrefix.length).trim() !== ""
          ) {
            state.out += `\n${quotePrefix.trimEnd()}`;
          }
        }
        lineOffsets[idx] = { start: lineStart, end: state.out.length };
        needNewline = true;
        continue;
      }
    }

    const qm = QUOTE_PREFIX_RE.exec(line);
    const quotePrefix = qm?.[1] ?? "";
    const before = state.out.length;
    const prevNeedNewline: boolean = needNewline;
    if (needNewline) state.out += "\n";
    const lineBodyStart = state.out.length;
    const wasInComment = state.inComment;
    transformObsidianLine(line, state, quotePrefix, !noEmbedBreak, lineCodes);
    const produced = state.out.slice(lineBodyStart);
    if (
      (line.trim() !== "" && produced.trim() === "") ||
      (wasInComment && produced.trim() === "")
    ) {
      state.out = state.out.slice(0, before);
      needNewline = prevNeedNewline;
      lineOffsets[idx] = { start: before, end: before };
    } else if (!prevNeedNewline && line.trim() === "") {
      state.out = state.out.slice(0, before);
      lineOffsets[idx] = { start: before, end: before };
    } else {
      lineOffsets[idx] = { start: lineBodyStart, end: state.out.length };
      needNewline = true;
    }
  }

  return {
    properties,
    aliases,
    body: state.out,
    spans: state.spans,
    callouts,
    lineOffsets,
    codeLines,
  };
}

/**
 * Reads an older stored quote through the vault reader when it differs from the raw text,
 * returning null when the quote has no vault markup or reads empty (Rule 2, #576).
 */
export function vaultReadableQuote(quote: string): string | null {
  const trimmed = quote.trim();
  if (trimmed === "") return null;
  const cleaned = parseObsidianNote(trimmed).body.trim();
  return cleaned !== "" && cleaned !== trimmed ? cleaned : null;
}

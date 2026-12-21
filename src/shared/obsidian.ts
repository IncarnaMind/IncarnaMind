import { type ObsidianSpan, type TransformState, transformObsidianLine } from "./obsidianInline";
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

export interface ObsidianNote {
  properties: ObsidianProperties;
  aliases: string[];
  /** Readable Markdown text used everywhere: Passages, search, laid-out copy, Check, Citations, viewer. */
  body: string;
  /** Spans in `body` for wikilinks, embeds, and `==highlights==`. */
  spans: ObsidianSpan[];
  /** Callout quotes in `body`, keyed by their starting offset. */
  callouts: ObsidianCallout[];
}

const FENCE_RE = /^((?: {0,3}> ?)*) {0,3}(`{3,}|~{3,})/;
const CALLOUT_RE = /^((?: {0,3}> ?)+)\[!([a-zA-Z0-9_-]+)\]([+-])?(?:[ \t]+(.*))?$/;
const QUOTE_PREFIX_RE = /^((?: {0,3}> ?)+)/;

function splitLines(text: string): string[] {
  return text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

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
 * and exact offsets in `body` for wikilinks, embeds, highlights, and callouts.
 */
export function parseObsidianNote(source: string): ObsidianNote {
  const { properties, aliases, bodyStart } = extractObsidianFrontMatter(source);
  const rawBody = source.slice(bodyStart);
  if (rawBody === "") {
    return { properties, aliases, body: "", spans: [], callouts: [] };
  }

  const lines = splitLines(rawBody);
  const state: TransformState = { out: "", spans: [], inComment: false };
  const callouts: ObsidianCallout[] = [];
  let fence: { char: "`" | "~"; len: number; quoteDepth: number } | null = null;
  let needNewline = false;

  const appendNewline = () => {
    if (needNewline) state.out += "\n";
    needNewline = true;
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx] ?? "";

    if (fence !== null) {
      appendNewline();
      state.out += line;
      const closeMatch = FENCE_RE.exec(line);
      if (closeMatch) {
        const prefix = closeMatch[1] ?? "";
        const marker = closeMatch[2] ?? "";
        const after = line.slice(closeMatch[0].length);
        if (
          quoteDepthOf(prefix) === fence.quoteDepth &&
          marker[0] === fence.char &&
          marker.length >= fence.len &&
          /^[ \t]*$/.test(after)
        ) {
          fence = null;
        }
      }
      continue;
    }

    if (state.inComment) {
      const close = line.indexOf("%%");
      if (close < 0) continue;
      state.inComment = false;
      const rest = line.slice(close + 2);
      if (rest.trim() === "") continue;
      appendNewline();
      const qm = QUOTE_PREFIX_RE.exec(rest);
      transformObsidianLine(rest, state, qm?.[1] ?? "", true);
      continue;
    }

    const trimmed = line.trim();
    if (trimmed.startsWith("%%")) {
      const close = trimmed.indexOf("%%", 2);
      if (close < 0) {
        state.inComment = true;
        continue;
      }
      if (trimmed.slice(close + 2).trim() === "") continue;
    }

    const openFence = FENCE_RE.exec(line);
    if (openFence) {
      const prefix = openFence[1] ?? "";
      const marker = openFence[2] ?? "";
      const char = marker[0] === "~" ? "~" : "`";
      const rest = line.slice(openFence[0].length);
      if (char !== "`" || !rest.includes("`")) {
        fence = { char, len: marker.length, quoteDepth: quoteDepthOf(prefix) };
        appendNewline();
        state.out += line;
        continue;
      }
    }

    const calloutMatch = CALLOUT_RE.exec(line);
    if (calloutMatch) {
      const quotePrefix = calloutMatch[1] ?? "";
      const type = calloutMatch[2] ?? "";
      const rawTitle = (calloutMatch[4] ?? "").trim();
      appendNewline();
      callouts.push({ offset: state.out.length, type: type.toLowerCase() });
      state.out += quotePrefix;
      if (rawTitle !== "") {
        transformObsidianLine(rawTitle, state, "", false);
      } else {
        state.out += capitalize(type);
      }
      const nextLine = lines[idx + 1];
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
      continue;
    }

    const qm = QUOTE_PREFIX_RE.exec(line);
    const quotePrefix = qm?.[1] ?? "";
    const before = state.out.length;
    const prevNeedNewline: boolean = needNewline;
    if (needNewline) state.out += "\n";
    const lineBodyStart = state.out.length;
    transformObsidianLine(line, state, quotePrefix, true);
    const produced = state.out.slice(lineBodyStart);
    if (line.trim() !== "" && produced.trim() === "") {
      state.out = state.out.slice(0, before);
      needNewline = prevNeedNewline;
    } else {
      needNewline = true;
    }
  }

  return { properties, aliases, body: state.out, spans: state.spans, callouts };
}

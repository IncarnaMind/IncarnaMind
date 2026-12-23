/**
 * Pure Obsidian vault syntax helpers (#576): front matter aliases (no YAML library),
 * wikilink/embed/highlight/comment inline scanning, and callout headers.
 */
import type { Inline } from "./markdownParse";
import { codeSpan, indexWithin } from "./markdownScanners";

export const MAX_ALIASES = 50;
export const MAX_ALIAS_LENGTH = 200;

export type VaultInline =
  | {
      kind: "vaultLink";
      target: string;
      subpath?: string;
      rawStart: number;
      rawEnd: number;
      labelStart: number;
      labelEnd: number;
      children: Inline[];
    }
  | {
      kind: "vaultEmbed";
      target: string;
      subpath?: string;
      rawStart: number;
      rawEnd: number;
      labelStart: number;
      labelEnd: number;
      width?: number;
      height?: number;
    }
  | { kind: "highlight"; rawStart: number; rawEnd: number; children: Inline[] }
  | { kind: "vaultComment"; start: number; end: number };

export interface VaultInlineState {
  noWikiClose: boolean;
  nextWikiClose: number;
  noHighlightClose: boolean;
  noCommentClose: boolean;
}

export const createVaultInlineState = (): VaultInlineState => ({
  noWikiClose: false,
  nextWikiClose: -1,
  noHighlightClose: false,
  noCommentClose: false,
});

const HEADING_LINE = /^ {0,3}#{1,6}(?:[ \t]+|$)/;
const ALIAS_KEY = /^alias(?:es)?[ \t]*:(?=[ \t]|$)(.*)$/i;
const BLOCK_TEXT = /^[>|][-+\d]*(?:[ \t]+#.*)?$/;
const SIZE_ALIAS = /^(\d+)(?:x(\d+))?$/;
const CALLOUT_LEAD = /^\[!([A-Za-z0-9_-]+)\][+-]?(?:[ \t]+(.*))?$/;

/** The YAML value at `from`, quoted or plain to a character of `stops`; null where a quote never closes. */
function readScalar(text: string, from: number, stops: string) {
  let at = from;
  while (text[at] === " " || text[at] === "\t") at++;
  const quote = text[at];
  if (quote !== '"' && quote !== "'") {
    let end = at;
    while (
      end < text.length &&
      !stops.includes(text[end] as string) &&
      !(text[end] === "#" && (end === at || /[ \t]/.test(text[end - 1] as string)))
    ) {
      end++;
    }
    const value = text.slice(at, end).trim();
    return { value, next: end, collection: /^[[{]/.test(value) };
  }
  let value = "";
  for (at++; at < text.length; at++) {
    if (text[at] === quote && !(quote === "'" && text[at + 1] === "'")) {
      return { value, next: at + 1, collection: false };
    }
    if (text[at] === quote || (text[at] === "\\" && quote === '"')) at++;
    value += text[at] ?? "";
  }
  return null;
}

function readFlowList(text: string): string[] {
  const items: string[] = [];
  let at = 0;
  do {
    const item = readScalar(text, at + 1, ",]");
    if (!item || item.collection) return [];
    items.push(item.value);
    at = item.next;
    while (text[at] === " " || text[at] === "\t") at++;
  } while (text[at] === ",");
  return text[at] === "]" ? items : [];
}

const isIndentedOrBlank = (line: string | undefined): line is string =>
  line !== undefined && (/^[ \t]/.test(line) || line === "");

/** Reads `alias` / `aliases` from front matter (`a`, `[a, b]`, `- a` lines or folded text). Broken YAML -> `[]`. */
export function readFrontMatterAliases(source: string): string[] {
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/, 205);
  if (lines[0] !== "---") return [];
  const close = lines.findIndex(
    (line, i) => i > 0 && i < 200 && (line === "---" || line === "..."),
  );
  if (close <= 1) return [];
  const body = lines.slice(1, close);
  if (body.some((line) => HEADING_LINE.test(line))) return [];
  const found = new Set<string>();
  const add = (value: string) => {
    const alias = value.trim().slice(0, MAX_ALIAS_LENGTH).trim();
    if (alias !== "" && found.size < MAX_ALIASES) found.add(alias);
  };
  const addScalar = (text: string) => {
    const scalar = readScalar(text, 0, "");
    if (scalar && !scalar.collection) add(scalar.value);
  };
  for (const [i, line] of body.entries()) {
    const written = ALIAS_KEY.exec(line)?.[1]?.trim();
    if (written === undefined) continue;
    let next = i + 1;
    if (written.startsWith("[")) readFlowList(written).forEach(add);
    else if (BLOCK_TEXT.test(written)) {
      while (isIndentedOrBlank(body[next])) next++;
      add(
        body
          .slice(i + 1, next)
          .map((each) => each.trim())
          .join(" "),
      );
    } else if (written !== "" && !written.startsWith("#")) addScalar(written);
    else {
      for (; next < body.length; next++) {
        const item = /^[ \t]*-[ \t]+(.+)$/.exec(body[next] as string);
        if (item) addScalar(item[1] as string);
        else if ((body[next] as string).trim() !== "") break;
      }
    }
  }
  return [...found];
}

/** Parses the inside of `[[...]]` or `![[...]]` (`start..end`), keeping exact raw label offsets. */
export function parseVaultTarget(source: string, start: number, end: number, embed: boolean) {
  const inside = source.slice(start, end);
  if (inside.includes("[") || inside.includes("\n") || inside.trim() === "") return null;
  const pipe = inside.indexOf("|");
  const rawDest = pipe >= 0 ? inside.slice(0, pipe).replace(/\\$/, "") : inside;
  const rawAlias = pipe >= 0 ? inside.slice(pipe + 1) : null;
  const hash = rawDest.indexOf("#");
  const target = (hash >= 0 ? rawDest.slice(0, hash) : rawDest).trim();
  const subpath = hash >= 0 ? rawDest.slice(hash + 1).trim() : "";
  if (target === "" && subpath === "") return null;
  let width: number | undefined;
  let height: number | undefined;
  let labelStart = start;
  let labelEnd = pipe >= 0 ? start + pipe : end;
  if (rawAlias !== null) {
    const trimmed = rawAlias.trim();
    const size = embed ? SIZE_ALIAS.exec(trimmed) : null;
    if (size) {
      width = Number(size[1]);
      if (size[2]) height = Number(size[2]);
    } else if (trimmed !== "") {
      labelStart = start + pipe + 1;
      labelEnd = end;
    }
  }
  return {
    target,
    ...(subpath !== "" && { subpath }),
    labelStart,
    labelEnd,
    ...(width !== undefined && { width }),
    ...(height !== undefined && { height }),
  };
}

/** The `==` closing a highlight whose text starts at `from`, outside code spans and escapes, or -1. */
function highlightClose(source: string, from: number, end: number): number {
  let at = from;
  while (at + 2 <= end) {
    const char = source[at];
    if (char === "\\") at += 2;
    else if (char === "`") {
      const { ticks, close } = codeSpan(source, at, end);
      at = (close < 0 ? at : close) + ticks;
    } else if (char === "=" && source[at + 1] === "=") return at;
    else at++;
  }
  return -1;
}

/** Matches `%%...%%`, `==...==`, `[[...]]`, or `![[...]]` at `at` in O(1) amortized time. */
export function matchVaultInline(
  source: string,
  at: number,
  end: number,
  state: VaultInlineState,
  parseChildren: (from: number, to: number) => Inline[],
): { inline: VaultInline; next: number } | null {
  const ch = source[at];
  if (ch === "%" && source[at + 1] === "%" && !state.noCommentClose) {
    const close = indexWithin(source, "%%", at + 2, end);
    if (close >= 0) {
      return { inline: { kind: "vaultComment", start: at, end: close + 2 }, next: close + 2 };
    }
    state.noCommentClose = true;
    return null;
  }
  if (ch === "=" && source[at + 1] === "=" && !state.noHighlightClose) {
    const close = highlightClose(source, at + 2, end);
    if (close > at + 2) {
      return {
        inline: {
          kind: "highlight",
          rawStart: at,
          rawEnd: close + 2,
          children: parseChildren(at + 2, close),
        },
        next: close + 2,
      };
    }
    if (close < 0) state.noHighlightClose = true;
    return null;
  }
  if (
    !state.noWikiClose &&
    ((ch === "[" && source[at + 1] === "[") ||
      (ch === "!" && source[at + 1] === "[" && source[at + 2] === "["))
  ) {
    const embed = ch === "!";
    const openEnd = embed ? at + 3 : at + 2;
    if (state.nextWikiClose < openEnd) {
      state.nextWikiClose = indexWithin(source, "]]", openEnd, end);
      if (state.nextWikiClose < 0) {
        state.noWikiClose = true;
        return null;
      }
    }
    const close = state.nextWikiClose;
    const parsed = parseVaultTarget(source, openEnd, close, embed);
    if (!parsed) return null;
    const inline: VaultInline = embed
      ? { kind: "vaultEmbed", rawStart: at, rawEnd: close + 2, ...parsed }
      : {
          kind: "vaultLink",
          target: parsed.target,
          ...(parsed.subpath && { subpath: parsed.subpath }),
          rawStart: at,
          rawEnd: close + 2,
          labelStart: parsed.labelStart,
          labelEnd: parsed.labelEnd,
          children: [{ kind: "text", start: parsed.labelStart, end: parsed.labelEnd }],
        };
    return { inline, next: close + 2 };
  }
  return null;
}

/** Parses a callout header (`[!note] Title`) on the first line of a quote block. */
export function parseCalloutLead(text: string, lineStart: number) {
  const match = CALLOUT_LEAD.exec(text);
  if (!match) return null;
  const type = (match[1] as string).toLowerCase();
  const title = match[2];
  if (!title || title.trim() === "") return { type, titleStart: lineStart, titleEnd: lineStart };
  return {
    type,
    titleStart: lineStart + text.length - title.length,
    titleEnd: lineStart + text.length,
  };
}

/** Whether a reference-definition line is a footnote or wikilink line that vaults keep verbatim. */
export const isVaultDefSkipped = (label: string, target: string): boolean =>
  label.startsWith("^") || target.startsWith("[[") || target.startsWith("![[");

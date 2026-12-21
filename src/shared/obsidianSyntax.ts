/**
 * Pure Obsidian vault syntax helpers (#576): front matter aliases (no YAML library),
 * wikilink/embed/highlight/comment inline scanning, and callout headers.
 */
import type { Inline } from "./markdownParse";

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
const ALIAS_KEY = /^(?:alias|aliases)[ \t]*:[ \t]*(.*)$/;
const SIZE_ALIAS = /^(\d+)(?:x(\d+))?$/;
const CALLOUT_LEAD = /^\[!([A-Za-z0-9_-]+)\][+-]?(?:[ \t]+(.*))?$/;

function cleanAlias(raw: string): string | null {
  let value = raw.trim();
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim();
  }
  if (value === "") return null;
  return value.length > MAX_ALIAS_LENGTH ? value.slice(0, MAX_ALIAS_LENGTH).trim() || null : value;
}

function splitFlowList(inside: string): string[] {
  const items: string[] = [];
  let start = 0;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inside.length; i++) {
    const ch = inside[i];
    if (quote) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ",") {
      items.push(inside.slice(start, i));
      start = i + 1;
    }
  }
  if (quote !== null) return [];
  items.push(inside.slice(start));
  return items;
}

/** Reads `alias` / `aliases` from front matter (`a`, `[a, b]`, or `- a` lines). Broken YAML -> `[]`. */
export function readFrontMatterAliases(source: string): string[] {
  const lines = source.split(/\r?\n/, 205);
  if (lines[0] !== "---") return [];
  const close = lines.findIndex(
    (line, i) => i > 0 && i < 200 && (line === "---" || line === "..."),
  );
  if (close <= 1) return [];
  const body = lines.slice(1, close);
  if (body.some((line) => HEADING_LINE.test(line))) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    if (found.length >= MAX_ALIASES) return;
    const cleaned = cleanAlias(raw);
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      found.push(cleaned);
    }
  };
  for (let i = 0; i < body.length; i++) {
    const match = ALIAS_KEY.exec(body[i] as string);
    if (!match) continue;
    const rest = (match[1] ?? "").trim();
    if (rest.startsWith("[")) {
      if (rest.endsWith("]")) for (const item of splitFlowList(rest.slice(1, -1))) add(item);
      continue;
    }
    if (rest !== "") {
      if (!rest.startsWith("{")) add(rest);
      continue;
    }
    for (let j = i + 1; j < body.length; j++) {
      const next = body[j] as string;
      if (next.trim() === "") continue;
      const item = /^[ \t]*-[ \t]+(.+)$/.exec(next);
      if (!item) break;
      add(item[1] as string);
      i = j;
    }
  }
  return found;
}

/** Parses the inside of `[[...]]` or `![[...]]` (`start..end`), keeping exact raw label offsets. */
export function parseVaultTarget(source: string, start: number, end: number, embed: boolean) {
  const inside = source.slice(start, end);
  if (inside.trim() === "" || inside.includes("\n") || inside.includes("[")) return null;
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
    const close = source.indexOf("%%", at + 2);
    if (close >= 0 && close + 2 <= end) {
      return { inline: { kind: "vaultComment", start: at, end: close + 2 }, next: close + 2 };
    }
    state.noCommentClose = true;
    return null;
  }
  if (ch === "=" && source[at + 1] === "=" && !state.noHighlightClose) {
    const close = source.indexOf("==", at + 2);
    if (close > at + 2 && close + 2 <= end) {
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
    if (close < 0 || close + 2 > end) state.noHighlightClose = true;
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
      state.nextWikiClose = source.indexOf("]]", openEnd);
      if (state.nextWikiClose < 0 || state.nextWikiClose + 2 > end) {
        state.noWikiClose = true;
        return null;
      }
    }
    const close = state.nextWikiClose;
    const badBracket = source.indexOf("[", openEnd);
    if (badBracket >= 0 && badBracket < close) return null;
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

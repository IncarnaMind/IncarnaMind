import type { Language } from "../core/language";
import type { MessageKey, MessageParams } from "./i18n";
import { unitsOf } from "./i18n/join";
import { CJK, isCjk, normaliseText } from "./text";

const QUOTE_TOKEN = new RegExp(`\\s+|[${CJK}]|[^\\s${CJK}]+`, "gu");

interface QuoteToken {
  readonly text: string;
  readonly key: string;
  readonly start: number;
  readonly end: number;
}

function tokenizeQuote(quote: string): QuoteToken[] {
  const tokens: QuoteToken[] = [];
  for (const match of quote.matchAll(QUOTE_TOKEN)) {
    const text = match[0];
    if (!text || /^\s+$/u.test(text)) continue;
    const start = match.index ?? 0;
    const key = normaliseText(text);
    if (!key) continue;
    tokens.push({ text, key, start, end: start + text.length });
  }
  return tokens;
}

function joinStretch(quote: string, slice: readonly QuoteToken[]): string {
  let out = slice[0]?.text ?? "";
  for (let i = 1; i < slice.length; i++) {
    const prev = slice[i - 1];
    const cur = slice[i];
    if (!prev || !cur) continue;
    const between = quote.slice(prev.end, cur.start);
    if (/[\r\n]/.test(between)) {
      const last = [...prev.text].at(-1) ?? "";
      const first = [...cur.text][0] ?? "";
      out += isCjk(last) && isCjk(first) ? cur.text : ` ${cur.text}`;
    } else {
      out += between + cur.text;
    }
  }
  return out;
}

function findRun(
  tokens: readonly QuoteToken[],
  from: number,
  keys: readonly string[],
  start: number,
  length: number,
): number {
  const limit = tokens.length - length;
  for (let i = from; i <= limit; i++) {
    let matches = true;
    for (let offset = 0; offset < length; offset++) {
      if (tokens[i + offset]?.key !== keys[start + offset]) {
        matches = false;
        break;
      }
    }
    if (matches) return i;
  }
  return -1;
}

/**
 * Merges unsure scan words that stand next to each other in `quote` into a single stretch as they
 * appear in the quote (e.g. `["八", "点", "六"]` -> `["八点六"]`, `["£2.4", "million"]` ->
 * `["£2.4 million"]`), keeping separate stretches distinct in order (#4346).
 */
export function unsureStretches(quote: string, unsure: readonly string[]): string[] {
  const words = unsure.map((word) => word.trim()).filter(Boolean);
  if (words.length === 0) return [];
  const keys = words.map((word) => normaliseText(word));
  const tokens = tokenizeQuote(quote);
  const stretches: string[] = [];
  const seen = new Set<string>();
  const add = (stretch: string) => {
    const clean = stretch.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    stretches.push(clean);
  };

  let pos = 0;
  let at = 0;
  while (at < words.length) {
    let matchedAt = -1;
    let matchedLen = 0;
    for (let len = words.length - at; len >= 1; len--) {
      const found = findRun(tokens, pos, keys, at, len);
      if (found >= 0) {
        matchedAt = found;
        matchedLen = len;
        break;
      }
    }
    if (matchedAt >= 0) {
      add(joinStretch(quote, tokens.slice(matchedAt, matchedAt + matchedLen)));
      pos = matchedAt + matchedLen;
      at += matchedLen;
    } else {
      add(words[at] ?? "");
      at += 1;
    }
  }
  return stretches;
}

/** Encodes unsure-word stretches into a language-neutral `ClaimCheck.detail` string (#4346). */
export function unsureWordsDetail(stretches: readonly string[]): string | null {
  const clean = stretches.map((word) => word.trim()).filter(Boolean);
  if (clean.length === 0) return null;
  if (clean.length === 1 && clean[0] && !clean[0].startsWith("[")) return clean[0];
  return JSON.stringify(clean);
}

/** Reads stored unsure-word stretches back from `ClaimCheck.detail` (#4346). */
export function unsureWordsOf(detail: string | null): string[] {
  const trimmed = detail?.trim() ?? "";
  if (trimmed === "") return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
        return parsed.map((item) => item.trim()).filter(Boolean);
      }
    } catch {
      // Plain text starting with "[" (e.g. "[30]") stays a single stretch.
    }
  }
  return [trimmed];
}

/** Formats stored unsure-word stretches in `language` (`、` in Chinese, `, ` in English). */
export function formatUnsureWords(detail: string | null, language: Language): string {
  const stretches = unsureWordsOf(detail);
  return stretches.length === 0 ? "" : unitsOf(stretches, language);
}

/** The plain-language `unsure-word` reason line for a Check card or exported record (#4346). */
export function unsureWordReason(
  t: (key: MessageKey, params?: MessageParams) => string,
  language: Language,
  detail: string | null,
  params: MessageParams = {},
): string {
  const shown = formatUnsureWords(detail, language);
  return shown === ""
    ? t("claim.reason.unsure-word.unnamed")
    : t("claim.reason.unsure-word", { detail: shown, ...params });
}

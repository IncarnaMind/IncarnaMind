/**
 * Actionable guidance for unknown Citations and paragraph mapping on Note writes (#4033).
 */
import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import { tableCellRanges } from "../../shared/markdownTables";

type Say = (key: MessageKey, params?: MessageParams) => string;

export interface NearCitationCandidate {
  cite: string;
  quote: string;
  document: string;
  location: string | null;
}

const NEAR_QUOTE_CHARS = 160;
const NEAR_MALFORMED_INNER =
  /^(?:[a-z0-9]{7}|[a-z0-9]{9}|[a-z0-9]{5,7}\.[1-9]\d{0,4}|[a-z2-9]{6}[-_,;:][1-9]\d{0,4})$/;
const NEAR_SHORT_MALFORMED_INNER =
  /^(?:[1-9]\d{0,6}[-_,;:.][1-9]\d{0,4}[a-z]{1,3}|[1-9]\d{0,6}\.[1-9]?\d{0,4}[a-z]\d[a-z]|[1-9]\d{0,6}[a-z]{2})$/;

const clipQuote = (quote: string): string => {
  const clean = quote.replace(/\s+/g, " ").trim();
  return clean.length <= NEAR_QUOTE_CHARS
    ? clean
    : `${clean.slice(0, NEAR_QUOTE_CHARS - 1).trimEnd()}…`;
};

/**
 * Extracts the inner identifier of a malformed `[cite:...]` or `[:...]` tag when it has the shape
 * of a single-character typo of an 8-character token, legacy `handle.sentence` ref, or short
 * `P.Sxx` ref (prefixed with `:` for short refs; excluding `.0`, bare handles without `.n`, and
 * unclosed/broken-quote tags so they keep malformed-tag wording).
 */
export function extractNearMalformedInner(raw: string): string | null {
  if (raw.startsWith("[cite:") && raw.endsWith("]")) {
    const inner = raw.slice("[cite:".length, -1);
    return NEAR_MALFORMED_INNER.test(inner) ? inner : null;
  }
  if (raw.startsWith("[:") && raw.endsWith("]")) {
    const inner = raw.slice("[:".length, -1);
    return NEAR_SHORT_MALFORMED_INNER.test(inner) ? `:${inner}` : null;
  }
  return null;
}

export function formatNearCitationAdvice(candidate: NearCitationCandidate, t: Say): string {
  const quote = clipQuote(candidate.quote);
  return candidate.location
    ? t("agents.propose.citationNearLocated", {
        near: candidate.cite,
        quote,
        document: candidate.document,
        location: candidate.location,
      })
    : t("agents.propose.citationNear", {
        near: candidate.cite,
        quote,
        document: candidate.document,
      });
}

/** A given handle as an answer names it: its first words and its Document. */
export interface GivenSaid {
  cite: string;
  quote: string;
  document: string;
}

const FIRST_WORDS = 60;
const firstWords = (quote: string) => {
  const clean = quote.replace(/\s+/g, " ").trim();
  return clean.length <= FIRST_WORDS ? clean : `${clean.slice(0, FIRST_WORDS - 1).trimEnd()}…`;
};

/** What a slipped handle was read as (#4131). */
export function formatReadAs(typed: string, given: GivenSaid, t: Say): string {
  return t("agents.propose.citationReadAs", {
    typed,
    given: given.cite,
    quote: firstWords(given.quote),
    document: given.document,
  });
}

/** An unknown handle with the closest handles given, or null when none given is close (#4131). */
export function formatClosestAdvice(typed: string, closest: readonly GivenSaid[], t: Say) {
  if (closest.length === 0) return null;
  const items = closest.map((each) =>
    t("agents.propose.citationClosestItem", {
      cite: each.cite,
      quote: firstWords(each.quote),
      document: each.document,
    }),
  );
  return t("agents.propose.citationClosest", { typed, closest: items.join(t("list.separator")) });
}

export function formatOutOfRangeSentenceAdvice(
  index: number,
  sentenceCount: number,
  document: string,
  location: string | null,
  t: Say,
): string {
  if (sentenceCount === 1) {
    return location
      ? t("agents.propose.citationSentenceOutOfRangeOneLocated", {
          index,
          document,
          location,
        })
      : t("agents.propose.citationSentenceOutOfRangeOne", { index, document });
  }
  return location
    ? t("agents.propose.citationSentenceOutOfRangeLocated", {
        index,
        document,
        location,
        count: sentenceCount,
      })
    : t("agents.propose.citationSentenceOutOfRange", {
        index,
        document,
        count: sentenceCount,
      });
}

const INLINE_CITE_TAG = /\[(?:cite:[^\]]*|:[1-9]\d*[^\]]*)(?:\]|$)/g;
const MISSING_QUOTE_MARK = /\[(?:quote not found|未找到引文)\]/g;
const MARKDOWN_LINK = /\[([^\]]+)\]\([^)]*\)/g;
const LEADING_BLOCK_MARK = /^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm;
const INLINE_STYLE_MARK = /[*_`~$\\]/g;
const SPACE_BEFORE_PUNCT = /\s+([.,;:!?。，；：！？、）)])/g;

function plainWords(source: string): string {
  return source
    .replace(INLINE_CITE_TAG, " ")
    .replace(MISSING_QUOTE_MARK, " ")
    .replace(MARKDOWN_LINK, "$1")
    .replace(LEADING_BLOCK_MARK, "")
    .replace(INLINE_STYLE_MARK, "")
    .replace(/\s+/g, " ")
    .replace(SPACE_BEFORE_PUNCT, "$1")
    .trim();
}

function findTagOccurrences(rawText: string, cite: string): { start: number; end: number }[] {
  const hits: { start: number; end: number }[] = [];
  const needle = cite.endsWith("…") ? cite.slice(0, -1) : cite;
  if (needle !== "") {
    let at = 0;
    while (at < rawText.length) {
      const idx = rawText.indexOf(needle, at);
      if (idx === -1) break;
      hits.push({ start: idx, end: idx + needle.length });
      at = idx + needle.length;
    }
  }
  const prefix = cite.startsWith("[cite:") ? "[cite:" : cite.startsWith("[:") ? "[:" : null;
  if (!prefix || !cite.endsWith("]")) return hits;
  // A ref inside a `[cite:h1.1, h2.2]` or `[:1.1aa, 2.2bb]` list does not appear standalone.
  const inner = cite.slice(prefix.length, -1);
  if (inner === "") return hits;
  const tagPattern = prefix === "[cite:" ? /\[cite:[^\]]+\]/g : /\[:[^\]]+\]/g;
  for (const match of rawText.matchAll(tagPattern)) {
    const tagText = match[0];
    const offset = match.index ?? 0;
    const end = offset + tagText.length;
    if (hits.some((each) => each.start === offset && each.end === end)) continue;
    const atInner = tagText.indexOf(inner, prefix.length);
    if (atInner === -1) continue;
    const before = tagText[atInner - 1] ?? "";
    const after = tagText[atInner + inner.length] ?? "";
    if (!/[a-z0-9.]/i.test(before) && !/[a-z0-9.]/i.test(after)) {
      hits.push({ start: offset, end });
    }
  }
  return hits;
}

/**
 * Maps a failed Citation tag from `propose_changes` back to the `¶N` paragraph name(s) touched by
 * the same call so the agent can fix just that paragraph without re-reading the whole Note (#4033).
 */
export function matchCitationParagraphs(
  cite: string,
  rawTexts: readonly string[],
  touched: readonly { name: string; text: string }[],
): string[] {
  if (touched.length === 0) return [];
  if (touched.length === 1) return [touched[0]?.name ?? ""].filter((n) => n !== "");

  const candidates = touched.map((p) => ({ name: p.name, plain: plainWords(p.text) }));
  const matched = new Set<string>();

  for (const rawText of rawTexts) {
    const hits = findTagOccurrences(rawText, cite);
    for (const hit of hits) {
      const prevNl = rawText.lastIndexOf("\n", hit.start - 1);
      const lineStart = prevNl === -1 ? 0 : prevNl + 1;
      const nextNl = rawText.indexOf("\n", hit.end);
      const lineEnd = nextNl === -1 ? rawText.length : nextNl;
      const line = rawText.slice(lineStart, lineEnd);

      let segStart = lineStart;
      let segEnd = lineEnd;
      const cells = tableCellRanges(line);
      if (cells.length >= 2 || (cells.length === 1 && /^\s*[|｜]/.test(line))) {
        const rel = hit.start - lineStart;
        const cell = cells.find((c) => rel >= c.start && rel <= c.end);
        if (cell) {
          segStart = lineStart + cell.start;
          segEnd = lineStart + cell.end;
        }
      }

      const linePlain = plainWords(rawText.slice(segStart, segEnd));
      const beforePlain = plainWords(rawText.slice(segStart, hit.start)).slice(-40).trim();
      const afterPlain = plainWords(rawText.slice(hit.end, segEnd)).slice(0, 40).trim();

      let hitAny = false;
      if (linePlain.length >= 1) {
        for (const item of candidates) {
          if (item.plain === linePlain) {
            matched.add(item.name);
            hitAny = true;
          }
        }
      }
      if (!hitAny && linePlain.length >= 2) {
        for (const item of candidates) {
          if (
            item.plain.includes(linePlain) ||
            (item.plain.length >= 4 && linePlain.includes(item.plain))
          ) {
            matched.add(item.name);
            hitAny = true;
          }
        }
      }
      if (!hitAny && beforePlain.length >= 4 && afterPlain.length >= 4) {
        for (const item of candidates) {
          if (item.plain.includes(beforePlain) && item.plain.includes(afterPlain)) {
            matched.add(item.name);
            hitAny = true;
          }
        }
      }
      if (!hitAny) {
        for (const item of candidates) {
          if (
            (beforePlain.length >= 6 && item.plain.includes(beforePlain)) ||
            (afterPlain.length >= 6 && item.plain.includes(afterPlain))
          ) {
            matched.add(item.name);
          }
        }
      }
    }
  }

  return touched.filter((p) => matched.has(p.name)).map((p) => p.name);
}

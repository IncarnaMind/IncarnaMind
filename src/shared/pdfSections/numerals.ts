/**
 * Numerals, title heuristics, truncation and tabular-line guards for PDF clause detection (#1381).
 */

const MAX_TITLE_CHARS = 60;

const KANGXI_RADICAL = /[\u2f00-\u2fdf]/g;

/** Folds Kangxi radical codepoints (U+2F00–U+2FDF) into standard CJK ideographs while keeping full-width punctuation intact. */
export function foldKangxiRadicals(text: string): string {
  return KANGXI_RADICAL.test(text)
    ? text.replace(KANGXI_RADICAL, (ch) => ch.normalize("NFKC"))
    : text;
}

/**
 * Truncates a heading title over 60 characters at a word boundary with "…" (#1381).
 * For CJK text without spaces, cuts cleanly at the 60-character mark.
 */
export function truncateHeadingTitle(title: string, max = MAX_TITLE_CHARS): string {
  const clean = title.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const slice = clean.slice(0, max);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= Math.floor(max * 0.5)) {
    return `${slice
      .slice(0, lastSpace)
      .replace(/[,;:–—-]+$/u, "")
      .trimEnd()}…`;
  }
  return `${slice.replace(/[,;:，；：、–—-]+$/u, "").trimEnd()}…`;
}

/** Formats a parsed candidate's number and optional title (with 60-char title truncation). */
export function formatCandidateLabel(
  numberText: string,
  title: string,
  separator: " " | ": " | "" = " ",
): string {
  const cleanTitle = truncateHeadingTitle(title);
  return cleanTitle ? `${numberText}${separator}${cleanTitle}` : numberText;
}

const ROMAN_VALUES: Readonly<Record<string, number>> = { I: 1, V: 5, X: 10, L: 50, C: 100 };

export function parseRoman(raw: string): number | null {
  const s = raw.toUpperCase();
  if (!/^(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/.test(s) || s === "") return null;
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const cur = ROMAN_VALUES[s[i] as string] ?? 0;
    const next = ROMAN_VALUES[s[i + 1] as string] ?? 0;
    total += cur < next ? -cur : cur;
  }
  return total >= 1 && total <= 100 ? total : null;
}

const CJK_DIGITS: Readonly<Record<string, number>> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

export function parseCjkNumber(raw: string): number | null {
  if (/^\d{1,5}$/.test(raw)) {
    const n = Number(raw);
    return n >= 1 ? n : null;
  }
  if (!/^[零〇一二两三四五六七八九十百千]+$/.test(raw)) return null;
  let total = 0;
  let current = 0;
  for (const ch of raw) {
    if (ch === "十") {
      total += (current || 1) * 10;
      current = 0;
    } else if (ch === "百") {
      total += (current || 1) * 100;
      current = 0;
    } else if (ch === "千") {
      total += (current || 1) * 1000;
      current = 0;
    } else {
      current = CJK_DIGITS[ch] ?? 0;
    }
  }
  total += current;
  return total >= 1 ? total : null;
}

/** Lowercase finite verbs that mark prose rather than a heading title. */
const PROSE_VERBS = new Set([
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "has",
  "have",
  "had",
  "does",
  "do",
  "did",
  "shall",
  "will",
  "may",
  "must",
  "can",
  "could",
  "should",
  "would",
  "agrees",
  "agree",
  "warrants",
  "hereby",
  "provides",
  "requires",
  "applies",
  "apply",
  "sets",
  "set",
  "covers",
  "cover",
  "contains",
  "includes",
  "include",
  "excludes",
  "exclude",
  "refers",
  "shows",
  "describes",
  "explains",
  "states",
  "defines",
  "specifies",
  "governs",
  "establishes",
  "means",
  "represents",
  "denotes",
  "indicates",
  "amounts",
  "equals",
  "exceeds",
]);

const MINOR_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "nor",
  "of",
  "on",
  "or",
  "per",
  "the",
  "to",
  "vs",
  "with",
]);

/** Whether a short English or Chinese phrase reads as a heading title rather than prose. */
export function looksLikeHeadingTitle(phrase: string): boolean {
  if (/[,;，；]\s*$/u.test(phrase)) return false;
  const clean = phrase.replace(/[.:：]+$/u, "").trim();
  if (!clean || clean.length > 90 || /[?!]/.test(clean)) return false;
  if (/[\u4e00-\u9fff]/u.test(clean)) {
    return (
      clean.length <= 40 &&
      !/[。！？]/.test(clean) &&
      /^(?:[\u4e00-\u9fff("“]|[12]\d{3}年)/u.test(clean)
    );
  }
  if (/^\d/.test(clean)) return false;
  const words = clean.split(/\s+/);
  if (words.length > 12) return false;
  const first = words[0] ?? "";
  if (!/^[A-Z("“]/u.test(first)) return false;
  const lowerWords = words.map((w) => w.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "").toLowerCase());
  // Only reject lowercase prose verbs so Title Case nouns like "Means" stay valid.
  if (
    words.some((raw, idx) => {
      const stripped = raw.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "");
      const lower = lowerWords[idx] ?? "";
      return stripped !== "" && stripped === lower && PROSE_VERBS.has(lower);
    })
  ) {
    return false;
  }
  if (words.length === 1) return /^[A-Z]/.test(first);
  let majorCount = 0;
  let capitalizedMajor = 0;
  for (let i = 0; i < words.length; i++) {
    const raw = words[i] ?? "";
    const lower = lowerWords[i] ?? "";
    if (!lower || (i > 0 && MINOR_WORDS.has(lower))) continue;
    majorCount++;
    if (/^[("“]?[A-Z]/.test(raw)) capitalizedMajor++;
  }
  if (majorCount > 0 && capitalizedMajor / majorCount >= 0.6) return true;
  return words.length <= 7 && /^[A-Z]/.test(first) && !clean.includes(",");
}

/** Reject lines that look like table rows (trailing numeric columns) or TOC entries. */
export function isTabularOrTocLine(line: string): boolean {
  if (line.includes("\t\t")) return true;
  if (/\.{3,}\s*\d{1,4}\s*$/.test(line)) return true;
  if (/\s+\d{1,4}\s+to\s+\d{1,4}\s*$/i.test(line)) return true;
  if (/\s+(?:[$£€¥]?\d[\d,.]*%?)(?:\s+[$£€¥]?\d[\d,.]*%?)+$/u.test(line)) return true;
  if (/\s+\d+(?:\.\d+)?%\s*$/.test(line)) return true;
  return false;
}

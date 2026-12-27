/**
 * Decides whether a Word file's unread headers hold words worth telling the User about:
 * headers that are only a page number, a date, or the document's title repeated stay silent
 * (ADR-0011). Pure.
 */
import { SAYS } from "../../../shared/inlineText";
import { normaliseText } from "../../../shared/text";

const ROMAN = /^(?=[ivxlcdm])m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})\.?$/i;

const PAGE_NUMBER =
  /^(?:[-–—·•|/\s]*)(?:(?:pp?\.?|pages?)\s*)?\d+(?:\s*(?:of|\/|-|–|—)\s*\d+)?(?:[-–—·•|/\s]*)$|^(?:第\s*\d+\s*[页頁](?:\s*[/／]?\s*共\s*\d+\s*[页頁])?|\d+\s*[页頁]|共\s*\d+\s*[页頁])$/iu;

const MONTHS =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

const DATE_TEXT = new RegExp(
  [
    // ISO / numeric dates: 2026-01-15, 15/01/2026, 2026.01, 2026
    String.raw`^(?:\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}[-/.]\d{4}|(?:19|20)\d{2})$`,
    // English dates: January 15, 2026 / 15 Jan 2026 / Jan 2026
    String.raw`^(?:${MONTHS}\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?|\d{1,2}(?:st|nd|rd|th)?\s+${MONTHS}\.?(?:,?\s+\d{4})?|${MONTHS}\.?(?:,?\s+\d{4}))$`,
    // Chinese dates: 2026年1月15日, 二〇二六年一月十五日
    String.raw`^[0-9〇零一二三四五六七八九十百千]{2,4}\s*年(?:\s*[0-9一二三四五六七八九十]{1,3}\s*月(?:\s*[0-9一二三四五六七八九十]{1,3}\s*[日号])?)?$`,
    String.raw`^[0-9一二三四五六七八九十]{1,3}\s*月\s*[0-9一二三四五六七八九十]{1,3}\s*[日号]$`,
  ].join("|"),
  "iu",
);

const wordsKey = (text: string): string =>
  (
    normaliseText(text)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(" ");

const matchesTitle = (title: string, key: string): boolean => {
  if (title === key) return true;
  if (key.length < 3) return false;
  if (/\p{Script=Han}/u.test(key)) return key.length >= 4 && title.startsWith(key);
  return title.startsWith(`${key} `) || title.endsWith(` ${key}`) || title.includes(` ${key} `);
};

const SEPARATORS = /\s*(?:\||[–—·•]|\s-\s)\s*/u;

function isTrivialPart(part: string, titleKeys: readonly string[], exactTitle: boolean): boolean {
  const trimmed = part.trim();
  if (!trimmed || !SAYS.test(trimmed)) return true;
  if (PAGE_NUMBER.test(trimmed) || ROMAN.test(trimmed) || DATE_TEXT.test(trimmed)) return true;
  const key = wordsKey(trimmed);
  if (!key) return true;
  return titleKeys.some((title) => (exactTitle ? title === key : matchesTitle(title, key)));
}

/**
 * Whether any header text in `headers` holds words beyond page numbers, dates, and the document's
 * title repeated.
 */
export function hasSubstantiveHeaders(
  headers: readonly string[],
  titles: readonly string[],
  exactTitle = false,
): boolean {
  const titleKeys = [...new Set(titles.map(wordsKey).filter(Boolean))];
  for (const header of headers) {
    for (const line of header.split(/[\r\n\t]+/)) {
      const trimmed = line.trim();
      if (!trimmed || isTrivialPart(trimmed, titleKeys, exactTitle)) continue;
      const normalized = normaliseText(trimmed).trim().toLowerCase();
      const titleWithTrivialSuffix = titles.some((title) => {
        const prefix = normaliseText(title).trim().toLowerCase();
        if (!prefix || !normalized.startsWith(prefix)) return false;
        const rest = normalized.slice(prefix.length);
        if (!/^\s*(?:\||[–—·•]|\s-\s)/u.test(rest)) return false;
        return rest.split(SEPARATORS).every((piece) => isTrivialPart(piece, [], exactTitle));
      });
      if (titleWithTrivialSuffix) continue;
      // Split composite running headers such as "Annual Report | Page 3" or "Title — 2026-01-15".
      const pieces = trimmed.split(SEPARATORS);
      if (pieces.some((piece) => !isTrivialPart(piece, titleKeys, exactTitle))) return true;
    }
  }
  return false;
}

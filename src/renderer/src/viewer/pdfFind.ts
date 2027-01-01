import { foldSegment, foldString } from "../../../shared/findFold";
import { type MatchUnit, matchAt } from "../../../shared/quoteMatchAt";
import { normaliseText, normaliseWithOffsets, withoutLineSoftHyphen } from "../../../shared/text";

export interface PageTextItem {
  str: string;
  hasEOL?: boolean;
}

export interface PageTextSource {
  items: readonly PageTextItem[];
}

export interface PdfFindSpan {
  item: number;
  start: number;
  end: number;
}

export interface PdfFindMatch {
  page: number;
  index: number;
  runs: readonly PdfFindSpan[];
}

export interface PdfFindRun extends PdfFindSpan {
  matchIndex: number;
}

interface PreparedPage {
  itemStarts: Int32Array;
  itemEnds: Int32Array;
  units: readonly MatchUnit[];
  unitChars: string;
}

const pageCache = new WeakMap<readonly PageTextItem[], PreparedPage>();

function preparePage(items: readonly PageTextItem[]): PreparedPage {
  const cached = pageCache.get(items);
  if (cached) return cached;
  const count = items.length;
  const itemStarts = new Int32Array(count);
  const itemEnds = new Int32Array(count);
  const rawParts: string[] = [];
  let rawPos = 0;
  for (let i = 0; i < count; i++) {
    const entry = items[i];
    const text = entry?.str ?? "";
    itemStarts[i] = rawPos;
    rawPos += text.length;
    itemEnds[i] = rawPos;
    if (text !== "") rawParts.push(text);
    if (entry?.hasEOL && !text.endsWith("\n")) {
      rawParts.push("\n");
      rawPos += 1;
    }
  }
  const raw = rawParts.length === 1 ? (rawParts[0] as string) : rawParts.join("");
  if (raw === "") {
    const empty: PreparedPage = { itemStarts, itemEnds, units: [], unitChars: "" };
    pageCache.set(items, empty);
    return empty;
  }
  const { units: rawUnits } = normaliseWithOffsets(withoutLineSoftHyphen(raw));
  const units: MatchUnit[] = [];
  const chars: string[] = [];
  for (let idx = 0; idx < rawUnits.length; idx++) {
    const unit = rawUnits[idx];
    if (!unit) continue;
    let piece = unit.char;
    let end = unit.end;
    const code = piece.charCodeAt(0);
    const next = rawUnits[idx + 1];
    if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      next &&
      next.char.charCodeAt(0) >= 0xdc00 &&
      next.char.charCodeAt(0) <= 0xdfff
    ) {
      piece += next.char;
      end = next.end;
      idx++;
    }
    const folded = foldSegment(piece);
    if (folded === "") continue;
    for (let i = 0; i < folded.length; i++) {
      const ch = folded[i] as string;
      chars.push(ch);
      units.push({
        char: ch,
        start: unit.start,
        end,
        ...(unit.optional && { optional: true }),
        ...(unit.removed && { removed: true }),
      });
    }
  }
  const prepared: PreparedPage = { itemStarts, itemEnds, units, unitChars: chars.join("") };
  pageCache.set(items, prepared);
  return prepared;
}

function runsForSpan(
  startRaw: number,
  endRaw: number,
  itemStarts: Int32Array,
  itemEnds: Int32Array,
): PdfFindSpan[] {
  let lo = 0;
  let hi = itemEnds.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((itemEnds[mid] ?? 0) <= startRaw) lo = mid + 1;
    else hi = mid;
  }
  const runs: PdfFindSpan[] = [];
  for (let k = lo; k < itemStarts.length; k++) {
    const iStart = itemStarts[k] ?? 0;
    if (iStart >= endRaw) break;
    const iEnd = itemEnds[k] ?? iStart;
    const s = Math.max(startRaw, iStart) - iStart;
    const e = Math.min(endRaw, iEnd) - iStart;
    if (e > s) runs.push({ item: k, start: s, end: e });
  }
  return runs;
}

/**
 * Finds every occurrence of `query` on a PDF page's text runs, ignoring case, width, accents,
 * traditional/simplified variants, spaces inserted around CJK glyphs, and line-end hyphenation
 * (matching "self-\nreported" as both "selfreported" and "self-reported"), through the shared
 * normalised-to-raw offset map (`normaliseWithOffsets` + `matchAt`).
 */
export function findInPageText(
  page: number,
  source: PageTextSource,
  query: string,
  startIndex: number,
): PdfFindMatch[] {
  const needle = foldString(normaliseText(query));
  if (needle === "") return [];

  const { units, unitChars, itemStarts, itemEnds } = preparePage(source.items);
  if (units.length === 0) return [];
  const matches: PdfFindMatch[] = [];
  const firstChar = needle[0] as string;
  let lastEndRaw = -1;
  for (
    let first = unitChars.indexOf(firstChar);
    first !== -1;
    first = unitChars.indexOf(firstChar, first + 1)
  ) {
    const unit = units[first];
    if (!unit || (unit.removed && !unit.optional)) continue;
    const last = matchAt(units, needle, first);
    if (last < 0) continue;
    const startRaw = unit.start;
    const endRaw = (units[last] as MatchUnit).end;
    if (startRaw < lastEndRaw) continue;
    const runs = runsForSpan(startRaw, endRaw, itemStarts, itemEnds);
    if (runs.length > 0) {
      matches.push({ page, index: startIndex + matches.length, runs });
      lastEndRaw = endRaw;
      first = last;
    }
  }
  return matches;
}

/** Picks the first match at or after `currentPage`, wrapping to 0 if all matches precede it. */
export function firstMatchFromPage(matches: readonly PdfFindMatch[], currentPage: number): number {
  if (matches.length === 0) return -1;
  const ahead = matches.findIndex((match) => match.page >= currentPage);
  return ahead === -1 ? 0 : ahead;
}

/** Groups match spans by 1-based page number for rendering inside each PDF page's text layer. */
export function findRunsByPage(matches: readonly PdfFindMatch[]): Map<number, PdfFindRun[]> {
  const byPage = new Map<number, PdfFindRun[]>();
  for (const match of matches) {
    const list = byPage.get(match.page) ?? [];
    for (const run of match.runs) {
      list.push({ ...run, matchIndex: match.index });
    }
    byPage.set(match.page, list);
  }
  return byPage;
}

import { foldSegment, foldString } from "../../../shared/findFold";
import { type MatchUnit, matchAt } from "../../../shared/quoteMatchAt";
import { normaliseText, normaliseWithOffsets, withoutLineSoftHyphen } from "../../../shared/text";
import {
  type PageTextItem,
  type PdfFindSpan,
  type PreparedPage,
  prepareSimplePage,
} from "./pdfFindPage";

export type { PageTextItem, PdfFindSpan };

/** A hyphen or dash before a line break: the only pattern where normaliseText rule 5 can fire. */
const LINE_END_DASH =
  /[-\u00ad\u2010-\u2015\u2212\ufe63\uff0d][^\S\n\r\v\f\u0085\u2028\u2029]*[\n\r\v\f\u0085\u2028\u2029]/;

const pageCache = new WeakMap<readonly PageTextItem[], PreparedPage>();

function prepareHyphenPage(
  raw: string,
  itemStarts: Int32Array,
  itemEnds: Int32Array,
): PreparedPage {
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
  return {
    itemStarts,
    itemEnds,
    folded: null,
    starts: null,
    ends: null,
    units,
    unitChars: chars.join(""),
  };
}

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
  const prepared =
    raw === ""
      ? {
          itemStarts,
          itemEnds,
          folded: "",
          starts: new Int32Array(0),
          ends: new Int32Array(0),
          units: null,
          unitChars: "",
        }
      : LINE_END_DASH.test(raw)
        ? prepareHyphenPage(raw, itemStarts, itemEnds)
        : (prepareSimplePage(raw, itemStarts, itemEnds) ??
          prepareHyphenPage(raw, itemStarts, itemEnds));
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

export interface PageTextSource {
  items: readonly PageTextItem[];
}

export interface PdfFindMatch {
  page: number;
  index: number;
  runs: readonly PdfFindSpan[];
}

export interface PdfFindRun extends PdfFindSpan {
  matchIndex: number;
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

  const prepared = preparePage(source.items);
  const matches: PdfFindMatch[] = [];

  if (prepared.folded !== null && prepared.starts !== null && prepared.ends !== null) {
    const { folded, starts, ends, itemStarts, itemEnds } = prepared;
    if (folded.length < needle.length) return [];
    let lastEndRaw = -1;
    let pos = 0;
    for (;;) {
      const at = folded.indexOf(needle, pos);
      if (at === -1) break;
      const startRaw = starts[at] ?? 0;
      const endRaw = ends[at + needle.length - 1] ?? startRaw;
      if (startRaw < lastEndRaw) {
        pos = at + 1;
        continue;
      }
      const runs = runsForSpan(startRaw, endRaw, itemStarts, itemEnds);
      if (runs.length > 0) {
        matches.push({ page, index: startIndex + matches.length, runs });
        lastEndRaw = endRaw;
      }
      pos = at + needle.length;
    }
    return matches;
  }

  const units = prepared.units;
  if (!units || units.length === 0) return [];
  const { unitChars, itemStarts, itemEnds } = prepared;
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

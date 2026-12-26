import { foldSegment, foldWithPositions } from "../../../shared/findFold";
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
  const needle = foldWithPositions(normaliseText(query)).text;
  if (needle === "") return [];

  let raw = "";
  const origins: ({ item: number; offset: number } | null)[] = [];
  for (let item = 0; item < source.items.length; item++) {
    const entry = source.items[item];
    if (!entry) continue;
    const text = entry.str;
    for (let offset = 0; offset < text.length; offset++) {
      raw += text[offset] ?? "";
      origins.push({ item, offset });
    }
    if (entry.hasEOL && !text.endsWith("\n")) {
      raw += "\n";
      origins.push(null);
    }
  }
  if (raw === "") return [];

  const { units: rawUnits } = normaliseWithOffsets(withoutLineSoftHyphen(raw));
  const units: MatchUnit[] = [];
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
      units.push({
        char: folded[i] as string,
        start: unit.start,
        end,
        ...(unit.optional && { optional: true }),
        ...(unit.removed && { removed: true }),
      });
    }
  }

  const matches: PdfFindMatch[] = [];
  let lastEndRaw = -1;
  for (let first = 0; first < units.length; first++) {
    const unit = units[first];
    if (!unit || (unit.removed && !unit.optional) || unit.char !== needle[0]) continue;
    const last = matchAt(units, needle, first);
    if (last < 0) continue;
    const startRaw = unit.start;
    const endRaw = (units[last] as MatchUnit).end;
    if (startRaw < lastEndRaw) continue;
    const runs: PdfFindSpan[] = [];
    for (let pos = startRaw; pos < endRaw; pos++) {
      const origin = origins[pos];
      if (!origin) continue;
      const prev = runs.at(-1);
      if (prev && prev.item === origin.item && prev.end === origin.offset) {
        prev.end = origin.offset + 1;
      } else {
        runs.push({ item: origin.item, start: origin.offset, end: origin.offset + 1 });
      }
    }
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

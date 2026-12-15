import { joinUnits, numbersIn } from "../../shared/locations";
import { cleanQuote } from "../../shared/quotedSpans";
import {
  findQuote,
  lostLigatures,
  type MatchOptions,
  type TextRange,
} from "../../shared/quoteMatch";
import type { PageText } from "../documents/passages";
import { fromData } from "../promptData";

export interface ReportFilePassage {
  readonly passageId: string;
  readonly pageFrom: number | null;
  readonly pageTo: number | null;
  readonly text: string;
}

export interface CachedDocumentText {
  readonly units: readonly PageText[];
  readonly joinedText: string;
  readonly starts: readonly number[];
  readonly matchOptions: Pick<MatchOptions, "lostLigatures" | "numbers">;
  readonly passages?: readonly ReportFilePassage[];
  readonly passageStarts?: readonly number[];
}

export interface SegmentOverlap {
  readonly index: number;
  readonly page: number | null;
  readonly chars: number;
  readonly parts: readonly string[];
}

export function loadDocumentText(
  documentId: string,
  contentHash: string,
  deps: {
    pageTexts(
      documentId: string,
      contentHash: string,
      from: number | null,
      to: number | null,
    ): readonly PageText[];
    passagesOf(documentId: string): readonly ReportFilePassage[];
    docCache?: Map<string, CachedDocumentText>;
  },
): CachedDocumentText {
  const cacheKey = `${documentId}\n${contentHash}`;
  const cached = deps.docCache?.get(cacheKey);
  if (cached) return cached;
  const units = deps.pageTexts(documentId, contentHash, null, null);
  let entry: CachedDocumentText;
  if (units.length > 0) {
    const joined = joinUnits(units);
    entry = {
      units,
      joinedText: joined.text,
      starts: joined.starts,
      matchOptions: {
        lostLigatures: lostLigatures(joined.text),
        numbers: numbersIn(units),
      },
    };
  } else {
    const passages = deps.passagesOf(documentId);
    let joinedText = "";
    const passageStarts: number[] = [];
    for (const passage of passages) {
      if (joinedText.length > 0) joinedText += "\n\n";
      passageStarts.push(joinedText.length);
      joinedText += passage.text;
    }
    entry = {
      units: [],
      joinedText,
      starts: passageStarts,
      matchOptions: { lostLigatures: lostLigatures(joinedText), numbers: false },
      passages,
      passageStarts,
    };
  }
  deps.docCache?.set(cacheKey, entry);
  return entry;
}

export function findQuoteOnce(
  text: string,
  rawQuote: string,
  options: Pick<MatchOptions, "lostLigatures" | "numbers">,
  rejectedStarts: readonly number[],
): { quote: string; ranges: TextRange[] } | null {
  const cleaned = cleanQuote(rawQuote);
  if (!cleaned) return null;
  const acceptMatch =
    rejectedStarts.length > 0
      ? (ranges: readonly TextRange[]) => !rejectedStarts.includes(ranges[0]?.start ?? -1)
      : undefined;
  const matchOpts: MatchOptions = { ...options, ...(acceptMatch && { acceptMatch }) };
  const direct = findQuote(text, cleaned, matchOpts);
  if (direct) return { quote: cleaned, ranges: direct };
  const unescaped = fromData(cleaned);
  if (unescaped !== cleaned) {
    const fallback = findQuote(text, unescaped, matchOpts);
    if (fallback) return { quote: unescaped, ranges: fallback };
  }
  return null;
}

export function collectOverlaps(
  text: string,
  segments: readonly {
    readonly start: number;
    readonly length: number;
    readonly page: number | null;
  }[],
  ranges: readonly TextRange[],
): SegmentOverlap[] {
  const out: SegmentOverlap[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg) continue;
    const segEnd = seg.start + seg.length;
    let chars = 0;
    const parts: string[] = [];
    for (const range of ranges) {
      const s = Math.max(range.start, seg.start);
      const e = Math.min(range.end, segEnd);
      if (e > s) {
        const piece = text.slice(s, e).trim();
        if (piece !== "") {
          chars += piece.length;
          parts.push(piece);
        }
      }
    }
    if (chars > 0) out.push({ index: i, page: seg.page, chars, parts });
  }
  return out;
}

const coversPage = (passage: ReportFilePassage, page: number | null): boolean =>
  page === null ||
  passage.pageFrom === null ||
  passage.pageTo === null ||
  (passage.pageFrom <= page && passage.pageTo >= page);

/** Partitions overlapped Units across minimal covering citable Passages in document order (#4392). */
export function partitionCoveredPassages(
  covered: readonly SegmentOverlap[],
  citable: readonly ReportFilePassage[],
  covering: readonly ReportFilePassage[],
): { parts: { passageId: string; quote: string }[] | null; allNotCited: boolean } {
  const parts: { passageId: string; quote: string }[] = [];
  let i = 0;
  while (i < covered.length) {
    const seg = covered[i];
    if (!seg) break;
    const matching = citable.filter((p) => coversPage(p, seg.page));
    if (matching.length === 0) {
      const blockedByNotCited = covering.some((p) => coversPage(p, seg.page));
      return { parts: null, allNotCited: blockedByNotCited };
    }
    let best = matching[0];
    let bestEnd = i + 1;
    for (const candidate of matching) {
      let end = i + 1;
      while (end < covered.length && coversPage(candidate, covered[end]?.page ?? null)) {
        end += 1;
      }
      if (end > bestEnd) {
        best = candidate;
        bestEnd = end;
      }
    }
    if (!best) return { parts: null, allNotCited: false };
    const sliceQuote = covered
      .slice(i, bestEnd)
      .map((each) => each.parts.join(" … ").trim())
      .filter((text) => text !== "")
      .join("\n")
      .trim();
    if (sliceQuote === "") return { parts: null, allNotCited: false };
    parts.push({ passageId: best.passageId, quote: sliceQuote });
    i = bestEnd;
  }
  return { parts, allNotCited: false };
}

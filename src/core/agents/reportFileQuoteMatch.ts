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

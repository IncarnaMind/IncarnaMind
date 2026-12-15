import { joinUnits, numbersIn } from "../../shared/locations";
import { cleanQuote } from "../../shared/quotedSpans";
import {
  findQuote,
  lostLigatures,
  type MatchOptions,
  type TextRange,
} from "../../shared/quoteMatch";
import { sameRun } from "../../shared/units";
import { MAX_CITED_PAGES } from "../api";
import type { PageText } from "../documents/passages";
import { fromData } from "../promptData";
import type { ReportCiteInput } from "./reportCheckInputs";

export interface ReportFileQuoteRef {
  readonly file: string;
  readonly quote: string;
  readonly documentId?: string;
  readonly version?: string;
}

const INLINE_FILE_QUOTE = /^\[cite:([^\]\r\n]+?)\s*[:：|｜]\s*([\s\S]+)\]$/;

/** Parses `{ file, quote, documentId?, version? }` or `[cite:<relPath>: <quote>]` when `conversationFiles` is on. */
export function parseReportFileQuote(
  given: ReportCiteInput,
  allowInlineString: boolean,
): ReportFileQuoteRef | null {
  if (typeof given !== "string") {
    const file = given.file.trim();
    const quote = given.quote.trim();
    const documentId = given.documentId?.trim();
    const version = given.version?.trim();
    if (file === "" || quote === "") return null;
    return {
      file,
      quote,
      ...(documentId && { documentId }),
      ...(version && { version }),
    };
  }
  if (!allowInlineString) return null;
  const match = INLINE_FILE_QUOTE.exec(given.trim());
  if (!match?.[1] || !match[2]) return null;
  const file = match[1].trim();
  const quote = match[2].trim();
  if (
    file === "" ||
    quote === "" ||
    (!file.includes("/") && !file.includes("\\") && !file.endsWith(".txt"))
  ) {
    return null;
  }
  return { file, quote };
}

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

export interface PartitionedQuotePart {
  readonly passageId: string;
  readonly quote: string;
  /** Exact single-Unit span for disambiguating repeated phrases on multi-Unit Passages (#4392). */
  readonly unitAt?: {
    readonly page: number;
    readonly at: { readonly start: number; readonly end: number };
  };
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

const coversPage = (passage: ReportFilePassage, page: number | null): boolean =>
  page === null ||
  passage.pageFrom === null ||
  passage.pageTo === null ||
  (passage.pageFrom <= page && passage.pageTo >= page);

interface UnitSlice {
  readonly unit: PageText;
  readonly page: number | null;
  readonly sliceStart: number;
  readonly sliceEnd: number;
  readonly inUnit: { readonly start: number; readonly end: number };
}

function unitSlicesForRange(docText: CachedDocumentText, range: TextRange): UnitSlice[] {
  const out: UnitSlice[] = [];
  for (let i = 0; i < docText.units.length; i += 1) {
    const unit = docText.units[i];
    if (!unit) continue;
    const segStart = docText.starts[i] ?? 0;
    const segEnd = segStart + unit.text.length;
    const s = Math.max(range.start, segStart);
    const e = Math.min(range.end, segEnd);
    if (e <= s) continue;
    const raw = docText.joinedText.slice(s, e);
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    const lead = raw.length - raw.trimStart().length;
    const relStart = s - segStart + lead;
    out.push({
      unit,
      page: unit.page,
      sliceStart: s + lead,
      sliceEnd: s + lead + trimmed.length,
      inUnit: { start: relStart, end: relStart + trimmed.length },
    });
  }
  return out;
}

/** Collects every Unit page number overlapped by `ranges`, in document order. */
export function coveredPagesOf(
  docText: CachedDocumentText,
  ranges: readonly TextRange[],
): number[] {
  const pages = new Set<number>();
  for (const range of ranges) {
    for (const slice of unitSlicesForRange(docText, range)) {
      if (slice.page !== null) pages.add(slice.page);
    }
  }
  return [...pages];
}

const canMergeUnits = (
  first: UnitSlice,
  prev: UnitSlice,
  next: UnitSlice,
  passage: ReportFilePassage,
): boolean =>
  coversPage(passage, next.page) &&
  first.page !== null &&
  prev.page !== null &&
  next.page !== null &&
  next.page === prev.page + 1 &&
  next.page - first.page + 1 <= MAX_CITED_PAGES &&
  sameRun(prev.unit, next.unit);

/**
 * Partitions each matched `TextRange` across minimal covering citable Passages in document order,
 * capping each part to `MAX_CITED_PAGES` consecutive `sameRun` Units so multi-page Passages and
 * cross-page ellipses never collapse into an unconfirmable slice (#4392).
 */
export function partitionUnitsForRanges(
  docText: CachedDocumentText,
  ranges: readonly TextRange[],
  citable: readonly ReportFilePassage[],
  covering: readonly ReportFilePassage[],
): { parts: PartitionedQuotePart[] | null; allNotCited: boolean } {
  const parts: PartitionedQuotePart[] = [];
  for (const range of ranges) {
    const slices = unitSlicesForRange(docText, range);
    if (slices.length === 0) return { parts: null, allNotCited: false };
    let i = 0;
    while (i < slices.length) {
      const first = slices[i];
      if (!first) break;
      const matching = citable.filter((p) => coversPage(p, first.page));
      if (matching.length === 0) {
        const blockedByNotCited = covering.some((p) => coversPage(p, first.page));
        return { parts: null, allNotCited: blockedByNotCited };
      }
      let best = matching[0];
      let bestEnd = i + 1;
      for (const candidate of matching) {
        let end = i + 1;
        while (end < slices.length) {
          const prev = slices[end - 1];
          const next = slices[end];
          if (!prev || !next || !canMergeUnits(first, prev, next, candidate)) break;
          end += 1;
        }
        if (end > bestEnd) {
          best = candidate;
          bestEnd = end;
        }
      }
      const last = slices[bestEnd - 1];
      if (!best || !last) return { parts: null, allNotCited: false };
      const sliceQuote = docText.joinedText.slice(first.sliceStart, last.sliceEnd).trim();
      if (sliceQuote === "") return { parts: null, allNotCited: false };
      const unitAt =
        bestEnd === i + 1 && first.page !== null
          ? { page: first.page, at: first.inUnit }
          : undefined;
      parts.push({ passageId: best.passageId, quote: sliceQuote, ...(unitAt && { unitAt }) });
      i = bestEnd;
    }
  }
  return parts.length > 0 ? { parts, allNotCited: false } : { parts: null, allNotCited: false };
}

/** Partitions each matched `TextRange` across overlapped Passages for unitless Documents (#4392). */
export function partitionUnitlessForRanges(
  docText: CachedDocumentText,
  ranges: readonly TextRange[],
  notCited: (passageId: string) => boolean,
): { parts: PartitionedQuotePart[] | null; allNotCited: boolean } {
  const passages = docText.passages ?? [];
  const starts = docText.passageStarts ?? [];
  const parts: PartitionedQuotePart[] = [];
  for (const range of ranges) {
    let matchedAny = false;
    for (let i = 0; i < passages.length; i += 1) {
      const passage = passages[i];
      if (!passage) continue;
      const segStart = starts[i] ?? 0;
      const segEnd = segStart + passage.text.length;
      const s = Math.max(range.start, segStart);
      const e = Math.min(range.end, segEnd);
      if (e <= s) continue;
      const piece = docText.joinedText.slice(s, e).trim();
      if (piece === "") continue;
      matchedAny = true;
      if (notCited(passage.passageId)) return { parts: null, allNotCited: true };
      parts.push({ passageId: passage.passageId, quote: piece });
    }
    if (!matchedAny) return { parts: null, allNotCited: false };
  }
  return parts.length > 0 ? { parts, allNotCited: false } : { parts: null, allNotCited: false };
}

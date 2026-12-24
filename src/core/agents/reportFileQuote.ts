import { hasPictureText, isOfPictures } from "../../shared/pictureText";
import type { TextRange } from "../../shared/quoteMatch";
import { runSteps } from "../../shared/quoteWindows";
import type { Citation } from "../api";
import type { PageText } from "../documents/passages";
import type { ConversationFileLookup } from "./conversationFilesPlan";
import type { ReportCiteOutcome } from "./reportCiteOutcome";
import type { QuoteReading, ResolveStep } from "./reportFileQuoteInParts";
import {
  type CachedDocumentText,
  coveredPagesOf,
  findQuoteOnceInWindows,
  type PartitionedQuotePart,
  parseReportFileQuote,
  partitionUnitlessForRanges,
  partitionUnitsForRanges,
  type ReportFilePassage,
  type ReportFileQuoteRef,
  unitSlicesForRange,
} from "./reportFileQuoteMatch";
import { onQuotedPage, placeOnQuotedPage, quotedPage } from "./reportFileQuotePage";
import { loadDocumentText } from "./reportFileText";

export type { CachedDocumentText, ReportFilePassage, ReportFileQuoteRef };
export { parseReportFileQuote };

const MAX_NOT_CITED_RETRIES = 4;

export interface ResolveReportFileQuoteDeps {
  lookupFile(rawPath: string): ConversationFileLookup | null;
  liveById: ReadonlyMap<string, { readonly name?: string; readonly contentHash: string }>;
  usableInScope(documentId: string): boolean;
  notCited(passageId: string): boolean;
  pageTexts(
    documentId: string,
    contentHash: string,
    from: number | null,
    to: number | null,
  ): readonly PageText[];
  passagesCovering?(
    documentId: string,
    from: number | null,
    to: number | null,
    overlapping?: boolean,
  ): readonly ReportFilePassage[];
  passagesOf(documentId: string): readonly ReportFilePassage[];
  citeQuote(passageId: string, quote: string): Citation | null;
  citeUnit?(
    passageId: string,
    quote: string,
    page: number,
    at: { start: number; end: number },
  ): Citation | null;
  docCache?: Map<string, CachedDocumentText>;
  /** Recording Meetings' Transcripts indexed again for this report: read as they are now (#4392). */
  liveRefreshed?: ReadonlySet<string>;
  /** A Transcript Document's text key as it stands now, as a live Meeting's lines give it. */
  transcriptKeyNow?(documentId: string): string | null;
}

function outcomeOfCitation(citation: Citation | null): ReportCiteOutcome | null {
  if (!citation) return null;
  if (citation.check === "found") return { kind: "found", citation };
  if (citation.check === "cant-check") {
    if (citation.checkReason === "unsure-word") {
      return { kind: "unsure-word", citation, unsure: citation.unsure ?? [] };
    }
    if (citation.checkReason === "no-text" || citation.checkReason === "picture") {
      return { kind: "no-text", citation };
    }
  }
  return null;
}

function tryCitePassages(
  candidates: readonly { readonly passageId: string; readonly quote: string }[],
  citeQuote: (passageId: string, quote: string) => Citation | null,
): ReportCiteOutcome | null {
  let cantCheck: ReportCiteOutcome | null = null;
  for (const { passageId, quote } of candidates) {
    const outcome = outcomeOfCitation(citeQuote(passageId, quote));
    if (!outcome) continue;
    if (outcome.kind === "found") return outcome;
    if (cantCheck === null) cantCheck = outcome;
  }
  return cantCheck;
}

/** Confirms EVERY part of a multi-Passage quote against its own Passage; never confirms a part as the whole (#4392). */
function confirmAllParts(
  parts: readonly PartitionedQuotePart[],
  deps: Pick<ResolveReportFileQuoteDeps, "citeQuote" | "citeUnit">,
): ReportCiteOutcome | null {
  if (parts.length === 0) return null;
  const confirmed: Citation[] = [];
  let firstUnsure: Citation | null = null;
  const allUnsure: string[] = [];
  let firstNoText: Citation | null = null;
  for (const part of parts) {
    if (part.quote === "") return null;
    const raw =
      part.unitAt && deps.citeUnit
        ? deps.citeUnit(part.passageId, part.quote, part.unitAt.page, part.unitAt.at)
        : deps.citeQuote(part.passageId, part.quote);
    const outcome = outcomeOfCitation(raw);
    if (!outcome) return null;
    if (outcome.kind === "found") {
      confirmed.push(outcome.citation);
    } else if (outcome.kind === "unsure-word") {
      if (!firstUnsure) firstUnsure = outcome.citation;
      allUnsure.push(...outcome.unsure);
    } else if (outcome.kind === "no-text") {
      if (!firstNoText) firstNoText = outcome.citation;
    } else {
      return null;
    }
  }
  if (firstUnsure) {
    return { kind: "unsure-word", citation: firstUnsure, unsure: [...new Set(allUnsure)] };
  }
  if (firstNoText) return { kind: "no-text", citation: firstNoText };
  const first = confirmed[0];
  if (!first) return null;
  return confirmed.length === 1
    ? { kind: "found", citation: first }
    : { kind: "found", citation: first, citations: confirmed };
}

function resolveWithUnits(
  documentId: string,
  docText: CachedDocumentText,
  quote: string,
  ranges: readonly TextRange[],
  deps: ResolveReportFileQuoteDeps,
  page: number | null,
): { outcome: ReportCiteOutcome | null; allNotCited: boolean } {
  const pages = coveredPagesOf(docText, ranges);
  const firstPage = pages.length > 0 ? Math.min(...pages) : null;
  const lastPage = pages.length > 0 ? Math.max(...pages) : null;
  const covering =
    firstPage !== null && lastPage !== null
      ? deps.passagesCovering
        ? deps.passagesCovering(documentId, firstPage, lastPage, true)
        : deps
            .passagesOf(documentId)
            .filter(
              (p) =>
                p.pageFrom === null ||
                p.pageTo === null ||
                (p.pageFrom <= lastPage && p.pageTo >= firstPage),
            )
      : deps.passagesOf(documentId);
  const [slice] = ranges.flatMap((range) => unitSlicesForRange(docText, range));
  const pictures = slice && hasPictureText(slice.unit) ? slice.unit : null;
  const citable = covering.filter(
    (p) => !deps.notCited(p.passageId) && (!pictures || isOfPictures(p, pictures)),
  );
  if (citable.length === 0) return { outcome: null, allNotCited: covering.length > 0 };

  const whole = citable.filter(
    (p) =>
      firstPage === null ||
      lastPage === null ||
      p.pageFrom === null ||
      p.pageTo === null ||
      (p.pageFrom <= firstPage && p.pageTo >= lastPage),
  );
  if (whole.length > 0) {
    const placed = deps.citeUnit && placeOnQuotedPage(docText, ranges, page);
    const citeUnit = deps.citeUnit;
    const found = tryCitePassages(
      whole.map((p) => ({ passageId: p.passageId, quote })),
      placed && citeUnit
        ? (passageId, quoted) => citeUnit(passageId, quoted, placed.page, placed.at)
        : deps.citeQuote,
    );
    if (found) return { outcome: found, allNotCited: false };
  }

  const partitioned = partitionUnitsForRanges(docText, ranges, citable, covering);
  if (!partitioned.parts) return { outcome: null, allNotCited: partitioned.allNotCited };
  return { outcome: confirmAllParts(partitioned.parts, deps), allNotCited: false };
}

function resolveUnitless(
  docText: CachedDocumentText,
  quote: string,
  ranges: readonly TextRange[],
  deps: ResolveReportFileQuoteDeps,
): { outcome: ReportCiteOutcome | null; allNotCited: boolean } {
  const partitioned = partitionUnitlessForRanges(docText, ranges, deps.notCited);
  if (!partitioned.parts) return { outcome: null, allNotCited: partitioned.allNotCited };
  if (partitioned.parts.length === 1) {
    const only = partitioned.parts[0];
    if (only) {
      return {
        outcome: tryCitePassages([{ passageId: only.passageId, quote }], deps.citeQuote),
        allNotCited: false,
      };
    }
  }
  return { outcome: confirmAllParts(partitioned.parts, deps), allNotCited: false };
}

/**
 * Confirms a quote found in a conversation's mirrored Library file by resolving the path through
 * the conversation's binding to its Document identity and content version, searching its stored
 * text once, and confirming EVERY overlapped part against its own Passage (refusing whenever any
 * part cannot be confirmed) (#4392).
 */
export function resolveReportFileQuote(
  ref: ReportFileQuoteRef,
  deps: ResolveReportFileQuoteDeps,
): ReportCiteOutcome {
  return runSteps(resolveInSteps(ref, deps));
}

/** `resolveReportFileQuote`, yielding where a driver may give other work a turn. */
export function* resolveInSteps(
  ref: ReportFileQuoteRef,
  deps: ResolveReportFileQuoteDeps,
): Generator<ResolveStep, ReportCiteOutcome, void> {
  const entry = deps.lookupFile(ref.file);
  if (entry?.kind !== "document") return { kind: "not-found" };
  const live = deps.liveById.get(entry.documentId);
  if (!live) return { kind: "document-removed" };
  if (!deps.usableInScope(entry.documentId)) return { kind: "not-found" };
  // A Transcript read while its Meeting was live, now stopped with the same words, is the
  // version read: only its Document's version moved on.
  const sameWords = () =>
    entry.readTranscriptKey !== undefined &&
    deps.transcriptKeyNow?.(entry.documentId) === entry.readTranscriptKey;
  const contentHash =
    deps.liveRefreshed?.has(entry.documentId) ||
    (live.contentHash !== entry.contentHash && sameWords())
      ? live.contentHash
      : entry.contentHash;
  if (live.contentHash !== contentHash) {
    return { kind: "changed", document: live.name ?? entry.name, documentId: entry.documentId };
  }

  const name = live.name ?? entry.name;
  const reading: QuoteReading = {
    documentId: entry.documentId,
    contentHash,
    changed: { kind: "changed", document: name, documentId: entry.documentId },
  };
  yield { kind: "text", reading };
  const docText = loadDocumentText(entry.documentId, contentHash, deps);
  const search = (quote: string, rejectedStarts: readonly number[]) =>
    turns(
      findQuoteOnceInWindows(
        docText.joinedText,
        quote,
        docText.matchOptions,
        rejectedStarts,
        docText.units,
      ),
      reading,
    );
  if (docText.joinedText.trim() === "") {
    const first = (
      deps.passagesCovering
        ? deps.passagesCovering(entry.documentId, null, null)
        : deps.passagesOf(entry.documentId)
    ).find((p) => !deps.notCited(p.passageId));
    return (
      (first && outcomeOfCitation(deps.citeQuote(first.passageId, ref.quote))) || {
        kind: "not-found",
      }
    );
  }

  const marked = quotedPage(ref.quote);
  const literal = marked.quote === ref.quote ? null : yield* search(ref.quote, []);
  // Words in brackets may be the Document's own text: found as they stand, they are not a page.
  const asked =
    literal &&
    (quotedPage(literal.quote).quote !== literal.quote || !(yield* search(marked.quote, [])))
      ? { quote: ref.quote, page: null }
      : marked;
  function* find(rejectedStarts: readonly number[]) {
    const first = yield* search(asked.quote, [...rejectedStarts]);
    // Where the quote named its page, the place on that page, else the first.
    const skipped = [...rejectedStarts];
    for (let at = first; at; ) {
      if (onQuotedPage(docText, at.ranges, asked.page)) return { matched: at, page: asked.page };
      const start = at.ranges[0]?.start;
      if (start === undefined) break;
      skipped.push(start);
      at = yield* search(asked.quote, skipped);
    }
    return { matched: first, page: null };
  }
  const rejectedStarts: number[] = [];
  for (let attempt = 0; attempt <= MAX_NOT_CITED_RETRIES; attempt += 1) {
    const { matched, page } = yield* find(rejectedStarts);
    if (!matched) return { kind: "not-found" };
    const resolved =
      docText.units.length > 0
        ? resolveWithUnits(entry.documentId, docText, matched.quote, matched.ranges, deps, page)
        : resolveUnitless(docText, matched.quote, matched.ranges, deps);
    if (resolved.outcome) return resolved.outcome;
    if (!resolved.allNotCited) return { kind: "not-found" };
    const start = matched.ranges[0]?.start;
    if (start === undefined) return { kind: "not-found" };
    rejectedStarts.push(start);
  }
  return { kind: "not-found" };
}

/** A search's steps, each a turn of the version `reading` reads. */
function* turns<T>(
  steps: Generator<void, T, void>,
  reading: QuoteReading,
): Generator<ResolveStep, T, void> {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    yield { kind: "turn", reading };
  }
}

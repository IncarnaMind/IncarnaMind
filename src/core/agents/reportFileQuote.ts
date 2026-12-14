import type { TextRange } from "../../shared/quoteMatch";
import type { Citation } from "../api";
import type { PageText } from "../documents/passages";
import type { ConversationFileLookup } from "./conversationFilesPlan";
import type { ReportCiteInput } from "./reportCheckInputs";
import type { ReportCiteOutcome } from "./reportCiteOutcome";
import {
  type CachedDocumentText,
  collectOverlaps,
  findQuoteOnce,
  loadDocumentText,
  type ReportFilePassage,
  type SegmentOverlap,
} from "./reportFileQuoteMatch";

export type { CachedDocumentText, ReportFilePassage };

const INLINE_FILE_QUOTE = /^\[cite:([^\]\r\n]+?)\s*[:：|｜]\s*([\s\S]+)\]$/;
const MAX_NOT_CITED_RETRIES = 4;

/** Parses either `{ file, quote }` or `[cite:<relPath>: <quote>]` when `conversationFiles` is on. */
export function parseReportFileQuote(
  given: ReportCiteInput,
  allowInlineString: boolean,
): { readonly file: string; readonly quote: string } | null {
  if (typeof given !== "string") {
    const file = given.file.trim();
    const quote = given.quote.trim();
    return file !== "" && quote !== "" ? { file, quote } : null;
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
  docCache?: Map<string, CachedDocumentText>;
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

function resolveWithUnits(
  documentId: string,
  docText: CachedDocumentText,
  quote: string,
  ranges: readonly TextRange[],
  deps: ResolveReportFileQuoteDeps,
): { outcome: ReportCiteOutcome | null; allNotCited: boolean } {
  const segments = docText.units.map((unit, i) => ({
    start: docText.starts[i] ?? 0,
    length: unit.text.length,
    page: unit.page,
  }));
  const covered = collectOverlaps(docText.joinedText, segments, ranges);
  const pages = covered.map((each) => each.page).filter((p): p is number => p !== null);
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
  const citable = covering.filter((p) => !deps.notCited(p.passageId));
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
    const found = tryCitePassages(
      whole.map((p) => ({ passageId: p.passageId, quote })),
      deps.citeQuote,
    );
    if (found) return { outcome: found, allNotCited: false };
  }

  // Citation points to one Passage and its Unit range; when a quote spans Passages across a Unit
  // boundary (or exceeds a single Passage's Units), cite the Passage holding the longer part (#4392).
  const partial = citable
    .map((p) => {
      const held = covered.filter(
        (each) =>
          each.page !== null &&
          (p.pageFrom === null || each.page >= p.pageFrom) &&
          (p.pageTo === null || each.page <= p.pageTo),
      );
      const chars = held.reduce((sum, each) => sum + each.chars, 0);
      const partQuote = held
        .flatMap((each) => each.parts)
        .join(" ")
        .trim();
      return { passageId: p.passageId, chars, quote: partQuote };
    })
    .filter((each) => each.chars > 0 && each.quote !== "")
    .sort((a, b) => b.chars - a.chars);
  return { outcome: tryCitePassages(partial, deps.citeQuote), allNotCited: false };
}

function resolveUnitless(
  docText: CachedDocumentText,
  quote: string,
  ranges: readonly TextRange[],
  deps: ResolveReportFileQuoteDeps,
): { outcome: ReportCiteOutcome | null; allNotCited: boolean } {
  const passages = docText.passages ?? [];
  const starts = docText.passageStarts ?? [];
  const segments = passages.map((p, i) => ({
    start: starts[i] ?? 0,
    length: p.text.length,
    page: null,
  }));
  const covered = collectOverlaps(docText.joinedText, segments, ranges);
  const matched = covered
    .map((each) => ({ each, passage: passages[each.index] }))
    .filter((item): item is { each: SegmentOverlap; passage: ReportFilePassage } => !!item.passage);
  const citable = matched.filter(({ passage }) => !deps.notCited(passage.passageId));
  if (citable.length === 0) return { outcome: null, allNotCited: matched.length > 0 };
  if (citable.length === 1 && matched.length === 1) {
    const only = citable[0];
    if (only) {
      return {
        outcome: tryCitePassages([{ passageId: only.passage.passageId, quote }], deps.citeQuote),
        allNotCited: false,
      };
    }
  }
  const byLength = [...citable]
    .sort((a, b) => b.each.chars - a.each.chars)
    .map(({ passage, each }) => ({
      passageId: passage.passageId,
      quote: each.parts.join(" ").trim(),
    }))
    .filter((each) => each.quote !== "");
  return { outcome: tryCitePassages(byLength, deps.citeQuote), allNotCited: false };
}

/**
 * Confirms a quote found in a conversation's mirrored Library file by searching the Document's
 * stored text once, then citing the Passage holding it (or the Passage holding the longer part
 * when a quote crosses a Passage/Unit boundary that `citing.citeQuote` cannot span) (#4392).
 */
export function resolveReportFileQuote(
  ref: { readonly file: string; readonly quote: string },
  deps: ResolveReportFileQuoteDeps,
): ReportCiteOutcome {
  const entry = deps.lookupFile(ref.file);
  if (entry?.kind !== "document") return { kind: "not-found" };
  const live = deps.liveById.get(entry.documentId);
  if (!live) return { kind: "document-removed" };
  if (!deps.usableInScope(entry.documentId)) return { kind: "not-found" };
  if (live.contentHash !== entry.contentHash) {
    return { kind: "changed", document: live.name ?? entry.name, documentId: entry.documentId };
  }

  const docText = loadDocumentText(entry.documentId, entry.contentHash, deps);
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

  const rejectedStarts: number[] = [];
  for (let attempt = 0; attempt <= MAX_NOT_CITED_RETRIES; attempt += 1) {
    const matched = findQuoteOnce(
      docText.joinedText,
      ref.quote,
      docText.matchOptions,
      rejectedStarts,
    );
    if (!matched) return { kind: "not-found" };
    const resolved =
      docText.units.length > 0
        ? resolveWithUnits(entry.documentId, docText, matched.quote, matched.ranges, deps)
        : resolveUnitless(docText, matched.quote, matched.ranges, deps);
    if (resolved.outcome) return resolved.outcome;
    if (!resolved.allNotCited) return { kind: "not-found" };
    const start = matched.ranges[0]?.start;
    if (start === undefined) return { kind: "not-found" };
    rejectedStarts.push(start);
  }
  return { kind: "not-found" };
}

/** Per-`report_check` file-quote resolver sharing cached Document text and quote outcomes (#4392). */
export function createReportFileQuoteResolver(
  deps: Omit<ResolveReportFileQuoteDeps, "docCache"> & {
    outcomes?: Map<string, ReportCiteOutcome>;
  },
) {
  const docCache = new Map<string, CachedDocumentText>();
  const outcomes = deps.outcomes ?? new Map<string, ReportCiteOutcome>();
  const fullDeps: ResolveReportFileQuoteDeps = { ...deps, docCache };
  return (ref: { readonly file: string; readonly quote: string }): ReportCiteOutcome => {
    const key = `file\u0000${ref.file}\u0000${ref.quote}`;
    const cached = outcomes.get(key);
    if (cached) return cached;
    const outcome = resolveReportFileQuote(ref, fullDeps);
    outcomes.set(key, outcome);
    return outcome;
  };
}

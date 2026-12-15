import type { TextRange } from "../../shared/quoteMatch";
import type { Citation } from "../api";
import type { PageText } from "../documents/passages";
import type { ConversationFileLookup } from "./conversationFilesPlan";
import type { ReportCiteOutcome } from "./reportCiteOutcome";
import {
  type CachedDocumentText,
  coveredPagesOf,
  findQuoteOnce,
  loadDocumentText,
  type PartitionedQuotePart,
  parseReportFileQuote,
  partitionUnitlessForRanges,
  partitionUnitsForRanges,
  type ReportFilePassage,
  type ReportFileQuoteRef,
} from "./reportFileQuoteMatch";

export type { CachedDocumentText, ReportFilePassage, ReportFileQuoteRef };
export { parseReportFileQuote };

const MAX_NOT_CITED_RETRIES = 4;

export interface ResolveReportFileQuoteDeps {
  lookupFile(rawPath: string): ConversationFileLookup | null;
  /** Optional lookup of a Document's laid-out identity/version in this conversation (#4392). */
  lookupDocument?(
    documentId: string,
  ): { readonly documentId: string; readonly name: string; readonly contentHash: string } | null;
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

type TargetResolution =
  | { readonly ok: true; readonly documentId: string; readonly contentHash: string }
  | { readonly ok: false; readonly outcome: ReportCiteOutcome };

/** Resolves a file quote's target Document and content version, refusing gone/changed/mismatched Documents (#4392). */
function resolveQuoteTarget(
  ref: ReportFileQuoteRef,
  deps: ResolveReportFileQuoteDeps,
): TargetResolution {
  const entry = deps.lookupFile(ref.file);
  if (ref.documentId) {
    const live = deps.liveById.get(ref.documentId);
    if (!live) return { ok: false, outcome: { kind: "document-removed" } };
    if (!deps.usableInScope(ref.documentId)) return { ok: false, outcome: { kind: "not-found" } };
    const matchedEntry =
      entry?.kind === "document" && entry.documentId === ref.documentId ? entry : null;
    const bound = matchedEntry ?? deps.lookupDocument?.(ref.documentId) ?? null;
    const expectedHash = ref.version ?? bound?.contentHash ?? null;
    if (expectedHash === null) return { ok: false, outcome: { kind: "not-found" } };
    if (live.contentHash !== expectedHash) {
      return {
        ok: false,
        outcome: {
          kind: "changed",
          document: live.name ?? bound?.name ?? null,
          documentId: ref.documentId,
        },
      };
    }
    return { ok: true, documentId: ref.documentId, contentHash: expectedHash };
  }

  if (entry?.kind !== "document") return { ok: false, outcome: { kind: "not-found" } };
  const live = deps.liveById.get(entry.documentId);
  if (!live) return { ok: false, outcome: { kind: "document-removed" } };
  if (!deps.usableInScope(entry.documentId)) return { ok: false, outcome: { kind: "not-found" } };
  const expectedHash = ref.version ?? entry.contentHash;
  if (live.contentHash !== expectedHash || live.contentHash !== entry.contentHash) {
    return {
      ok: false,
      outcome: {
        kind: "changed",
        document: live.name ?? entry.name,
        documentId: entry.documentId,
      },
    };
  }
  return { ok: true, documentId: entry.documentId, contentHash: entry.contentHash };
}

/**
 * Confirms a quote found in a conversation's mirrored Library file by resolving the quoted
 * Document's identity and content version, searching its stored text once, and confirming EVERY
 * overlapped part against its own Passage (refusing whenever any part cannot be confirmed) (#4392).
 */
export function resolveReportFileQuote(
  ref: ReportFileQuoteRef,
  deps: ResolveReportFileQuoteDeps,
): ReportCiteOutcome {
  const target = resolveQuoteTarget(ref, deps);
  if (!target.ok) return target.outcome;

  const docText = loadDocumentText(target.documentId, target.contentHash, deps);
  if (docText.joinedText.trim() === "") {
    const first = (
      deps.passagesCovering
        ? deps.passagesCovering(target.documentId, null, null)
        : deps.passagesOf(target.documentId)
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
        ? resolveWithUnits(target.documentId, docText, matched.quote, matched.ranges, deps)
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
  return (ref: ReportFileQuoteRef): ReportCiteOutcome => {
    const key = `file\u0000${ref.file}\u0000${ref.documentId ?? ""}\u0000${ref.version ?? ""}\u0000${ref.quote}`;
    const cached = outcomes.get(key);
    if (cached) return cached;
    const outcome = resolveReportFileQuote(ref, fullDeps);
    outcomes.set(key, outcome);
    return outcome;
  };
}

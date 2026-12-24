/**
 * Finds up to five closest places in a conversation's laid-out `library/` files for a request
 * (#4854): runs IncarnaMind's own local scoped search over Documents and other Notes in reach,
 * maps each hit to its exact 1-based line in the laid-out copy via the same block formatters that
 * write the copy, and omits any place whose copy isn't written yet or whose version differs.
 */
import type { UnitText } from "../../shared/units";
import type { TranscriptSpeakers } from "../api";
import type { ClosestPassageHit, ClosestPassagesResult } from "../documents/closestSearch";
import { boundClosestQuery, keywordTerms } from "../documents/keywords";
import type { MarkdownBlockRange, MarkdownHeadingEntry } from "../exports/markdown";
import { headingAboveLine } from "../exports/markdownRanges";
import type { ClosestMindBlockHit, ClosestMindBlocksResult } from "../mindIndexSearch";
import { foldFileKey } from "./conversationFilesFormat";
import type { ConversationReachSnapshot } from "./conversationFilesGather";
import {
  countUnsearchedAtDelivery,
  excerptForBlockRange,
  formatClosestPlacesLines,
  formatSectionLocation,
  locatePassageInBlocks,
  MAX_PLACE_EXCERPT_CHARS,
  noteTextMatchesKey,
  trimPlaceExcerpt,
} from "./conversationFilesLocate";
import { readTranscriptKey } from "./conversationFilesMeeting";
import {
  type FallbackPassage,
  formatDocumentUnitBlocks,
  formatFallbackPassageBlocks,
  type LaidOutCopyBlock,
} from "./conversationFilesPagedText";
import type { ConversationFileEntry } from "./conversationFilesPlan";
import type { HeldLayout } from "./conversationFilesPublish";
import { CLOSEST_PLACES_DATA_TAG } from "./preloadedRequest";

export {
  CLOSEST_PLACES_DATA_TAG,
  formatClosestPlacesLines,
  MAX_PLACE_EXCERPT_CHARS,
  trimPlaceExcerpt,
};

const MAX_CLOSEST_PLACES = 5;

const CANDIDATE_FETCH_LIMIT = 15;

export interface ClosestPlace {
  readonly path: string;
  readonly line: number;
  readonly location?: string;
  readonly text: string;
}

export interface ClosestPlacesResult {
  readonly places: readonly ClosestPlace[];
  /** Number of Documents/Notes in reach that were not indexed yet or could not be read. */
  readonly unsearchedCount: number;
}

export type ClosestCandidate =
  | { readonly kind: "document"; readonly hit: ClosestPassageHit }
  | { readonly kind: "note"; readonly hit: ClosestMindBlockHit };

export interface NoteMarkdownCopy {
  readonly text: string;
  readonly blockRanges: ReadonlyMap<string, MarkdownBlockRange>;
  readonly headings?: readonly MarkdownHeadingEntry[];
}

export interface ClosestSearchSnapshot {
  readonly mindId: string;
  readonly candidates: readonly ClosestCandidate[];
  readonly searchedDocumentIds: ReadonlySet<string>;
  readonly searchedMindIds: ReadonlySet<string>;
  readonly durationMs: number;
  readonly queryTerms?: readonly string[];
}

export interface ClosestPlacesSearchDeps {
  searchDocuments(
    query: string,
    documentIds: readonly string[],
    limit: number,
  ): Promise<ClosestPassagesResult>;
  searchNotes?(query: string, mindIds: readonly string[], limit: number): ClosestMindBlocksResult;
}

export interface ClosestPlacesResolveDeps {
  readUnits(documentId: string): readonly UnitText[];
  speakersOf?(documentId: string): TranscriptSpeakers | null;
  readFallbackPassages?(documentId: string): readonly FallbackPassage[];
  /** Current live contentHash of a Document, to drop copies written from an older version. */
  currentDocumentHash?(documentId: string): string | null;
  readNoteCopy(mindId: string, inScopeDocumentIds: ReadonlySet<string>): NoteMarkdownCopy;
}

type DocumentEntry = Extract<ConversationFileEntry, { kind: "document" }>;
type NoteEntry = Extract<ConversationFileEntry, { kind: "note" }>;

const readOnce = <K, V extends object | null>(read: (key: K) => V) => {
  const kept = new Map<K, V>();
  return (key: K): V => {
    const was = kept.get(key);
    if (was !== undefined) return was;
    const now = read(key);
    kept.set(key, now);
    return now;
  };
};

/** Merges Document and Note hits, keeping Documents in fused order and interleaving stronger Notes by BM25. */
function mergeCandidates(
  docHits: readonly ClosestPassageHit[],
  noteHits: readonly ClosestMindBlockHit[],
): ClosestCandidate[] {
  const merged: ClosestCandidate[] = [];
  let d = 0;
  let n = 0;
  while (d < docHits.length || n < noteHits.length) {
    const doc = docHits[d];
    const note = noteHits[n];
    if (note && (!doc || (doc.keywordScore !== null && note.keywordScore < doc.keywordScore))) {
      merged.push({ kind: "note", hit: note });
      n += 1;
    } else if (doc) {
      merged.push({ kind: "document", hit: doc });
      d += 1;
    }
  }
  return merged;
}

/**
 * Phase 1: runs IncarnaMind's local scoped search over the Documents and other Notes in `reach`,
 * ready to run alongside program start and file layout without needing disk copies yet (#4854).
 */
export async function searchClosestCandidates(
  input: {
    readonly query: string;
    readonly mindId: string;
    readonly reach: ConversationReachSnapshot;
  },
  deps: ClosestPlacesSearchDeps,
): Promise<ClosestSearchSnapshot> {
  const startedAt = performance.now();
  const query = boundClosestQuery(input.query.trim());
  const documentIds = [...input.reach.documentIds];
  const noteIds = [...input.reach.mindIds].filter((id) => id !== input.mindId);
  const [documents, notes] = await Promise.all([
    query !== "" && documentIds.length > 0
      ? deps.searchDocuments(query, documentIds, CANDIDATE_FETCH_LIMIT)
      : null,
    query !== "" && noteIds.length > 0
      ? deps.searchNotes?.(query, noteIds, CANDIDATE_FETCH_LIMIT)
      : null,
  ]);
  return {
    mindId: input.mindId,
    candidates: mergeCandidates(documents?.hits ?? [], notes?.hits ?? []),
    searchedDocumentIds: new Set(documents?.searchedDocumentIds),
    searchedMindIds: new Set(notes?.searchedMindIds),
    durationMs: Math.max(0, performance.now() - startedAt),
    queryTerms: keywordTerms(query),
  };
}

/**
 * Phase 2: maps search candidates onto the conversation's laid-out `library/` copies (`savedLayout`),
 * computing exact 1-based line numbers and omitting any place whose copy isn't written yet or whose
 * version differs (#4854).
 */
export function resolveClosestPlaces(
  snapshot: ClosestSearchSnapshot,
  savedLayout: HeldLayout | undefined,
  reach: ConversationReachSnapshot,
  deps: ClosestPlacesResolveDeps,
): ClosestPlacesResult {
  const docEntries = new Map<string, DocumentEntry>();
  const noteEntries = new Map<string, NoteEntry>();
  for (const entry of savedLayout?.plan.entries ?? []) {
    if (entry.kind === "document") docEntries.set(entry.documentId, entry);
    else noteEntries.set(entry.mindId, entry);
  }
  const unsearchedCount = countUnsearchedAtDelivery(snapshot, docEntries, reach);

  const blocksOf = readOnce((entry: DocumentEntry): readonly LaidOutCopyBlock[] | null => {
    const { documentId, contentHash, notRead } = entry;
    if ((deps.currentDocumentHash?.(documentId) ?? contentHash) !== contentHash) return null;
    const units = deps.readUnits(documentId);
    if (units.length > 0) {
      return formatDocumentUnitBlocks(units, deps.speakersOf?.(documentId), notRead);
    }
    const fallback = deps.readFallbackPassages?.(documentId) ?? [];
    return fallback.some((each) => each.contentHash && each.contentHash !== contentHash)
      ? null
      : formatFallbackPassageBlocks(fallback, notRead);
  });
  const copyOf = readOnce((mindId: string) => {
    const copy = deps.readNoteCopy(mindId, reach.documentIds);
    return { ...copy, lines: copy.text.split("\n") };
  });
  const onDisk = <E extends ConversationFileEntry>(entry: E | undefined): E | null =>
    entry && !savedLayout?.earlier?.has(foldFileKey(entry.fullRelPath)) ? entry : null;

  const placeInDocument = (hit: ClosestPassageHit): ClosestPlace | null => {
    const entry = onDisk(docEntries.get(hit.documentId));
    if (!entry || !reach.documentIds.has(hit.documentId)) return null;
    if (readTranscriptKey(entry.contentKey) !== null) return null;
    if (entry.contentHash !== hit.contentHash) return null;
    const blocks = blocksOf(entry);
    const located = blocks && locatePassageInBlocks(blocks, hit, snapshot.queryTerms);
    if (!located) return null;
    const { line, location, excerptText } = located;
    return {
      path: entry.fullRelPath,
      line,
      ...(location && { location }),
      text: trimPlaceExcerpt(excerptText ?? hit.text),
    };
  };
  const placeInNote = (hit: ClosestMindBlockHit): ClosestPlace | null => {
    const entry = onDisk(noteEntries.get(hit.mindId));
    if (!entry || !reach.mindIds.has(hit.mindId)) return null;
    const { text, lines, blockRanges, headings } = copyOf(hit.mindId);
    if (!noteTextMatchesKey(entry.contentKey, text)) return null;
    const range = blockRanges.get(hit.blockId);
    const excerpt = excerptForBlockRange(lines, range);
    if (!range || excerpt === null) return null;
    const location = formatSectionLocation(
      headings ? headingAboveLine(headings, range.startLine) : hit.heading,
    );
    return {
      path: entry.fullRelPath,
      line: range.startLine,
      ...(location && { location }),
      text: excerpt,
    };
  };

  const places = new Map<string, ClosestPlace>();
  for (const { kind, hit } of snapshot.candidates) {
    if (places.size >= MAX_CLOSEST_PLACES) break;
    const place = kind === "document" ? placeInDocument(hit) : placeInNote(hit);
    const key = place && `${place.path}:${place.line}`;
    if (key && !places.has(key)) places.set(key, place);
  }
  return { places: [...places.values()], unsearchedCount };
}

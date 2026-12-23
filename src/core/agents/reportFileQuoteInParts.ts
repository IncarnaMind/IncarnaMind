import { ligatureCounts, lostLigaturesBy } from "../../shared/lostLigatures";
import type { UnitsInPages, UnitsReadPace } from "../documents/unitsInPages";
import { NotFoundError } from "../errors";
import type { ReportCiteOutcome } from "./reportCiteOutcome";
import {
  type CachedDocumentText,
  parseReportFileQuote,
  type ReportFilePassage,
  type ReportFileQuoteRef,
} from "./reportFileQuoteMatch";
import { joinedTextOf, judged } from "./reportFileText";

/** About how many characters of a Document's text one count of its ligatures takes. */
const COUNT_STRETCH = 1_000_000;

/** The Document version a file quote is looked for in, and the outcome once that moved on. */
export interface QuoteReading {
  readonly documentId: string;
  readonly contentHash: string;
  readonly changed: ReportCiteOutcome;
}

/**
 * Where a file quote's resolving waits: before reading the version's text, which a driver may read
 * into the cache a part at a time first, and between two windows of a search (#4392).
 */
export interface ResolveStep {
  readonly kind: "text" | "turn";
  readonly reading: QuoteReading;
}

/** What reading and searching in parts needs besides what a file quote is resolved with. */
export interface InPartsDeps {
  readUnitsInPages(documentId: string, pace: UnitsReadPace): Promise<UnitsInPages>;
  /** A live Document's version now; null once it is deleted. */
  versionNow(documentId: string): string | null;
  /** Keeps whether a version's text lost its f-ligatures, worked out here, for citing it. */
  keepMatching?(documentId: string, contentHash: string, lostLigatures: boolean): void;
}

interface DriveDeps extends InPartsDeps {
  readonly docCache: Map<string, CachedDocumentText>;
  passagesOf(documentId: string): readonly ReportFilePassage[];
}

/**
 * Runs a file quote's resolving steps, reading its Document's text a part at a time and giving
 * other work a turn between windows of each search. The version read is checked at every turn: a
 * newer one, or the Document deleted, ends the search with that, never a verdict from part of it.
 */
export async function driveInParts(
  steps: Generator<ResolveStep, ReportCiteOutcome, void>,
  deps: DriveDeps,
  pace: UnitsReadPace,
): Promise<ReportCiteOutcome | "stopped"> {
  const movedOn = (reading: QuoteReading): ReportCiteOutcome =>
    deps.versionNow(reading.documentId) === null ? { kind: "document-removed" } : reading.changed;
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    const { kind, reading } = next.value;
    if (kind === "text") {
      const read = await readInParts(reading, deps, pace);
      if (read === "stopped") return read;
      if (read === "changed") return movedOn(reading);
      continue;
    }
    await pace.yieldNow();
    if (pace.stopped?.()) return "stopped";
    if (deps.versionNow(reading.documentId) !== reading.contentHash) return movedOn(reading);
  }
}

/** Reads the version's text into the cache a part at a time, as `loadDocumentText` reads it. */
async function readInParts(
  { documentId, contentHash }: QuoteReading,
  deps: DriveDeps,
  pace: UnitsReadPace,
): Promise<"read" | "changed" | "stopped"> {
  const key = `${documentId}\n${contentHash}`;
  if (deps.docCache.has(key)) return "read";
  let read: UnitsInPages;
  try {
    read = await deps.readUnitsInPages(documentId, pace);
  } catch (error) {
    if (error instanceof NotFoundError) return "changed";
    throw error;
  }
  if (read.kind !== "read") return read.kind;
  if (read.contentHash !== contentHash) return "changed";
  const text = joinedTextOf(read.units, () => deps.passagesOf(documentId));
  const counts = { before: 0, ligatures: 0 };
  const { ownLength: length } = text;
  for (let from = 0; from < length; from += COUNT_STRETCH) {
    if (from > 0) {
      await pace.yieldNow();
      if (pace.stopped?.()) return "stopped";
      if (deps.versionNow(documentId) !== contentHash) return "changed";
    }
    const each = ligatureCounts(text.joinedText, from, Math.min(length, from + COUNT_STRETCH));
    counts.before += each.before;
    counts.ligatures += each.ligatures;
  }
  const entry = judged(text, lostLigaturesBy(counts));
  deps.docCache.set(key, entry);
  // A version with no Units is matched by its Units' text for a Citation: none lost.
  if (read.units.length > 0) {
    deps.keepMatching?.(documentId, contentHash, entry.matchOptions.lostLigatures === true);
  }
  return "read";
}

/**
 * Every file quote a report's results may cite, each once, in order: anything `resolveReportCite`
 * reads as one, wherever in a result it stands.
 */
export function fileQuotesIn(results: unknown, inline: boolean): ReportFileQuoteRef[] {
  const found = new Map<string, ReportFileQuoteRef>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 8) return;
    const ref =
      typeof value === "string"
        ? parseReportFileQuote(value, inline)
        : isCiteObject(value)
          ? parseReportFileQuote(value, inline)
          : null;
    if (ref) {
      found.set(`${ref.file}\u0000${ref.quote}`, ref);
      return;
    }
    if (Array.isArray(value)) for (const each of value) visit(each, depth + 1);
    else if (value !== null && typeof value === "object") {
      for (const each of Object.values(value)) visit(each, depth + 1);
    }
  };
  visit(results, 0);
  return [...found.values()];
}

const isCiteObject = (value: unknown): value is { file: string; quote: string } =>
  typeof value === "object" &&
  value !== null &&
  "file" in value &&
  typeof value.file === "string" &&
  "quote" in value &&
  typeof value.quote === "string";

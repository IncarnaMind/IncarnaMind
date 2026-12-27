/**
 * Versions of a Document that read the same (#5027): what was found in the earlier one is in the
 * one there is now, so its results stand and its Citations need no look. What rests on the file's
 * own properties, its size and dates among them, is of its version alone. A Transcript's quote
 * stands by its own lines, whatever is said after them (#5048).
 */
import type { TranscriptLinePlace, TranscriptVersions } from "../core/api";
import { parseLocation } from "./locations";
import { type RestatedQuote, rewordedEntries, rewordedSince } from "./restated";
import { type SavedFromPage, savedPageEntries } from "./savedPages";

export type Versioned = SavedFromPage & {
  contentHash: string;
  notCited?: boolean;
  readAlike?: readonly string[];
  transcript?: TranscriptVersions;
  restated?: readonly RestatedQuote[];
};

/** The key an earlier version is held under in a map of versions, beside the Documents' own ids. */
const alikeKey = (documentId: string, contentHash: string) =>
  `read-alike:${documentId}:${contentHash}`;

const goneKey = (documentId: string, contentHash: string) =>
  `lines-gone:${documentId}:${contentHash}`;

const recordingKey = (documentId: string) => `recording:${documentId}`;

const notCitedKey = (documentId: string) => `not-cited:${documentId}`;

export function* readAlikeEntries({
  id,
  contentHash,
  notCited,
  readAlike = [],
  transcript,
  restated,
}: Versioned): Generator<readonly [string, string]> {
  for (const earlier of readAlike) yield [alikeKey(id, earlier), contentHash];
  if (notCited) yield [notCitedKey(id), contentHash];
  if (transcript?.recording) yield [recordingKey(id), contentHash];
  for (const { contentHash: earlier, gone } of transcript?.earlier ?? [])
    yield [goneKey(id, earlier), JSON.stringify(gone)];
  yield* rewordedEntries({ id, contentHash, restated });
}

/** Whether lines are still added to a Document: a Transcript whose Meeting records or is paused. */
export const stillRecording = (versions: ReadonlyMap<string, string>, documentId: string) =>
  versions.has(recordingKey(documentId));

/** Whether a live Document is marked "Don't cite this Document". */
export const isNotCited = (versions: ReadonlyMap<string, string>, documentId: string): boolean =>
  versions.has(notCitedKey(documentId));

/**
 * Each live Document's version now, by its id, the earlier versions that read the same, and which
 * web page it was saved from.
 */
export const versionsNow = (documents: readonly Versioned[]): Map<string, string> =>
  new Map([
    ...documents.flatMap((document) => [
      [document.id, document.contentHash] as const,
      ...readAlikeEntries(document),
    ]),
    ...savedPageEntries(documents),
  ]);

/** Whether what was read of `contentHash` reads otherwise in the version there is now. */
export const readsOtherwise = (
  versions: ReadonlyMap<string, string>,
  documentId: string,
  contentHash: string,
): boolean => {
  const now = versions.get(documentId);
  return (
    now !== undefined &&
    now !== contentHash &&
    versions.get(alikeKey(documentId, contentHash)) !== now
  );
};

/** What is read of a Citation, or of a source, to tell whether its Document reads otherwise now. */
export type Quoted = {
  documentId?: string | null;
  contentHash?: string | null;
  location?: unknown;
};

/** Whether a Citation is of a property of the file itself, not of what it reads. */
export const citesProperty = ({ location }: Quoted): boolean =>
  parseLocation(location)?.kind === "properties";

/** Whether the lines of a Transcript a quote is of are in the version there is now as they were. */
function linesStand(
  versions: ReadonlyMap<string, string>,
  documentId: string,
  contentHash: string,
  quoted: Quoted,
): boolean {
  const gone = versions.get(goneKey(documentId, contentHash));
  const location = parseLocation(quoted.location);
  if (gone === undefined || location?.kind !== "time") return false;
  const { from, to, speaker } = location;
  // `speaker` is the first quoted line's: another's counts only where the quote holds it whole.
  return !(JSON.parse(gone) as TranscriptLinePlace[]).some(
    (line) =>
      (line.from === from || (line.from < to && line.to > from)) &&
      (line.speaker === (speaker ?? null) || (line.from >= from && line.to <= to)),
  );
}

/** `readsOtherwise` of what a quote is of, where the versions, or the one quoted, may not be known. */
export const quotedReadsOtherwise = (
  versions: ReadonlyMap<string, string> | null | undefined,
  quoted: Quoted,
  since?: string,
): boolean => {
  const { documentId, contentHash } = quoted;
  if (versions == null || !documentId || contentHash == null) return false;
  if (since !== undefined && rewordedSince(versions, quoted, since)) return true;
  return citesProperty(quoted)
    ? (versions.get(documentId) ?? contentHash) !== contentHash
    : readsOtherwise(versions, documentId, contentHash) &&
        !linesStand(versions, documentId, contentHash, quoted);
};

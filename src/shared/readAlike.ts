/**
 * Versions of a Document that read the same (#5027): what was found in the earlier one is in the
 * one there is now, so its results stand and its Citations need no look. What rests on the file's
 * own properties, its size and dates among them, is of its version alone.
 */
import { parseLocation } from "./locations";

type Versioned = { id: string; contentHash: string; readAlike?: readonly string[] };

/** The key an earlier version is held under in a map of versions, beside the Documents' own ids. */
const alikeKey = (documentId: string, contentHash: string) =>
  `read-alike:${documentId}:${contentHash}`;

export function* readAlikeEntries({
  id,
  contentHash,
  readAlike = [],
}: Versioned): Generator<readonly [string, string]> {
  for (const earlier of readAlike) yield [alikeKey(id, earlier), contentHash];
}

/** Each live Document's version now, by its id, and the earlier versions that read the same. */
export const versionsNow = (documents: readonly Versioned[]): Map<string, string> =>
  new Map(
    documents.flatMap((document) => [
      [document.id, document.contentHash] as const,
      ...readAlikeEntries(document),
    ]),
  );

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

/** `readsOtherwise` of a quote's version, where the versions, or the one quoted, may not be known. */
export const quotedReadsOtherwise = (
  versions: ReadonlyMap<string, string> | null | undefined,
  quoted: Quoted,
): boolean => {
  const { documentId, contentHash } = quoted;
  if (versions == null || !documentId || contentHash == null) return false;
  return citesProperty(quoted)
    ? (versions.get(documentId) ?? contentHash) !== contentHash
    : readsOtherwise(versions, documentId, contentHash);
};

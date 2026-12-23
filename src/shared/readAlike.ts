/**
 * Versions of a Document that read the same (#5027): what was found in the earlier one is in the
 * one there is now, so its results stand and its Citations need no look.
 */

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

/** The same of a quote's version, where the versions, or the one quoted, may not be known. */
export const quotedReadsOtherwise = (
  versions: ReadonlyMap<string, string> | null | undefined,
  { documentId, contentHash }: { documentId: string; contentHash: string | null },
): boolean =>
  versions != null && contentHash !== null && readsOtherwise(versions, documentId, contentHash);

/**
 * Quotes of a Document whose file, the same bytes, was read again by a newer reader (#5198): where
 * each stands now, and in which words, so a Citation made of the earlier reading keeps its place.
 */
import type { CitationLocation } from "../core/api";
import { parseLocation } from "./locations";

export interface RestatedPlace {
  quote: string;
  pageFrom: number | null;
  pageTo: number | null;
  location: CitationLocation | null;
}

export interface RestatedQuote extends RestatedPlace {
  /** The same place as it reads now. */
  now: RestatedPlace;
  /** The place reads on without the words, such as a running line the reader gives once: they stay cited. */
  leftOut?: true;
  /** When its words came to read otherwise; absent where only its Units were numbered again. */
  rewordedAt?: string;
}

interface Cited {
  quote?: string | null;
  pageFrom?: number | null;
  pageTo?: number | null;
  location?: unknown;
}

/** What tells a Citation of an earlier reading from one of a later, whose Units are numbered again. */
export function placeKey({ quote, pageFrom, pageTo, location }: Cited): string {
  const at = parseLocation(location);
  const inUnit =
    at?.kind === "rows"
      ? [at.sheet, at.from, at.to, at.columns?.from, at.columns?.to]
      : at?.kind === "section"
        ? at.heading
        : null;
  return JSON.stringify([quote ?? "", pageFrom ?? null, pageTo ?? pageFrom ?? null, inUnit]);
}

export const restatedOf = (
  restated: readonly RestatedQuote[] | undefined,
  cited: Cited,
): RestatedQuote | undefined => {
  if (!restated || restated.length === 0 || !cited.quote) return undefined;
  const key = placeKey(cited);
  return restated.find((each) => placeKey(each) === key);
};

/** A Citation with its words and place as its Document reads now, where the file was read again since. */
export function asReadNow<T extends Cited & { documentId?: string | null }>(
  citation: T,
  documents:
    | readonly { id: string; contentHash: string; restated?: readonly RestatedQuote[] }[]
    | null,
): T {
  const { documentId, contentHash } = citation as T & { contentHash?: string | null };
  const document = documents?.find((each) => each.id === documentId);
  if (!document?.restated || (contentHash && contentHash !== document.contentHash)) return citation;
  const found = restatedOf(document.restated, citation);
  return found ? { ...citation, ...found.now } : citation;
}

const rewordedKey = (documentId: string, contentHash: string) =>
  `reworded:${documentId}:${contentHash}`;

/** For a map of Documents' versions (`readAlikeEntries`): the quotes whose words read otherwise now. */
export function* rewordedEntries({
  id,
  contentHash,
  restated = [],
}: {
  id: string;
  contentHash: string;
  restated?: readonly RestatedQuote[];
}): Generator<readonly [string, string]> {
  const reworded = restated.flatMap((each) =>
    each.rewordedAt ? [[placeKey(each), each.rewordedAt]] : [],
  );
  if (reworded.length > 0) yield [rewordedKey(id, contentHash), JSON.stringify(reworded)];
}

/** Whether the words of a quote read otherwise since `at`, though its file is the same. */
export function rewordedSince(
  versions: ReadonlyMap<string, string>,
  quoted: object,
  at: string,
): boolean {
  const { documentId, contentHash, ...cited } = quoted as Cited & {
    documentId?: string | null;
    contentHash?: string | null;
  };
  const kept =
    documentId && contentHash ? versions.get(rewordedKey(documentId, contentHash)) : undefined;
  if (kept === undefined) return false;
  const key = placeKey(cited);
  return (JSON.parse(kept) as [string, string][]).some(([of, since]) => of === key && since > at);
}

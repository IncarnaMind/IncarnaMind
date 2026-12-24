import type { Database } from "../storage";

/** What tells two Documents apart where a search ranks them alike. */
export interface NamedDocument {
  readonly id: string;
  readonly name: string;
  readonly path: string | null;
}

// One language for every Library: the order is part of what a search finds, not of the interface.
const collator = new Intl.Collator("en", { numeric: true });

/**
 * By name, a number in it as a number ("2月" before "10月"), then by the file's place: an order that
 * outlives reading a file again, which the Passages' own numbers don't.
 */
export function compareDocuments(a: NamedDocument, b: NamedDocument): number {
  return (
    collator.compare(a.name, b.name) ||
    collator.compare(a.path ?? "", b.path ?? "") ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * The best `limit` of `hits` by `compare`, those it finds alike in the order of their Documents.
 * Names are read only for the hits that a tie reaches, and none where there is no tie.
 */
export function bestInOrder<Hit extends { readonly documentId: string }>(
  db: Database,
  hits: readonly Hit[],
  limit: number,
  compare: (a: Hit, b: Hit) => number,
): Hit[] {
  const sorted = [...hits].sort(compare);
  let end = Math.min(limit, sorted.length);
  const alike = (at: number) => {
    const [before, here] = [sorted[at - 1], sorted[at]];
    return before !== undefined && here !== undefined && compare(before, here) === 0;
  };
  while (end > 0 && alike(end)) end += 1;
  const reached = sorted.slice(0, end);
  if (!reached.some((_, at) => alike(at))) return reached;
  const documents = namedDocuments(
    db,
    reached.map((hit) => hit.documentId),
  );
  return reached
    .sort((a, b) => {
      const rank = compare(a, b);
      if (rank !== 0 || a.documentId === b.documentId) return rank;
      const [first, second] = [documents.get(a.documentId), documents.get(b.documentId)];
      return first && second ? compareDocuments(first, second) : 0;
    })
    .slice(0, limit);
}

function namedDocuments(db: Database, ids: readonly string[]): Map<string, NamedDocument> {
  return new Map(
    db
      .all<NamedDocument>(
        "SELECT id, name, path FROM documents WHERE id IN (SELECT value FROM json_each(?))",
        [JSON.stringify([...new Set(ids)])],
      )
      .map((document) => [document.id, document]),
  );
}

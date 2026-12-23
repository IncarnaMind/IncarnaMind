import type { Database } from "../storage";

/** The earliest version of a Document that `digest` was read of too; null when there is none. */
export function earliestReadAlike(
  db: Database,
  { documentId, contentHash }: { documentId: string; contentHash: string },
  digest: string,
): string | null {
  return (
    db.get<{ earliest: string }>(
      `SELECT COALESCE(read_as, content_hash) AS earliest FROM text_fingerprints
       WHERE document_id = ? AND content_hash != ? AND read_digest = ? AND deleted_at IS NULL
       ORDER BY created_at, rowid LIMIT 1`,
      [documentId, contentHash, digest],
    )?.earliest ?? null
  );
}

const ALIKE = `
  FROM text_fingerprints now
  JOIN text_fingerprints other ON other.document_id = now.document_id AND other.deleted_at IS NULL
  WHERE now.deleted_at IS NULL
    AND COALESCE(other.read_as, other.content_hash) = COALESCE(now.read_as, now.content_hash)`;

/** The other versions of a Document that read the same as `contentHash`. */
export function readAlikeOf(db: Database, documentId: string, contentHash: string): string[] {
  const rows = db.all<{ earliest: string | null; other: string }>(
    `SELECT now.read_as AS earliest, other.content_hash AS other ${ALIKE}
       AND now.document_id = ? AND now.content_hash = ?`,
    [documentId, contentHash],
  );
  return othersOf(contentHash, rows);
}

/** Each live Document's other versions that read the same as the one it has. */
export function readAlikeOfAll(db: Database): Map<string, string[]> {
  const rows = db.all<{ id: string; now: string; earliest: string | null; other: string }>(
    `SELECT now.document_id AS id, now.content_hash AS now, now.read_as AS earliest,
       other.content_hash AS other ${ALIKE}
       AND now.document_id IN (SELECT document_id FROM text_fingerprints WHERE read_as IS NOT NULL)
       AND now.content_hash = (SELECT d.content_hash FROM documents d
                               WHERE d.id = now.document_id AND d.deleted_at IS NULL)`,
  );
  const byDocument = new Map<string, typeof rows>();
  for (const row of rows) byDocument.set(row.id, [...(byDocument.get(row.id) ?? []), row]);
  return new Map(
    [...byDocument].flatMap(([id, held]) => {
      const others = held[0] ? othersOf(held[0].now, held) : [];
      return others.length > 0 ? [[id, others] as const] : [];
    }),
  );
}

// The earliest is named by the versions after it: its own row goes once nothing cites it.
const othersOf = (now: string, rows: readonly { earliest: string | null; other: string }[]) =>
  [...new Set(rows.flatMap(({ earliest, other }) => [earliest, other]))].filter(
    (hash): hash is string => hash !== null && hash !== now,
  );

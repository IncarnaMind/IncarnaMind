import { transcriptCueLines, type UnitKind, type UnitText } from "../../shared/units";
import type { TranscriptLinePlace, TranscriptVersions } from "../api";
import type { Database } from "../storage";

const COMPARED_KEPT = 5_000;

/** Past this many lines gone a version is told as changed: each list goes to the window with every event (#5048). */
const GONE_TOLD = 50;

/** The text of a version never changes, so two versions are compared once while the app runs. */
const comparedIn = new WeakMap<Database, Map<string, readonly TranscriptLinePlace[]>>();

const linesOf = (db: Database, documentId: string, contentHash: string) =>
  transcriptCueLines(
    db
      .all<{
        page: number;
        text: string;
        kind: string;
        label: string | null;
        anchors: string | null;
      }>(
        `SELECT page, text, kind, label, anchors FROM document_pages
         WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL ORDER BY page`,
        [documentId, contentHash],
      )
      .map(
        (row): UnitText => ({
          page: row.page,
          text: row.text,
          kind: row.kind as UnitKind,
          label: row.label === null ? null : JSON.parse(row.label),
          anchors: row.anchors === null ? null : JSON.parse(row.anchors),
        }),
      ),
  );

/** For one Document, the lines of an earlier version that aren't in version `now` as they were; null without the text of both. */
function comparedWith(db: Database, documentId: string, now: string) {
  const compared = comparedIn.get(db) ?? new Map<string, readonly TranscriptLinePlace[]>();
  comparedIn.set(db, compared);
  const keyOf = (earlier: string, later: string) => `${documentId}\n${earlier}\n${later}`;
  const wordsOf = (line: ReturnType<typeof linesOf>[number]) =>
    JSON.stringify([line.startMs, line.endMs, line.label ?? null, line.text]);
  let held: ReadonlySet<string> | undefined;
  const heldWhole: string[] = [];

  const goneFrom = (earlier: string): readonly TranscriptLinePlace[] | null => {
    // An hour's recording has dozens of versions, each holding the one before: reading them all
    // again for each new one would stall the app while it records (#5048).
    if (heldWhole.some((between) => compared.get(keyOf(earlier, between))?.length === 0)) return [];
    const was = linesOf(db, documentId, earlier);
    held ??= new Set(linesOf(db, documentId, now).map(wordsOf));
    if (was.length === 0 || held.size === 0) return null;
    return was
      .filter((line) => !held?.has(wordsOf(line)))
      .slice(0, GONE_TOLD + 1)
      .map((line) => ({ from: line.startMs, to: line.endMs, speaker: line.label ?? null }));
  };

  return (earlier: string): readonly TranscriptLinePlace[] | null => {
    const gone = compared.get(keyOf(earlier, now)) ?? goneFrom(earlier);
    if (gone === null) return null;
    if (gone.length === 0) heldWhole.push(earlier);
    compared.set(keyOf(earlier, now), gone);
    for (const oldest of compared.keys()) {
      if (compared.size <= COMPARED_KEPT) break;
      compared.delete(oldest);
    }
    return gone;
  };
}

/** Each live Transcript that records or has an earlier version's text; `documentId`: that one only. */
export function transcriptVersions(
  db: Database,
  documentId: string | null = null,
): Map<string, TranscriptVersions> {
  const recording = new Set(
    db
      .all<{ id: string | null }>(
        `SELECT transcript_document_id AS id FROM meetings
         WHERE status IN ('recording', 'paused') AND deleted_at IS NULL`,
      )
      .map(({ id }) => id),
  );
  const rows = db.all<{ id: string; now: string; earlier: string | null }>(
    `SELECT d.id, d.content_hash AS now, f.content_hash AS earlier FROM documents d
     LEFT JOIN text_fingerprints f ON f.document_id = d.id AND f.deleted_at IS NULL
       AND f.content_hash != d.content_hash
     WHERE d.kind = 'transcript' AND d.deleted_at IS NULL${documentId === null ? "" : " AND d.id = ?"}
     ORDER BY f.created_at DESC`,
    documentId === null ? [] : [documentId],
  );
  const found = new Map<
    string,
    TranscriptVersions & { earlier: TranscriptVersions["earlier"][number][] }
  >();
  const comparing = new Map<string, ReturnType<typeof comparedWith>>();
  for (const { id, now, earlier } of rows) {
    const goneOf = comparing.get(id) ?? comparedWith(db, id, now);
    comparing.set(id, goneOf);
    const all = earlier === null ? null : goneOf(earlier);
    const gone = all && all.length <= GONE_TOLD ? all : null;
    if (gone === null && !recording.has(id)) continue;
    const versions = found.get(id) ?? { recording: recording.has(id), earlier: [] };
    found.set(id, versions);
    if (earlier !== null && gone !== null) versions.earlier.push({ contentHash: earlier, gone });
  }
  return found;
}

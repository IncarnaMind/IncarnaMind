import type { UnitText } from "../../shared/units";
import { NotFoundError } from "../errors";
import type { Database } from "../storage";

/** About the most text one read of a Document's Units takes before the next yield. */
export const UNITS_READ_BYTES = 1024 * 1024;
/** The most Units one read takes before the next yield, however short they are. */
export const UNITS_READ_ROWS = 2_000;

interface StoredUnit {
  id: string;
  page: number | null;
  text: string;
  kind: string;
  label: string | null;
  anchors: string | null;
}

interface UnitSize {
  id: string;
  bytes: number;
}

/** When to let other work run between two reads, and whether the reading is still wanted. */
export interface UnitsReadPace {
  yieldNow(): Promise<void>;
  stopped?(): boolean;
  /** The most text one read takes, in bytes; `UNITS_READ_BYTES` unless given. */
  partBytes?: number;
}

export type UnitsInPages =
  | { kind: "read"; contentHash: string; units: UnitText[] }
  /** The Document went, or another version of its text was kept, while it was read. */
  | { kind: "changed" }
  | { kind: "stopped" };

const SIZES = `SELECT id, octet_length(text) AS bytes FROM document_pages
  WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL AND prior_reading = 0 ORDER BY page`;
const IDS = `SELECT id FROM document_pages
  WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL AND prior_reading = 0 ORDER BY page`;
/**
 * A version's Units as `readUnits` reads them, each with its size; a Unit longer than the most
 * one read takes comes without its text, so it is never held whole.
 */
const ALL = `SELECT page, CASE WHEN octet_length(text) <= ? THEN text END, kind, label, anchors,
  octet_length(text) FROM document_pages
  WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL AND prior_reading = 0 ORDER BY page`;

/**
 * A Document's current Units as `readUnits` gives them, read a part at a time with a yield
 * between parts, so a large Document never holds the main process for one long query (#4392).
 * A Document whose Units fit one part is read at once, by the same two statements as
 * `readUnits`. Else the Units read are those of the version kept when the reading began: its
 * rows are listed then, each part first finds that version still the Document's and reads only
 * those rows, and the list is read again at the end; any difference, or the Document gone, is
 * `changed`, never Units of two versions.
 */
export async function readUnitsInPages(
  db: Database,
  documentId: string,
  toUnit: (row: Omit<StoredUnit, "id">) => UnitText,
  pace: UnitsReadPace,
): Promise<UnitsInPages> {
  const most = pace.partBytes ?? UNITS_READ_BYTES;
  // A slice of no bytes would never move the long Unit's read on.
  if (!Number.isSafeInteger(most) || most < 1) {
    throw new RangeError(`A part of a Document's text takes at least one byte, not ${most}.`);
  }
  if (pace.stopped?.()) return { kind: "stopped" };
  const state = db.get<{ content_hash: string; processing_version: number }>(
    "SELECT content_hash, processing_version FROM documents WHERE id = ? AND deleted_at IS NULL",
    [documentId],
  );
  if (!state) throw new NotFoundError({ key: "error.document.notFound" });
  const contentHash = state.content_hash;
  if (state.processing_version === 0) return { kind: "read", contentHash, units: [] };
  const whole = readWhole(db, documentId, contentHash, most);
  if (whole) return { kind: "read", contentHash, units: whole.map(toUnit) };
  const current = () =>
    db.get<{ content_hash: string; processing_version: number }>(
      "SELECT content_hash, processing_version FROM documents WHERE id = ? AND deleted_at IS NULL AND processing_version != 0",
      [documentId],
    )?.content_hash === contentHash;
  await pace.yieldNow();
  if (pace.stopped?.()) return { kind: "stopped" };
  if (!current()) return { kind: "changed" };
  const sizes = db.all<UnitSize>(SIZES, [documentId, contentHash]);
  const units: UnitText[] = [];
  for (const part of partsOf(sizes, most)) {
    await pace.yieldNow();
    if (pace.stopped?.()) return { kind: "stopped" };
    if (!current()) return { kind: "changed" };
    const read =
      part.length === 1 && (part[0]?.bytes ?? 0) > most
        ? await readLongUnit(db, part[0] as UnitSize, contentHash, most, pace, current)
        : readUnits(db, part, contentHash);
    if (read === "stopped") return { kind: "stopped" };
    if (read === null) return { kind: "changed" };
    for (const row of read) units.push(toUnit(row));
  }
  const now = db.all<{ id: string }>(IDS, [documentId, contentHash]);
  const same =
    current() &&
    now.length === sizes.length &&
    now.every((each, index) => each.id === sizes[index]?.id);
  return same ? { kind: "read", contentHash, units } : { kind: "changed" };
}

/**
 * The version's Units in one read when they fit one part: null as soon as they are found more
 * than `most` bytes or `UNITS_READ_ROWS` rows, having held no more than about one part of them.
 */
function readWhole(
  db: Database,
  documentId: string,
  contentHash: string,
  most: number,
): Omit<StoredUnit, "id">[] | null {
  if (!db.eachRow) return null;
  const rows: Omit<StoredUnit, "id">[] = [];
  let bytes = 0;
  let fits = true;
  db.eachRow(ALL, [most, documentId, contentHash], (row) => {
    bytes += Number(row[5]);
    fits = bytes <= most && rows.length < UNITS_READ_ROWS;
    if (!fits) return false;
    rows.push({
      page: row[0] === null ? null : Number(row[0]),
      text: String(row[1]),
      kind: String(row[2]),
      label: row[3] === null ? null : String(row[3]),
      anchors: row[4] === null ? null : String(row[4]),
    });
  });
  return fits ? rows : null;
}

/** A live Document's version now; null once it is deleted. */
export function versionNow(db: Database, documentId: string): string | null {
  return (
    db.get<{ content_hash: string }>(
      "SELECT content_hash FROM documents WHERE id = ? AND deleted_at IS NULL",
      [documentId],
    )?.content_hash ?? null
  );
}

/**
 * Consecutive Units of about `most` bytes together, and at most `UNITS_READ_ROWS` of them; a
 * longer Unit is a part of its own.
 */
function partsOf(sizes: readonly UnitSize[], most: number): UnitSize[][] {
  const parts: UnitSize[][] = [];
  let part: UnitSize[] = [];
  let bytes = 0;
  for (const each of sizes) {
    if (part.length > 0 && (bytes + each.bytes > most || part.length >= UNITS_READ_ROWS)) {
      parts.push(part);
      part = [];
      bytes = 0;
    }
    part.push(each);
    bytes += each.bytes;
  }
  if (part.length > 0) parts.push(part);
  return parts;
}

/** These rows in their listed order; null when one is no longer kept. */
function readUnits(
  db: Database,
  part: readonly UnitSize[],
  contentHash: string,
): StoredUnit[] | null {
  const rows = db.all<StoredUnit>(
    `SELECT id, page, text, kind, label, anchors FROM document_pages
     WHERE id IN (SELECT value FROM json_each(?)) AND content_hash = ? AND deleted_at IS NULL`,
    [JSON.stringify(part.map((each) => each.id)), contentHash],
  );
  if (rows.length !== part.length) return null;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ordered = part.map((each) => byId.get(each.id));
  return ordered.every((row) => row !== undefined) ? (ordered as StoredUnit[]) : null;
}

/**
 * One Unit longer than a part, its text read in byte slices: SQLite reads a slice of a value's
 * bytes in about the same time wherever it starts, where a slice of its characters takes longer
 * the further in it starts. The decoder keeps a character split between two slices whole, and the
 * slices are added one to the next rather than joined, which would hold the text twice at once.
 */
async function readLongUnit(
  db: Database,
  { id, bytes }: UnitSize,
  contentHash: string,
  most: number,
  pace: UnitsReadPace,
  current: () => boolean,
): Promise<StoredUnit[] | null | "stopped"> {
  const kept = () =>
    db.get<Omit<StoredUnit, "text"> & { bytes: number }>(
      `SELECT id, page, kind, label, anchors, octet_length(text) AS bytes FROM document_pages
       WHERE id = ? AND content_hash = ? AND deleted_at IS NULL`,
      [id, contentHash],
    );
  const unit = kept();
  if (unit?.bytes !== bytes) return null;
  // A U+FEFF the text starts with is its own, as one read of the Unit keeps it.
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let text = "";
  for (let from = 1; from <= bytes; from += most) {
    if (from > 1) {
      await pace.yieldNow();
      if (pace.stopped?.()) return "stopped";
      if (!current()) return null;
    }
    const slice = db.get<{ part: Uint8Array | null }>(
      `SELECT substr(CAST(text AS BLOB), ?, ?) AS part FROM document_pages
       WHERE id = ? AND content_hash = ? AND deleted_at IS NULL`,
      [from, most, id, contentHash],
    );
    if (slice?.part?.length !== Math.min(most, bytes - from + 1)) return null;
    text += decoder.decode(slice.part, { stream: true });
  }
  text += decoder.decode();
  const { bytes: _bytes, ...fields } = unit;
  return kept()?.bytes === bytes ? [{ ...fields, text }] : null;
}

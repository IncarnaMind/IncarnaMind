/**
 * What was read on the pictures of each Document, stored beside its own text (#5038). A Unit's
 * pictures are stored whole or not at all, in one transaction, after its own text and in Passages
 * of their own: the Passages, vectors and Citations it had stay as they are.
 */
import { hasPictureText, isOfPictures, ownPart } from "../../../shared/pictureText";
import type { UnitKind, UnitText } from "../../../shared/units";
import type { CitedUnits } from "../../answers/citedVersions";
import type { Database } from "../../storage";
import { NOT_STOPPED } from "../libraryHelpers";
import type { Openings } from "../openings";
import type { ProcessedPassage, ProcessingResult } from "../processing";
import { USABLE_STATUSES } from "../stillReading";
import { PICTURED_KINDS, type PicturedKind } from "./found";
import { type PictureWords, picturePassages, picturesOf, withPictures } from "./pictureWords";

/**
 * In `pictures_read` while a Document's are read, the first time and the second: one that stopped
 * the app twice isn't read again. Closed in good order, it is as it was before.
 */
const STARTED = "started";
const STARTED_AGAIN = "started again";
/** There once a Document's pictures couldn't be looked for, and twice: the third time is the last. */
const FAILED = "failed";
const FAILED_AGAIN = "failed again";

export interface PicturedDocument {
  id: string;
  kind: PicturedKind;
  path: string;
  content_hash: string;
  pictures_read: string | null;
}

type Read = Exclude<ProcessingResult, { outcome: "stopped" }>;

interface StoredUnit {
  id: string;
  page: number;
  kind: string;
  label: string | null;
  anchors: string | null;
  text: string;
}

const unitOf = ({ page, kind, label, anchors, text }: StoredUnit): UnitText => ({
  page,
  kind: kind as UnitKind,
  label: label === null ? null : JSON.parse(label),
  anchors: anchors === null ? null : JSON.parse(anchors),
  text,
});

const inList = "IN (SELECT value FROM json_each(?))";

/** As SQL, with `left`: a Document `d` that can be used and whose pictures `reader` hasn't read. */
const LEFT = `d.kind ${inList} AND d.status ${inList} AND d.processing_version != 0
           AND d.pictures_read IS NOT ? AND d.pictures_read IS NOT ?`;
const left = (reader: string) => [
  JSON.stringify(PICTURED_KINDS),
  JSON.stringify([...USABLE_STATUSES]),
  reader,
  STARTED_AGAIN,
];

export function createPictureStore({
  db,
  now,
  insertPassages,
  citedUnits,
  openings,
}: {
  db: Database;
  now(): string;
  insertPassages(documentId: string, contentHash: string, passages: ProcessedPassage[]): void;
  citedUnits?(documentIds: readonly string[]): CitedUnits[];
  openings: Openings;
}) {
  const unitsOf = (documentId: string, contentHash: string): UnitText[] =>
    db
      .all<StoredUnit>(
        `SELECT id, page, kind, label, anchors, text FROM document_pages
         WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL AND page IS NOT NULL
         ORDER BY page`,
        [documentId, contentHash],
      )
      .map(unitOf);

  /** Only how far this computer got: the Document isn't another for it, so `updated_at` stays. */
  const setRead = (documentId: string, contentHash: string, read: string | null) =>
    db.background(() =>
      db.run("UPDATE documents SET pictures_read = ? WHERE id = ? AND content_hash = ?", [
        read,
        documentId,
        contentHash,
      ]),
    );

  /** A Unit of a Document's current version, while what is read of it can be used. */
  const rowOf = ({ id, content_hash }: PicturedDocument, page: number) =>
    db.get<StoredUnit>(
      `SELECT p.id, p.page, p.kind, p.label, p.anchors, p.text FROM document_pages p
       JOIN documents d ON d.id = p.document_id AND d.content_hash = p.content_hash
       WHERE p.document_id = ? AND p.content_hash = ? AND p.page = ? AND p.deleted_at IS NULL
         AND d.deleted_at IS NULL AND d.status ${inList}`,
      [id, content_hash, page, JSON.stringify([...USABLE_STATUSES])],
    );

  /** Takes the Passages of a Unit's earlier pictures away. */
  function dropPassages(documentId: string, unit: UnitText, at: string): void {
    const gone = db
      .all<{ seq: number; text: string }>(
        `SELECT seq, text FROM passages
         WHERE document_id = ? AND page_from = ? AND page_to = ? AND deleted_at IS NULL`,
        [documentId, unit.page, unit.page],
      )
      .filter(({ text }) => isOfPictures({ text, pageFrom: unit.page, pageTo: unit.page }, unit))
      .map(({ seq }) => seq);
    db.run(
      `UPDATE passages SET deleted_at = ?, updated_at = ?, embedding = NULL, embedding_b = NULL
       WHERE seq ${inList}`,
      [at, at, JSON.stringify(gone)],
    );
  }

  return {
    /** The next Document whose pictures `reader` is to read, the newest first. */
    next(reader: string, leftOut: readonly string[]): PicturedDocument | undefined {
      return db.get<PicturedDocument>(
        `SELECT d.id, d.kind, d.path, d.content_hash, d.pictures_read FROM documents d
         WHERE d.deleted_at IS NULL AND ${LEFT} AND d.file_status = 'available' AND ${NOT_STOPPED}
           AND d.id NOT ${inList}
           AND NOT EXISTS (SELECT 1 FROM linked_folders l
                           WHERE l.id = d.linked_folder_id AND l.paused = 1 AND l.deleted_at IS NULL)
         ORDER BY d.stops, d.created_at DESC, d.rowid DESC LIMIT 1`,
        [...left(reader), JSON.stringify(leftOut)],
      );
    },

    /** Whether `reader` is still to read a Document's pictures, now or at a later start. */
    waitsFor: (documentId: string, reader: string): boolean =>
      db.get(`SELECT 1 FROM documents d WHERE d.id = ? AND ${LEFT}`, [
        documentId,
        ...left(reader),
      ]) !== undefined,

    /** Says that a Document's pictures are being read, so one that stops the app is known. */
    start(document: PicturedDocument): void {
      const { id, content_hash, pictures_read } = document;
      openings.opened(document, id);
      setRead(
        id,
        content_hash,
        pictures_read === STARTED || pictures_read === FAILED_AGAIN ? STARTED_AGAIN : STARTED,
      );
    },

    /** Leaves a Document as it was before `start`. */
    stop(document: PicturedDocument): void {
      setRead(document.id, document.content_hash, document.pictures_read);
      openings.closed(document);
    },

    finish(document: PicturedDocument, reader: string): void {
      setRead(document.id, document.content_hash, reader);
      openings.closed(document);
    },

    /** The worker stopped, not the app: the mark of `start` stays, and counts it. */
    lose: (document: PicturedDocument) => openings.closed(document),

    /** Leaves a Document for the next start, at most twice, and then as read by `reader`. */
    fail(document: PicturedDocument, reader: string): void {
      const { id, content_hash, pictures_read } = document;
      const earlier = pictures_read === FAILED || pictures_read === STARTED;
      const next = pictures_read === FAILED_AGAIN ? reader : earlier ? FAILED_AGAIN : FAILED;
      setRead(id, content_hash, next);
      openings.closed(document);
    },

    /**
     * The Units whose pictures aren't read now: `scans`, read from their picture as a whole, and
     * `done`, read by `reader`, or by an older one where a Citation quotes what it read.
     */
    unitsLeft({ id, content_hash }: PicturedDocument, reader: string) {
      const units = unitsOf(id, content_hash);
      const pictured = units.filter(hasPictureText);
      const isCurrent = (unit: UnitText) =>
        unit.label?.figures?.every((figure) => figure.reader === reader) === true;
      const cited = pictured.every(isCurrent)
        ? []
        : (citedUnits?.([id]) ?? []).filter(
            ({ contentHash }) => (contentHash ?? content_hash) === content_hash,
          );
      const isCited = (page: number) =>
        cited.some(({ pageFrom, pageTo }) => page >= (pageFrom ?? 0) && page <= (pageTo ?? page));
      const numbers = (of: readonly UnitText[]) =>
        of.flatMap(({ page }) => (page === null ? [] : [page]));
      return {
        scans: numbers(units.filter(({ label }) => label?.scan || label?.pending)),
        done: numbers(pictured.filter((unit) => isCurrent(unit) || isCited(unit.page ?? 0))),
      };
    },

    /** The live Passages of a Document's own text, in order: `units` are its Units as read now. */
    ownPassages(documentId: string, units: readonly UnitText[]): { text: string }[] {
      const pictured = new Map(units.filter(hasPictureText).map((unit) => [unit.page, unit]));
      return db
        .all<{ text: string; page_from: number | null; page_to: number | null }>(
          `SELECT text, page_from, page_to FROM passages
           WHERE document_id = ? AND deleted_at IS NULL ORDER BY position`,
          [documentId],
        )
        .filter(
          ({ text, page_from: pageFrom, page_to: pageTo }) =>
            !isOfPictures({ text, pageFrom, pageTo }, pictured.get(pageFrom)),
        );
    },

    /** Whether a Document still is the version read, and can be used. */
    isCurrent: ({ id, content_hash }: PicturedDocument): boolean =>
      db.get(
        `SELECT 1 FROM documents
         WHERE id = ? AND content_hash = ? AND deleted_at IS NULL AND status ${inList}`,
        [id, content_hash, JSON.stringify([...USABLE_STATUSES])],
      ) !== undefined,

    /** The own text of a Unit as it stands; null where the version has no such Unit any more. */
    ownTextOf(document: PicturedDocument, page: number): string | null {
      const row = rowOf(document, page);
      return row ? ownPart(unitOf(row)).text : null;
    },

    /**
     * Stores what was read on a Unit's pictures. False when the Document went, is another version,
     * or is being read again, which stores nothing.
     */
    store(document: PicturedDocument, page: number, pictures: readonly PictureWords[]): boolean {
      const stored = () => {
        const row = rowOf(document, page);
        const { id, content_hash } = document;
        if (!row) return false;
        const at = now();
        const earlier = unitOf(row);
        if (hasPictureText(earlier)) dropPassages(id, earlier, at);
        const unit = withPictures(earlier, pictures);
        // In place: its own text was read when it was, which a check of the file goes by.
        db.run(
          `UPDATE document_pages SET text = ?, label = ?, anchors = ?, updated_at = ? WHERE id = ?`,
          [
            unit.text,
            JSON.stringify(unit.label),
            unit.anchors ? JSON.stringify(unit.anchors) : null,
            at,
            row.id,
          ],
        );
        if (unit.text !== earlier.text)
          db.run("UPDATE documents SET updated_at = ? WHERE id = ?", [at, id]);
        const last = db.get<{ position: number | null }>(
          "SELECT MAX(position) AS position FROM passages WHERE document_id = ? AND deleted_at IS NULL",
          [id],
        );
        insertPassages(id, content_hash, picturePassages(unit, (last?.position ?? -1) + 1));
        return true;
      };
      return db.background(() => db.transaction(stored));
    },

    /**
     * A version read again, with what was read on its pictures: a read has only the file's own text.
     * Pictures whose Unit is gone, or may be another now, are left to be read again. Run in the
     * transaction that stores the read.
     */
    keep(document: { id: string; content_hash: string }, result: Read): Read {
      if (result.outcome !== "ready") return result;
      const { id } = document;
      const { contentHash } = result;
      const pictured = unitsOf(id, contentHash).filter(hasPictureText);
      let left = pictured.length;
      let position = result.passages.length;
      const passages: ProcessedPassage[] = [];
      const units = new Map(pictured.map((unit) => [unit.page, unit]));
      const pages = result.pages.map((read) => {
        const stored = units.get(read.page);
        if (!stored || read.label?.scan || read.label?.pending) return read;
        // A section's number is its place among the others, which another way of reading changes.
        if (read.kind === "section" && ownPart(stored).text !== read.text) return read;
        left--;
        const unit = withPictures(read, picturesOf(stored));
        const added = picturePassages(unit, position);
        position += added.length;
        passages.push(...added);
        return unit;
      });
      if (left > 0 || document.content_hash !== contentHash)
        db.run("UPDATE documents SET pictures_read = NULL WHERE id = ?", [id]);
      if (left === pictured.length) return result;
      return { ...result, pages, passages: [...result.passages, ...passages] };
    },
  };
}

export type PictureStore = ReturnType<typeof createPictureStore>;

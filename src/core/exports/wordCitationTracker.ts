/**
 * The records one Word export of a Note keeps of the Citation marks it writes (#109): each mark's
 * Citations and the sentences it was saved on, and which marks the file holds.
 *
 * A record stays as long as its Note, whatever is exported later: an older file, opened again,
 * needs its own.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { CitationAttributes } from "../api";
import { readWordDocument } from "../documents/formats/docxImport";
import { openWordPackage, reviewOf } from "../documents/formats/docxPackage";
import type { Logger } from "../logger";
import type { Database } from "../storage";
import { wordCitationPlaces } from "../wordCitationPlaces";
import { citationFileId, citationFileIdOf, withCitationFileId } from "./wordCitationFile";
import {
  canonicalCitationsJson,
  lookupWordCitations,
  normalizeCitationBookmark,
  normalizeWordFootnoteText,
  parseStringList,
  type StoredWordCitationRow,
  type WordCitationMarkAllocator,
} from "./wordCitationMarks";

export interface WordCitationTracker extends WordCitationMarkAllocator {
  lookup(bookmarks: readonly string[]): Map<string, StoredWordCitationRow[]>;
  /** Ensures this Note owns a row for an untouched bookmark kept from its imported Word file. */
  keepExisting(
    bookmark: string,
    expectedText: string,
    citations: readonly CitationAttributes[],
  ): void;
  /**
   * Reads the file written for the sentence each mark stands on, as opening it again will: the
   * Note's own words can read otherwise in Word. Returns the file to save, with the id its record
   * goes by. Never throws: without a reading, the file's Citations come back without their
   * judgements, and nothing is said to be gone from it.
   */
  readBack(data: Uint8Array): Promise<Uint8Array>;
  /**
   * Keeps the records once the file is written, unless the Note is gone for good. Never throws: a
   * refused write is logged, and the file's new marks read as unknown.
   */
  commit(): void;
}

interface MarkRecord {
  expectedText: string;
  citationsJson: string;
  sentences: readonly string[];
}

/**
 * Allocates and reuses `_im_*` bookmarks for one Word export of `mindId`.
 * Reusing existing rows for the same `(expectedText, citationsJson)` keeps
 * repeated exports of an unchanged Note idempotent and avoids table bloat.
 */
export function createWordCitationTracker(
  db: Database,
  mindId: string,
  now: () => string,
  log: Logger,
  reserved: Iterable<string> = [],
): WordCitationTracker {
  const contentKey = (expectedText: string, citationsJson: string) =>
    `${expectedText}\0${citationsJson}`;
  const own = new Map<string, MarkRecord>();
  const byContent = new Map<string, string[]>();
  for (const row of db.all<{
    bookmark: string;
    expected_text: string;
    citations_json: string;
    sentences_json: string;
  }>(
    `SELECT bookmark, expected_text, citations_json, sentences_json FROM word_export_citations
     WHERE mind_id = ? AND deleted_at IS NULL
     ORDER BY created_at ASC, rowid ASC`,
    [mindId],
  )) {
    const key = contentKey(row.expected_text, row.citations_json);
    byContent.set(key, [...(byContent.get(key) ?? []), row.bookmark]);
    own.set(row.bookmark, {
      expectedText: row.expected_text,
      citationsJson: row.citations_json,
      sentences: parseStringList(row.sentences_json),
    });
  }
  const used = new Set<string>();
  for (const name of reserved) used.add(normalizeCitationBookmark(name));
  /** Every mark of the file, with what its record is to say. */
  const written = new Map<string, MarkRecord>();
  let fileMarks: string[] = [];

  const write = (rawBookmark: string, expectedText: string, citationsJson: string) => {
    const bookmark = normalizeCitationBookmark(rawBookmark);
    used.add(bookmark);
    const known = own.get(bookmark);
    written.set(
      bookmark,
      known?.expectedText === expectedText && known.citationsJson === citationsJson
        ? known
        : { expectedText, citationsJson, sentences: [] },
    );
    return bookmark;
  };
  const freshBookmark = (): string => {
    for (;;) {
      const candidate = `_im_${randomBytes(8).toString("hex")}`;
      if (!used.has(candidate)) return candidate;
    }
  };

  /**
   * The marks the file written holds, this Note's or not, each one's sentence added to its record.
   * Only a file with this Note's marks, or that came with an id, is read.
   */
  const marksIn = async (data: Uint8Array): Promise<string[]> => {
    try {
      if (written.size === 0 && (await citationFileIdOf(data)) === null) return [];
      const pkg = await openWordPackage(data);
      const found = wordCitationPlaces(await readWordDocument(pkg, await reviewOf(pkg)));
      const inFile = new Set(found.tracked);
      for (const place of found.places) {
        if (place.bookmark === null) continue;
        inFile.add(place.bookmark);
        const mark = written.get(place.bookmark);
        if (!mark) continue;
        const sentence = place.sentence();
        if (mark.sentences.includes(sentence)) continue;
        written.set(place.bookmark, { ...mark, sentences: [...mark.sentences, sentence] });
      }
      return [...inFile].sort();
    } catch (error) {
      log.error("export.citationSentencesNotRead", {
        mindId,
        marks: written.size,
        error: error instanceof Error ? error.name : "unknown",
      });
      return [];
    }
  };

  return {
    lookup: (bookmarks) => lookupWordCitations(db, bookmarks),
    allocate(rawText, citations) {
      const expectedText = normalizeWordFootnoteText(rawText);
      const citationsJson = canonicalCitationsJson(citations);
      const reusable = byContent
        .get(contentKey(expectedText, citationsJson))
        ?.find((bookmark) => !used.has(bookmark));
      return write(reusable ?? freshBookmark(), expectedText, citationsJson);
    },

    keepExisting(bookmark, text, citations) {
      write(bookmark, normalizeWordFootnoteText(text), canonicalCitationsJson(citations));
    },

    async readBack(data) {
      fileMarks = await marksIn(data);
      try {
        return await withCitationFileId(
          data,
          fileMarks.length > 0 ? citationFileId(fileMarks) : null,
        );
      } catch (error) {
        fileMarks = [];
        log.error("export.citationFileNotNamed", {
          mindId,
          error: error instanceof Error ? error.name : "unknown",
        });
        return data;
      }
    },

    commit() {
      const changed = [...written].filter(([bookmark, record]) => own.get(bookmark) !== record);
      if (written.size === 0 && fileMarks.length === 0) return;
      const at = now();
      try {
        db.transaction(() => {
          if (!db.get("SELECT 1 FROM minds WHERE id = ? AND purged_at IS NULL", [mindId])) return;
          for (const [bookmark, record] of changed) {
            const existing = db.get<{
              expected_text: string;
              citations_json: string;
              sentences_json: string;
            }>(
              `SELECT expected_text, citations_json, sentences_json FROM word_export_citations
               WHERE mind_id = ? AND bookmark = ? AND deleted_at IS NULL`,
              [mindId, bookmark],
            );
            const sentences =
              existing &&
              existing.expected_text === record.expectedText &&
              existing.citations_json === record.citationsJson
                ? [...new Set([...parseStringList(existing.sentences_json), ...record.sentences])]
                : record.sentences;
            db.run(
              `INSERT INTO word_export_citations
                 (id, mind_id, bookmark, expected_text, citations_json, sentences_json,
                  created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(mind_id, bookmark) DO UPDATE SET
                 expected_text = excluded.expected_text,
                 citations_json = excluded.citations_json,
                 sentences_json = excluded.sentences_json,
                 updated_at = excluded.updated_at,
                 deleted_at = NULL`,
              [
                randomUUID(),
                mindId,
                bookmark,
                record.expectedText,
                record.citationsJson,
                JSON.stringify(sentences),
                at,
                at,
              ],
            );
          }
          if (fileMarks.length === 0) return;
          db.run(
            `INSERT INTO word_export_files
               (id, mind_id, file_id, bookmarks_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(file_id, mind_id) DO NOTHING`,
            [randomUUID(), mindId, citationFileId(fileMarks), JSON.stringify(fileMarks), at, at],
          );
        });
      } catch (error) {
        log.error("export.citationMarksNotSaved", {
          mindId,
          marks: changed.length,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}

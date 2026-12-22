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
import {
  canonicalCitationsJson,
  normalizeCitationBookmark,
  normalizeWordFootnoteText,
  parseStringList,
  type WordCitationMarkAllocator,
} from "./wordCitationMarks";

export interface WordCitationTracker extends WordCitationMarkAllocator {
  /** Ensures this Note owns a row for an untouched bookmark kept from its imported Word file. */
  keepExisting(
    bookmark: string,
    expectedText: string,
    citations: readonly CitationAttributes[],
  ): void;
  /**
   * Reads the file written for the sentence each mark stands on, as opening it again will: the
   * Note's own words can read otherwise in Word. Never throws: without it, the file's Citations
   * come back without their judgements.
   */
  readBack(data: Uint8Array): Promise<void>;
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

  return {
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
      if (written.size === 0) return;
      try {
        const pkg = await openWordPackage(data);
        const found = wordCitationPlaces(await readWordDocument(pkg, await reviewOf(pkg)));
        const inFile = new Set(found.tracked);
        for (const place of found.places) {
          const mark = place.bookmark === null ? undefined : written.get(place.bookmark);
          if (!mark || place.bookmark === null) continue;
          inFile.add(place.bookmark);
          const sentence = place.sentence();
          if (mark.sentences.includes(sentence)) continue;
          written.set(place.bookmark, { ...mark, sentences: [...mark.sentences, sentence] });
        }
        fileMarks = [...inFile].filter((name) => written.has(name)).sort();
      } catch (error) {
        log.error("export.citationSentencesNotRead", {
          mindId,
          marks: written.size,
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    },

    commit() {
      const changed = [...written].filter(([bookmark, record]) => own.get(bookmark) !== record);
      if (written.size === 0) return;
      const at = now();
      try {
        db.transaction(() => {
          if (!db.get("SELECT 1 FROM minds WHERE id = ? AND purged_at IS NULL", [mindId])) return;
          for (const [bookmark, record] of changed) {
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
                JSON.stringify(record.sentences),
                at,
                at,
              ],
            );
          }
          const bookmarks = JSON.stringify(fileMarks);
          if (
            fileMarks.length > 0 &&
            !db.get(
              `SELECT 1 FROM word_export_files
               WHERE mind_id = ? AND bookmarks_json = ? AND deleted_at IS NULL`,
              [mindId, bookmarks],
            )
          ) {
            db.run(
              `INSERT INTO word_export_files (id, mind_id, bookmarks_json, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?)`,
              [randomUUID(), mindId, bookmarks, at, at],
            );
          }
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

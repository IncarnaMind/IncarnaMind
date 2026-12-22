/**
 * Local record of hidden Word bookmarks (`_im_<16 hex>`) written around
 * Citation footnotes and `NOTEREF` fields (#109). The `.docx` carries only the
 * random bookmark name; the Citation's Document, version, location and quote
 * stay here in SQLite and go when the Note they came from is purged for good.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { parseQuotedWordsCheck } from "../../shared/citations";
import { textForWord } from "../../shared/escaping";
import { parseLocation } from "../../shared/locations";
import { isRecord } from "../../shared/record";
import { sorted } from "../../shared/wordFiles";
import type { CitationAttributes, CitationCheck, CitationCheckReason } from "../api";
import type { Logger } from "../logger";
import type { Database } from "../storage";
import { bookmarked, type WordIds } from "./wordml";

export const CITATION_BOOKMARK_RE = /^_im_[0-9a-f]{16}$/i;

export const isCitationBookmark = (name: string): boolean => CITATION_BOOKMARK_RE.test(name);

export const normalizeCitationBookmark = (name: string): string => name.toLowerCase();

/** Exact footnote text as Word holds it, line endings and outer spaces normalized; inner edits still differ. */
export const normalizeWordFootnoteText = (text: string): string =>
  textForWord(text).replace(/\r\n?/g, "\n").trim();

const CHECKS: ReadonlySet<string> = new Set<CitationCheck>([
  "checking",
  "found",
  "not-found",
  "cant-check",
  "not-checked",
  "unsupported",
  "contradicted",
]);

const SKIP_STORED_KEYS = new Set(["id"]);

/** Canonical JSON of a mark's Citations so identical re-exports reuse the same bookmark id. */
export function canonicalCitationsJson(citations: readonly CitationAttributes[]): string {
  return JSON.stringify(citations.map((citation) => sorted(citation, SKIP_STORED_KEYS)));
}

const optString = (value: unknown): string | null => (typeof value === "string" ? value : null);
const optNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const optStringList = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item): item is string => typeof item === "string")
    ? value
    : undefined;

/** Reads stored `citations_json` back into valid `CitationAttributes[]`, dropping malformed rows. */
export function parseStoredCitations(json: string): CitationAttributes[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: CitationAttributes[] = [];
  for (const item of raw) {
    if (!isRecord(item)) return null;
    const check =
      typeof item.check === "string" && CHECKS.has(item.check)
        ? (item.check as CitationCheck)
        : "found";
    const checkReason =
      typeof item.checkReason === "string" ? (item.checkReason as CitationCheckReason) : null;
    const unsure = optStringList(item.unsure);
    const verdictDocuments = optStringList(item.verdictDocuments);
    const quotedWords = parseQuotedWordsCheck(item.quotedWords);
    out.push({
      passageId: optString(item.passageId),
      documentId: optString(item.documentId),
      documentName: optString(item.documentName),
      contentHash: optString(item.contentHash),
      pageFrom: optNumber(item.pageFrom),
      pageTo: optNumber(item.pageTo),
      location: parseLocation(item.location),
      quote: optString(item.quote),
      check,
      checkReason,
      ...(typeof item.yourNoteAt === "string" && { yourNoteAt: item.yourNoteAt }),
      ...(unsure && unsure.length > 0 && { unsure }),
      ...(item.pageChecked === true && { pageChecked: true }),
      ...(typeof item.verdict === "string" && { verdict: item.verdict }),
      ...(verdictDocuments && verdictDocuments.length > 0 && { verdictDocuments }),
      ...(quotedWords && { quotedWords }),
      ...(typeof item.keptOver === "string" && { keptOver: item.keptOver }),
      ...(item.foundByCheck === true && { foundByCheck: true }),
    });
  }
  return out;
}

export interface StoredWordCitationRow {
  bookmark: string;
  expectedText: string;
  citations: CitationAttributes[];
}

/** Looks up known `_im_*` bookmarks across all live Notes. */
export function lookupWordCitations(
  db: Database,
  bookmarks: readonly string[],
): Map<string, StoredWordCitationRow> {
  const unique = [...new Set(bookmarks.map(normalizeCitationBookmark))];
  const found = new Map<string, StoredWordCitationRow>();
  if (unique.length === 0) return found;
  const rows = db.all<{ bookmark: string; expected_text: string; citations_json: string }>(
    `SELECT bookmark, expected_text, citations_json FROM word_export_citations
     WHERE bookmark IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
     ORDER BY updated_at DESC, rowid DESC`,
    [JSON.stringify(unique)],
  );
  for (const row of rows) {
    if (found.has(row.bookmark)) continue;
    const citations = parseStoredCitations(row.citations_json);
    if (!citations) continue;
    found.set(row.bookmark, {
      bookmark: row.bookmark,
      expectedText: row.expected_text,
      citations,
    });
  }
  return found;
}

export interface WordCitationMarkAllocator {
  /** Reuses an existing bookmark for this Note when available, or allocates a fresh `_im_<16 hex>`. */
  allocate(expectedText: string, citations: readonly CitationAttributes[]): string;
}

export interface WordCitationTracker extends WordCitationMarkAllocator {
  /** Ensures this Note owns a row for an untouched bookmark kept from its imported Word file. */
  keepExisting(
    bookmark: string,
    expectedText: string,
    citations: readonly CitationAttributes[],
  ): void;
  /**
   * Persists any newly allocated or adopted rows once the file is written, unless the Note is gone
   * for good. Never throws: a refused write is logged, and the file's new marks read as unknown.
   */
  commit(): void;
}

/** Plain footnote text matching what `docxImport` reads back from a `<w:footnote>` element. */
export function footnoteExpectedText(
  text: string,
  unverified: boolean,
  unverifiedLabel: string,
  checked?: readonly string[],
): string {
  const base = unverified ? `${text} ${unverifiedLabel}` : text;
  return checked && checked.length > 0 ? `${base}\n${checked.join("\n")}` : base;
}

/** Wraps a footnote mark or `NOTEREF` field in its hidden `_im_*` bookmark when tracking is active. */
export function wrapCitationMark(
  xml: string,
  expectedText: string,
  citations: readonly CitationAttributes[],
  marks: WordCitationMarkAllocator | undefined,
  ids: WordIds,
): string {
  if (!marks || citations.length === 0) return xml;
  return bookmarked(ids.take("annotation"), marks.allocate(expectedText, citations), xml);
}

interface PendingRow {
  bookmark: string;
  expectedText: string;
  citationsJson: string;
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
  const existingRows = db.all<{ bookmark: string; expected_text: string; citations_json: string }>(
    `SELECT bookmark, expected_text, citations_json FROM word_export_citations
     WHERE mind_id = ? AND deleted_at IS NULL
     ORDER BY created_at ASC, rowid ASC`,
    [mindId],
  );
  const byContent = new Map<string, string[]>();
  const ownByBookmark = new Map<string, { expectedText: string; citationsJson: string }>();
  for (const row of existingRows) {
    const key = `${row.expected_text}\0${row.citations_json}`;
    const list = byContent.get(key) ?? [];
    list.push(row.bookmark);
    byContent.set(key, list);
    ownByBookmark.set(row.bookmark, {
      expectedText: row.expected_text,
      citationsJson: row.citations_json,
    });
  }
  const used = new Set<string>();
  for (const name of reserved) used.add(name.toLowerCase());
  const pending = new Map<string, PendingRow>();

  const freshBookmark = (): string => {
    for (;;) {
      const candidate = `_im_${randomBytes(8).toString("hex")}`;
      if (used.has(candidate)) continue;
      used.add(candidate);
      return candidate;
    }
  };

  return {
    allocate(rawText, citations) {
      const expectedText = normalizeWordFootnoteText(rawText);
      const citationsJson = canonicalCitationsJson(citations);
      const key = `${expectedText}\0${citationsJson}`;
      const reusable = byContent.get(key)?.find((bookmark) => !used.has(bookmark));
      if (reusable) {
        used.add(reusable);
        return reusable;
      }
      const bookmark = freshBookmark();
      pending.set(bookmark, { bookmark, expectedText, citationsJson });
      return bookmark;
    },

    keepExisting(rawBookmark, rawText, citations) {
      const bookmark = normalizeCitationBookmark(rawBookmark);
      used.add(bookmark);
      const expectedText = normalizeWordFootnoteText(rawText);
      const citationsJson = canonicalCitationsJson(citations);
      const own = ownByBookmark.get(bookmark);
      if (own && own.expectedText === expectedText && own.citationsJson === citationsJson) return;
      pending.set(bookmark, { bookmark, expectedText, citationsJson });
    },

    commit() {
      if (pending.size === 0) return;
      const at = now();
      try {
        db.transaction(() => {
          if (!db.get("SELECT 1 FROM minds WHERE id = ? AND purged_at IS NULL", [mindId])) return;
          for (const row of pending.values()) {
            db.run(
              `INSERT INTO word_export_citations
                 (id, mind_id, bookmark, expected_text, citations_json, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(mind_id, bookmark) DO UPDATE SET
                 expected_text = excluded.expected_text,
                 citations_json = excluded.citations_json,
                 updated_at = excluded.updated_at,
                 deleted_at = NULL`,
              [randomUUID(), mindId, row.bookmark, row.expectedText, row.citationsJson, at, at],
            );
          }
        });
      } catch (error) {
        log.error("export.citationMarksNotSaved", {
          mindId,
          marks: pending.size,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}

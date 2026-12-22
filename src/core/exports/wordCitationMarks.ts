/**
 * Local record of hidden Word bookmarks (`_im_<16 hex>`) written around
 * Citation footnotes and `NOTEREF` fields (#109). The `.docx` carries only the
 * random bookmark name; the Citation's Document, version, location and quote
 * stay here in SQLite and go when the Note they came from is purged for good.
 */
import { parseQuotedWordsCheck } from "../../shared/citations";
import { textForWord } from "../../shared/escaping";
import { parseLocation } from "../../shared/locations";
import { isRecord } from "../../shared/record";
import { sorted } from "../../shared/wordFiles";
import type { CitationAttributes, CitationCheck, CitationCheckReason } from "../api";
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
  /** The sentences the mark was saved on, as `WordCitationPlace.sentence` gives them. */
  sentences: readonly string[];
}

/** A stored JSON list of strings; empty for one that isn't. */
export function parseStringList(json: string): string[] {
  try {
    return optStringList(JSON.parse(json)) ?? [];
  } catch {
    return [];
  }
}

/**
 * The records of these `_im_*` bookmarks, newest first: a mark kept in a file two Notes were made
 * from has one of each. A Note in Recently deleted still brings its file's Citations back, as it
 * can come back itself; its records go when it is deleted for good.
 */
export function lookupWordCitations(
  db: Database,
  bookmarks: readonly string[],
): Map<string, StoredWordCitationRow[]> {
  const unique = [...new Set(bookmarks.map(normalizeCitationBookmark))];
  const found = new Map<string, StoredWordCitationRow[]>();
  if (unique.length === 0) return found;
  const rows = db.all<{
    bookmark: string;
    expected_text: string;
    citations_json: string;
    sentences_json: string;
  }>(
    `SELECT bookmark, expected_text, citations_json, sentences_json FROM word_export_citations
     WHERE bookmark IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
     ORDER BY updated_at DESC, rowid DESC`,
    [JSON.stringify(unique)],
  );
  for (const row of rows) {
    const citations = parseStoredCitations(row.citations_json);
    if (!citations) continue;
    const known = found.get(row.bookmark) ?? [];
    known.push({
      bookmark: row.bookmark,
      expectedText: row.expected_text,
      citations,
      sentences: parseStringList(row.sentences_json),
    });
    found.set(row.bookmark, known);
  }
  return found;
}

/**
 * The marks the saved file held that aren't among `present`, those it holds now. Which save a file
 * is isn't written in it, so it is taken to be the one with the fewest others: never more are said
 * to be gone than are.
 */
export function marksGoneFromFile(db: Database, present: readonly string[]): string[] {
  if (present.length === 0) return [];
  const files = db.all<{ bookmarks_json: string }>(
    `SELECT bookmarks_json FROM word_export_files
     WHERE deleted_at IS NULL AND mind_id IN (
       SELECT mind_id FROM word_export_citations
       WHERE bookmark IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL)`,
    [JSON.stringify(present)],
  );
  let fewest: string[] | null = null;
  for (const file of files) {
    const saved = new Set(parseStringList(file.bookmarks_json));
    if (!present.every((name) => saved.has(name))) continue;
    for (const name of present) saved.delete(name);
    if (fewest === null || saved.size < fewest.length) fewest = [...saved];
  }
  return fewest ?? [];
}

export interface WordCitationMarkAllocator {
  /** Reuses an existing bookmark for this Note when available, or allocates a fresh `_im_<16 hex>`. */
  allocate(expectedText: string, citations: readonly CitationAttributes[]): string;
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

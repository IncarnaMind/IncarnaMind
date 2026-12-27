/** The cited quotes of a Document read again from the same bytes (#5198): see `../../shared/restated`. */
import { randomUUID } from "node:crypto";
import { parseLocation } from "../../shared/locations";
import {
  placeKey,
  type RestatedPlace,
  type RestatedQuote,
  restatedOf,
} from "../../shared/restated";
import type { CitationLocation } from "../api";
import type { Database } from "../storage";
import { quotesHidden } from "./hiddenWords";
import type { PageText } from "./passages";
import { restate } from "./restate";
import type { Readings } from "./restatePlace";

export interface RestatedHooks {
  /** Every quote kept of a Document, to follow when its file is read again. None if not given. */
  citedQuotes?: (documentId: string) => RestatedPlace[];
  /** Quotes that stand elsewhere, or read otherwise, in a new reading of the same bytes (#5198). */
  quotesRestated?: (
    version: { documentId: string; contentHash: string },
    pages: readonly PageText[],
    restated: readonly RestatedQuote[],
  ) => void;
}

interface Row {
  document_id: string;
  quote: string;
  page_from: number | null;
  page_to: number | null;
  location: string | null;
  now_quote: string;
  now_page_from: number | null;
  now_page_to: number | null;
  now_location: string | null;
  left_out: number;
  reworded_at: string | null;
}

const locationIn = (stored: string | null) =>
  stored === null ? null : parseLocation(JSON.parse(stored));

const toQuote = (row: Row): RestatedQuote => ({
  quote: row.quote,
  pageFrom: row.page_from,
  pageTo: row.page_to,
  location: locationIn(row.location),
  now: {
    quote: row.now_quote,
    pageFrom: row.now_page_from,
    pageTo: row.now_page_to,
    location: locationIn(row.now_location),
  },
  ...(row.left_out === 1 && { leftOut: true as const }),
  ...(row.reworded_at !== null && { rewordedAt: row.reworded_at }),
});

const COLUMNS = `r.document_id, r.quote, r.page_from, r.page_to, r.location, r.now_quote,
  r.now_page_from, r.now_page_to, r.now_location, r.left_out, r.reworded_at`;

/** Of each live Document's version now; `documentId`: that one's only. */
export function restatedQuotes(
  db: Database,
  documentId: string | null = null,
): Map<string, RestatedQuote[]> {
  const found = new Map<string, RestatedQuote[]>();
  for (const row of db.all<Row>(
    `SELECT ${COLUMNS}
     FROM restated_quotes r
     JOIN documents d ON d.id = r.document_id AND d.content_hash = r.content_hash
     WHERE r.deleted_at IS NULL AND d.deleted_at IS NULL${documentId === null ? "" : " AND r.document_id = ?"}
     ORDER BY r.created_at, r.rowid`,
    documentId === null ? [] : [documentId],
  ))
    found.set(row.document_id, [...(found.get(row.document_id) ?? []), toQuote(row)]);
  return found;
}

/** Of one version, the current one or not. */
export function restatedQuotesOf(
  db: Database,
  documentId: string,
  contentHash: string,
): RestatedQuote[] {
  return db
    .all<Row>(
      `SELECT ${COLUMNS} FROM restated_quotes r
       WHERE r.document_id = ? AND r.content_hash = ? AND r.deleted_at IS NULL
       ORDER BY r.created_at, r.rowid`,
      [documentId, contentHash],
    )
    .map(toQuote);
}

const unit = (page: number | null) => (page === null ? null : BigInt(page));

/** A row can move inside its Unit: a CSV's rows are counted anew. */
const otherRows = (one: CitationLocation | null, other: CitationLocation | null): boolean =>
  one?.kind === "rows" &&
  other?.kind === "rows" &&
  (one.from !== other.from || one.to !== other.to);

/**
 * Keeps, for each quote cited of a Document's version, its place in `now`, the new reading of the
 * same bytes, where that isn't the one it was cited at. Returns those kept. Run in a transaction.
 */
export function restateQuotes(
  db: Database,
  version: { documentId: string; contentHash: string },
  now: readonly PageText[],
  cited: readonly RestatedPlace[],
  at: string,
  hidden: readonly string[] = [],
): RestatedQuote[] {
  const was = db
    .all<{
      page: number | null;
      text: string;
      kind: string;
      label: string | null;
      anchors: string | null;
    }>(
      `SELECT page, text, kind, label, anchors FROM document_pages
       WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL ORDER BY page`,
      [version.documentId, version.contentHash],
    )
    .map(
      (row): PageText => ({
        page: row.page,
        text: row.text,
        kind: row.kind as PageText["kind"],
        label: row.label === null ? null : JSON.parse(row.label),
        anchors: row.anchors === null ? null : JSON.parse(row.anchors),
      }),
    );
  const readings: Readings = { was, now };
  const earlier = restatedQuotesOf(db, version.documentId, version.contentHash);
  const seen = new Set<string>();
  const kept: RestatedQuote[] = [];
  for (const each of [...earlier, ...cited]) {
    const { quote, pageFrom, pageTo, location } = each;
    const key = placeKey(each);
    if (seen.has(key)) continue;
    seen.add(key);
    const before = restatedOf(earlier, each);
    const from = before?.now ?? each;
    const read = restate(readings, from);
    // Read without the words its file hides, it would stand as if it never rested on them.
    const rests = (read?.reworded || read?.leftOut) && quotesHidden(from.quote, hidden);
    const found = rests ? null : read;
    if (!found) {
      if (before) kept.push(before);
      continue;
    }
    const inPlace =
      !found.leftOut &&
      !found.reworded &&
      found.now.quote === quote &&
      found.now.pageFrom === pageFrom &&
      found.now.pageTo === pageTo &&
      !otherRows(location, found.now.location);
    if (inPlace && !before) continue;
    const rewordedAt = found.reworded ? at : before?.rewordedAt;
    kept.push({
      quote,
      pageFrom,
      pageTo,
      location,
      now: found.now,
      ...(found.leftOut && { leftOut: true }),
      ...(rewordedAt && { rewordedAt }),
    });
  }
  db.run(
    `UPDATE restated_quotes SET deleted_at = ?, updated_at = ?
     WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL`,
    [at, at, version.documentId, version.contentHash],
  );
  for (const each of kept) {
    db.run(
      `INSERT INTO restated_quotes (id, document_id, content_hash, quote, page_from, page_to,
         location, now_quote, now_page_from, now_page_to, now_location, left_out, reworded_at,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        version.documentId,
        version.contentHash,
        each.quote,
        unit(each.pageFrom),
        unit(each.pageTo),
        each.location ? JSON.stringify(each.location) : null,
        each.now.quote,
        unit(each.now.pageFrom),
        unit(each.now.pageTo),
        each.now.location ? JSON.stringify(each.now.location) : null,
        each.leftOut ? 1 : 0,
        each.rewordedAt ?? null,
        at,
        at,
      ],
    );
  }
  return kept;
}

/** Restates every cited quote of a Document's version and notifies `hooks.quotesRestated`. */
export function restateAllQuotes(
  db: Database,
  version: { documentId: string; contentHash: string },
  now: readonly PageText[],
  hooks: RestatedHooks,
  at: string,
  hidden: readonly string[] = [],
): void {
  const cited = hooks.citedQuotes?.(version.documentId) ?? [];
  const restated = restateQuotes(db, version, now, cited, at, hidden);
  if (restated.length > 0) hooks.quotesRestated?.(version, now, restated);
}

const TABLE_LABEL_KINDS = new Set(["docx", "pdf", "pptx"]);

/**
 * Re-checks cited quotes when a same-bytes re-read kept Passages unchanged but changed stored table
 * labels (`document_pages.label.tables`), so checks resting on those tables are offered for
 * rechecking without touching unrelated Documents. Run in a transaction before `deletePages`.
 */
export function restateChangedTables(
  db: Database,
  row: { id: string; kind: string },
  result: { contentHash: string; pages: readonly PageText[]; parts: unknown },
  hooks: RestatedHooks,
  at: string,
  hidden: readonly string[] = [],
): void {
  if (!hooks.citedQuotes || !TABLE_LABEL_KINDS.has(row.kind)) return;
  const version = { documentId: row.id, contentHash: result.contentHash };
  const now = result.pages;
  const stored = db.all<{ page: number | null; label: string | null }>(
    `SELECT page, label FROM document_pages
     WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL ORDER BY page`,
    [version.documentId, version.contentHash],
  );
  const tablesOf = (label: PageText["label"] | null | undefined) =>
    JSON.stringify(label?.tables ?? null);
  const differs =
    stored.length !== now.length ||
    stored.some((row, index) => {
      const was = row.label === null ? null : (JSON.parse(row.label) as PageText["label"]);
      return row.page !== now[index]?.page || tablesOf(was) !== tablesOf(now[index]?.label);
    });
  if (!differs) return;
  restateAllQuotes(db, version, now, hooks, at, hidden);
}

/** Forgets the quotes of versions whose text is no longer kept: they hold a file's words. */
export function forgetRestatedQuotes(db: Database): void {
  db.run(
    `DELETE FROM restated_quotes WHERE NOT EXISTS (
       SELECT 1 FROM document_pages p WHERE p.document_id = restated_quotes.document_id
         AND p.content_hash = restated_quotes.content_hash)`,
  );
}

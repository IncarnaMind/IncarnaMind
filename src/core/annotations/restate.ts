import { type RestatedPlace, type RestatedQuote, restatedOf } from "../../shared/restated";
import { joinUnits } from "../../shared/unitQuotes";
import type { AnnotationAnchor, SelectedPart } from "../api";
import { keywordText } from "../documents/keywords";
import type { PageText } from "../documents/passages";
import { quoteNear } from "../documents/restatePlace";
import { citedStretch } from "../documents/restateRows";
import type { Database } from "../storage";

const wordsOf = (quote: string, note: string | null) =>
  keywordText(note === null || note === "" ? quote : `${quote}\n${note}`);

/** Writes an annotation's keyword row again. */
export function indexAnnotation(
  db: Database,
  seq: number,
  quote: string,
  note: string | null,
): void {
  db.run("DELETE FROM annotation_text_fts WHERE rowid = ?", [BigInt(seq)]);
  const words = wordsOf(quote, note);
  if (words !== "")
    db.run("INSERT INTO annotation_text_fts (rowid, text) VALUES (?, ?)", [BigInt(seq), words]);
}

/** How many characters on either side tell the same words in two places apart, as the viewer keeps. */
const AROUND = 80;

function partsAt(pages: readonly PageText[], place: RestatedPlace): SelectedPart[] {
  const units = pages.filter(
    ({ page }) =>
      place.pageFrom === null ||
      (page !== null && page >= place.pageFrom && page <= (place.pageTo ?? place.pageFrom)),
  );
  const { text: whole, starts } = joinUnits(units);
  const ranges = quoteNear(units, place.quote, citedStretch(units, place)) ?? [];
  const parts: SelectedPart[] = ranges.flatMap((range) =>
    units.flatMap((unit, index) => {
      const at = starts[index] ?? 0;
      const text = unit.text.slice(Math.max(0, range.start - at), Math.max(0, range.end - at));
      return text === "" ? [] : [{ unit: unit.page, text }];
    }),
  );
  const [first, last] = [parts[0], parts.at(-1)];
  if (!first || !last) return [];
  const start = ranges[0]?.start ?? 0;
  const end = ranges.at(-1)?.end ?? 0;
  first.before = whole.slice(Math.max(0, start - AROUND), start);
  last.after = whole.slice(end, end + AROUND);
  return parts;
}

const unitOf = (page: number | null) => (page === null ? null : BigInt(page));

/**
 * Moves the highlights of a version to where their words stand, and to how they read, in a new
 * reading of the same file (#5198). Returns whether there were any. Run in a transaction.
 */
export function restateAnnotations(
  db: Database,
  version: { documentId: string; contentHash: string },
  pages: readonly PageText[],
  restated: readonly RestatedQuote[],
  at: string,
): boolean {
  const rows = db.all<{
    seq: number;
    source: string;
    missing: number;
    quote: string;
    note: string | null;
    page_from: number | null;
    page_to: number | null;
    location: string | null;
    anchor: string | null;
    deleted_at: string | null;
  }>(
    // A deleted one too: it can be brought back.
    `SELECT seq, source, missing, quote, note, page_from, page_to, location, anchor, deleted_at
     FROM document_annotations WHERE document_id = ? AND content_hash = ?`,
    [version.documentId, version.contentHash],
  );
  let moved = false;
  for (const row of rows) {
    const location = row.location === null ? null : JSON.parse(row.location);
    const found = restatedOf(restated, {
      quote: row.quote,
      pageFrom: row.page_from,
      pageTo: row.page_to,
      location,
    });
    if (!found || found.leftOut) {
      if (found?.leftOut && row.missing === 0) {
        db.run(
          `UPDATE document_annotations
             SET passage_id = NULL, check_state = 'not-found', check_reason = 'quote-not-on-pages',
               missing = 1, updated_at = ?
           WHERE seq = ?`,
          [at, BigInt(row.seq)],
        );
        moved = true;
      } else if (row.missing !== 0 && row.source === "user") {
        // Re-check on next read so a highlight comes back if this newer reading has its words again.
        db.run(
          "UPDATE document_annotations SET content_hash = NULL, updated_at = ? WHERE seq = ?",
          [at, BigInt(row.seq)],
        );
        moved = true;
      } else if (
        row.missing === 0 &&
        row.source === "user" &&
        row.anchor !== null &&
        row.quote !== ""
      ) {
        const anchor = JSON.parse(row.anchor) as AnnotationAnchor;
        const oldBefore = anchor.parts[0]?.before ?? "";
        const oldAfter = anchor.parts.at(-1)?.after ?? "";
        if (anchor.parts.length > 0 && (oldBefore !== "" || oldAfter !== "")) {
          const whole = joinUnits(
            pages.filter(
              ({ page }) =>
                row.page_from === null ||
                (page !== null && page >= row.page_from && page <= (row.page_to ?? row.page_from)),
            ),
          ).text;
          if (
            (oldBefore !== "" && !whole.includes(oldBefore)) ||
            (oldAfter !== "" && !whole.includes(oldAfter))
          ) {
            const parts = partsAt(pages, {
              quote: row.quote,
              pageFrom: row.page_from,
              pageTo: row.page_to,
              location,
            });
            if (parts.length > 0) {
              db.run("UPDATE document_annotations SET anchor = ?, updated_at = ? WHERE seq = ?", [
                JSON.stringify({ ...anchor, parts }),
                at,
                BigInt(row.seq),
              ]);
              moved = true;
            }
          }
        }
      }
      continue;
    }
    const { now } = found;
    const anchor = row.anchor === null ? null : (JSON.parse(row.anchor) as AnnotationAnchor);
    const parts = partsAt(pages, now);
    db.run(
      `UPDATE document_annotations SET quote = ?, page_from = ?, page_to = ?, location = ?,
         anchor = ?, updated_at = ? WHERE seq = ?`,
      [
        now.quote,
        unitOf(now.pageFrom),
        unitOf(now.pageTo),
        now.location
          ? JSON.stringify({ ...now.location, ...(location?.area && { area: location.area }) })
          : row.location,
        anchor && parts.length > 0
          ? JSON.stringify({
              ...anchor,
              parts,
              ...(typeof anchor.unit === "number" && now.pageFrom !== null
                ? { unit: now.pageFrom }
                : {}),
            })
          : row.anchor,
        at,
        BigInt(row.seq),
      ],
    );
    if (now.quote !== row.quote && row.deleted_at === null)
      indexAnnotation(db, row.seq, now.quote, row.note);
    moved = true;
  }
  return moved;
}

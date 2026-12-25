import { joinUnits, quoteInUnits } from "../../shared/locations";
import { type RestatedPlace, type RestatedQuote, restatedOf } from "../../shared/restated";
import type { AnnotationAnchor, SelectedPart } from "../api";
import { keywordText } from "../documents/keywords";
import type { PageText } from "../documents/passages";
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

function partsAt(pages: readonly PageText[], place: RestatedPlace): SelectedPart[] {
  const units = pages.filter(
    ({ page }) =>
      place.pageFrom === null ||
      (page !== null && page >= place.pageFrom && page <= (place.pageTo ?? place.pageFrom)),
  );
  const { starts } = joinUnits(units);
  return (quoteInUnits(units, place.quote) ?? []).flatMap((range) =>
    units.flatMap((unit, index) => {
      const at = starts[index] ?? 0;
      const text = unit.text.slice(Math.max(0, range.start - at), Math.max(0, range.end - at));
      return text === "" ? [] : [{ unit: unit.page, text }];
    }),
  );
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
    quote: string;
    note: string | null;
    page_from: number | null;
    page_to: number | null;
    location: string | null;
    anchor: string | null;
    deleted_at: string | null;
  }>(
    // A deleted one too: it can be brought back.
    `SELECT seq, quote, note, page_from, page_to, location, anchor, deleted_at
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
    if (!found || found.leftOut) continue;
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

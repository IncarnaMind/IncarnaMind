import type { AnnotationAnchor, CitationCheck, CitationCheckReason } from "../api";
import type { Database } from "../storage";
import type { AnnotationCiter } from "./index";
import { indexAnnotation } from "./restate";

export interface ReanchorRow {
  id: string;
  quote: string;
  note: string | null;
  page_from: number | null;
  page_to: number | null;
  location: string | null;
  anchor: string | null;
}

const located = (check: CitationCheck, reason: CitationCheckReason | null) =>
  check === "found" || (check === "cant-check" && reason === "unsure-word");

/**
 * Finds each of a Document's User annotations again in a version its quote wasn't placed in,
 * updating moved anchors while preserving unfound anchors so they recover if their words return.
 */
export function reanchorDocumentAnnotations(
  db: Database,
  documentId: string,
  current: string,
  rows: readonly ReanchorRow[],
  at: string,
  citer: AnnotationCiter,
  parseAnchor: (json: string | null, id: string) => AnnotationAnchor | null,
): void {
  const parsed = rows.map((row) => ({ row, anchor: parseAnchor(row.anchor, row.id) }));
  const valid = parsed.filter(
    (each): each is { row: ReanchorRow; anchor: AnnotationAnchor } => each.anchor !== null,
  );
  const reanchored =
    citer.reanchor && valid.length > 0
      ? citer.reanchor(
          documentId,
          current,
          valid.map(({ anchor, row }) => ({ anchor, quote: row.quote })),
        )
      : null;
  const byId = new Map(valid.map(({ row }, index) => [row.id, reanchored?.[index]]));
  db.transaction(() => {
    for (const { row, anchor } of parsed) {
      if (!anchor) {
        db.run(
          `UPDATE document_annotations
             SET content_hash = ?, passage_id = NULL, missing = 1, updated_at = ?
           WHERE id = ?`,
          [current, at, row.id],
        );
        continue;
      }
      const cited = byId.get(row.id) ?? citer.cite(documentId, anchor);
      const found = located(cited.check, cited.checkReason);
      const follow = found || anchor.area !== undefined;
      const quote = follow && cited.quote !== "" ? cited.quote : row.quote;
      const nextAnchor =
        found && "anchor" in cited && cited.anchor ? JSON.stringify(cited.anchor) : row.anchor;
      db.run(
        `UPDATE document_annotations
           SET content_hash = ?, passage_id = ?, quote = ?, page_from = ?, page_to = ?,
             location = ?, check_state = ?, check_reason = ?, anchor = ?, missing = ?, updated_at = ?
         WHERE id = ?`,
        [
          current,
          found ? cited.passageId : null,
          quote,
          follow
            ? cited.pageFrom === null
              ? null
              : BigInt(cited.pageFrom)
            : row.page_from === null
              ? null
              : BigInt(row.page_from),
          follow
            ? cited.pageTo === null
              ? null
              : BigInt(cited.pageTo)
            : row.page_to === null
              ? null
              : BigInt(row.page_to),
          follow
            ? cited.location
              ? JSON.stringify({ ...cited.location })
              : row.location
            : row.location,
          follow ? cited.check : "not-found",
          follow ? cited.checkReason : "quote-not-on-pages",
          nextAnchor,
          found ||
          (anchor.area !== undefined && cited.checkReason === "picture" && cited.location !== null)
            ? 0
            : 1,
          at,
          row.id,
        ],
      );
      if (quote !== row.quote) {
        const seq = db.get<{ seq: number }>("SELECT seq FROM document_annotations WHERE id = ?", [
          row.id,
        ])?.seq;
        if (seq !== undefined) indexAnnotation(db, seq, quote, row.note);
      }
    }
  });
}

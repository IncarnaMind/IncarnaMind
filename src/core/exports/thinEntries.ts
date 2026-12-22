import type { SourceDocument } from "../../shared/sources";
import type { CitationFormatRequest, Document, FormattedCitations } from "../api";

export interface ThinEntries {
  format(request: CitationFormatRequest): Promise<FormattedCitations>;
  documents: ReadonlySet<string>;
}

/**
 * The Documents the Saved line counts: those whose entry lacks authors or a date, so its words
 * are what is missing. A record missing only its title is written with the Document's name
 * instead, so it isn't counted (#1910).
 */
export function thinEntries(
  format: (request: CitationFormatRequest) => Promise<FormattedCitations>,
  documents: readonly (SourceDocument & Pick<Document, "reference">)[],
): ThinEntries {
  const counted = new Set<string>();
  const byId = new Map(documents.map((document) => [document.id, document]));
  return {
    documents: counted,
    async format(request) {
      const formatted = await format(request);
      for (const entry of formatted.bibliography) {
        if (!entry.needsDetails || entry.documentId === null) continue;
        const fields = byId.get(entry.documentId)?.reference?.fields;
        if (fields && fields.authors.length > 0 && fields.issued !== "") continue;
        counted.add(entry.documentId);
      }
      return formatted;
    },
  };
}

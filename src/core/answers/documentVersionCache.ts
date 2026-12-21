/**
 * Shared per-version cache of quote-matching options and PDF clause indexes (#1381), built once
 * from a Document version's Units so locating a quote on page 300 never re-reads or re-scans it.
 */
import { indexPdfSections, type PdfSectionIndex } from "../../shared/pdfSections";
import type { TextRange } from "../../shared/quoteMatch";
import type { PageText } from "../documents/passages";

/**
 * Windows over a version's text, each about `windowSize` long and cut after a line break where one
 * is near, each starting at least `overlap` characters before the one before ends.
 */
export function* windowsOf(
  text: string,
  overlap: number,
  windowSize = 40_000,
): Generator<TextRange> {
  const size = Math.max(windowSize, overlap * 2);
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const cut = text.lastIndexOf("\n", end - 1) + 1;
      if (cut > start + overlap) end = cut;
    }
    yield { start, end };
    if (end === text.length) return;
    const next = text.lastIndexOf("\n", end - overlap - 1) + 1;
    start = next > start ? next : end - overlap;
  }
}

interface VersionDocuments {
  pageTexts(
    documentId: string,
    contentHash: string,
    from: number | null,
    to: number | null,
  ): PageText[];
}

interface VersionSource {
  documentId: string;
  contentHash: string;
  documentKind?: string;
}

/** Lazily indexes a PDF version's clauses on first lookup. */
export function lazyPdfSections(units: readonly PageText[]): () => PdfSectionIndex {
  let index: PdfSectionIndex | undefined;
  return () => (index ??= indexPdfSections(units));
}

export function createVersionCache<TMatching>(
  documents: VersionDocuments,
  computeMatching: (units: readonly PageText[]) => TMatching,
  limit = Infinity,
) {
  const matchings = new Map<string, TMatching>();
  const sections = new Map<string, PdfSectionIndex>();

  const keep = (key: string, matching: TMatching): TMatching => {
    matchings.delete(key);
    matchings.set(key, matching);
    if (matchings.size > limit) {
      const oldest = matchings.keys().next().value;
      if (oldest !== undefined) {
        matchings.delete(oldest);
        sections.delete(oldest);
      }
    }
    return matching;
  };

  const load = (source: VersionSource, key: string): TMatching => {
    const all = documents.pageTexts(source.documentId, source.contentHash, null, null);
    if (all.some((unit) => (unit.kind ?? "page") === "page")) {
      sections.set(key, indexPdfSections(all));
    }
    return keep(key, computeMatching(all));
  };

  return {
    keepMatching(documentId: string, contentHash: string, matching: TMatching) {
      keep(`${documentId}\n${contentHash}`, matching);
    },
    matchingFor(source: VersionSource): TMatching {
      const key = `${source.documentId}\n${source.contentHash}`;
      const existing = matchings.get(key);
      return existing ? keep(key, existing) : load(source, key);
    },
    sectionsFor(source: VersionSource): PdfSectionIndex | undefined {
      if (source.documentKind && source.documentKind !== "pdf") return undefined;
      const key = `${source.documentId}\n${source.contentHash}`;
      let index = sections.get(key);
      if (!index) {
        if (!matchings.has(key)) load(source, key);
        else {
          index = indexPdfSections(
            documents.pageTexts(source.documentId, source.contentHash, null, null),
          );
          sections.set(key, index);
        }
        index = sections.get(key);
      }
      return index;
    },
  };
}

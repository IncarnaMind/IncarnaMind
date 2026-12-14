import {
  citedLocation,
  citedName,
  liveDocumentOf,
  shownDocumentName,
} from "../../shared/citations";
import type { Translate } from "../../shared/locations";
import type { CitationAttributes, Document, RecordCiteResult } from "../api";
import type { Language } from "../language";
import type { RecordDocument } from "./read";

const fileNameOf = (path: string) => path.split(/[\\/]/).at(-1) ?? path;

export function documentOf(
  attributes: Partial<CitationAttributes>,
  sources: {
    language: Language;
    documents: readonly Document[];
    t: Translate;
    readQuote(attributes: Partial<CitationAttributes>): string | null;
  },
): RecordDocument {
  const { language, documents, t, readQuote } = sources;
  const found = liveDocumentOf(attributes, documents);
  const live = found && documents.find((each) => each.id === found.id);
  const sha256 = attributes.contentHash ? attributes.contentHash : null;
  return {
    name: citedName(
      {
        ...attributes,
        documentName: shownDocumentName(attributes, documents) || t("export.unnamedDocument"),
      },
      t,
      language,
    ),
    file: live ? (live.web?.address ?? fileNameOf(live.path)) : null,
    deleted: found === undefined,
    size: live && sha256 !== null && live.contentHash === sha256 ? live.size : null,
    sha256,
    location: citedLocation(attributes, t, documents),
    quote: readQuote(attributes),
  };
}

/** A record cite's resolved source is its stable id, never a same-content replacement. */
export function recordCiteDocumentOf(
  cite: RecordCiteResult,
  { documents, t }: { documents: readonly Document[]; t: Translate },
): RecordDocument | null {
  const hasEvidence =
    cite.documentId !== undefined ||
    cite.documentName !== undefined ||
    cite.contentHash !== undefined ||
    cite.location !== undefined ||
    cite.pageFrom !== undefined ||
    cite.passage !== undefined;
  if (!hasEvidence) return null;
  const live = documents.find((each) => each.id === cite.documentId);
  const hasDocument = cite.documentId !== undefined || cite.documentName !== undefined;
  const sha256 = cite.contentHash ?? null;
  return {
    name: live?.name ?? cite.documentName ?? (hasDocument ? t("export.unnamedDocument") : ""),
    file: live ? (live.web?.address ?? fileNameOf(live.path)) : null,
    deleted: cite.documentId !== undefined && live === undefined,
    size: live && sha256 !== null && live.contentHash === sha256 ? live.size : null,
    sha256,
    location: citedLocation(cite, t, documents),
    quote: cite.passage ?? null,
  };
}

import {
  citedLocation,
  citedName,
  liveDocumentOf,
  shownDocumentName,
} from "../../shared/citations";
import type { Translate } from "../../shared/locations";
import { savedPageSource } from "../../shared/webSource";
import type { CitationAttributes, RecordCiteResult } from "../api";
import type { CheckRecordDocument } from "../documents/sideTables";
import type { Language } from "../language";
import type { RecordDocument } from "./read";

const fileNameOf = (path: string) => path.split(/[\\/]/).at(-1) ?? path;

const readsTheSame = (live: CheckRecordDocument | undefined, sha256: string | null) =>
  live && sha256 !== null && live.readAlike?.includes(sha256)
    ? { sha256Now: live.contentHash }
    : {};

/** A file's name where it is kept; a web page's address, with the day the version checked was saved (#5152). */
function whereKept(
  live: CheckRecordDocument | undefined,
  sha256: string | null,
  language: Language,
  t: Translate,
): string | null {
  if (!live) return null;
  if (!live.web) return fileNameOf(live.path);
  const { address, versions } = live.web;
  const saved = versions.find((each) => each.contentHash === sha256);
  return saved
    ? savedPageSource({ address, savedAt: saved.fetchedAt }, language, t, { compact: false })
    : address;
}

export function documentOf(
  attributes: Partial<CitationAttributes>,
  sources: {
    language: Language;
    documents: readonly CheckRecordDocument[];
    t: Translate;
    readQuote(attributes: Partial<CitationAttributes>): string | null;
  },
): RecordDocument {
  const { language, documents, t, readQuote } = sources;
  const live = liveDocumentOf(attributes, documents);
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
    file: whereKept(live, sha256, language, t),
    deleted: live === undefined,
    size: live && sha256 !== null && live.contentHash === sha256 ? live.size : null,
    sha256,
    ...readsTheSame(live, sha256),
    location: citedLocation(attributes, t, documents),
    quote: readQuote(attributes),
  };
}

/** A record cite's resolved source is its stable id, never a same-content replacement. */
export function recordCiteDocumentOf(
  cite: RecordCiteResult,
  {
    language,
    documents,
    t,
  }: { language: Language; documents: readonly CheckRecordDocument[]; t: Translate },
): RecordDocument | null {
  const hasEvidence =
    cite.documentId !== undefined ||
    cite.documentName !== undefined ||
    cite.contentHash !== undefined ||
    cite.location !== undefined ||
    cite.pageFrom !== undefined ||
    cite.passage !== undefined;
  if (!hasEvidence) return null;
  const live = cite.documentId
    ? liveDocumentOf({ documentId: cite.documentId }, documents)
    : undefined;
  const hasDocument = cite.documentId !== undefined || cite.documentName !== undefined;
  const sha256 = cite.contentHash ?? null;
  return {
    name: live?.name ?? cite.documentName ?? (hasDocument ? t("export.unnamedDocument") : ""),
    file: whereKept(live, sha256, language, t),
    deleted: cite.documentId !== undefined && live === undefined,
    size: live && sha256 !== null && live.contentHash === sha256 ? live.size : null,
    sha256,
    ...readsTheSame(live, sha256),
    location: citedLocation(cite, t, documents),
    quote: cite.passage ?? null,
  };
}

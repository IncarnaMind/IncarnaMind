import type { Logger } from "../adapters";
import type {
  Document,
  DocumentFailure,
  DocumentFileStatus,
  DocumentKind,
  DocumentStatus,
  TranscriptSpeakers,
} from "../api";
import { referenceOf } from "../referenceRecords/store";
import { foundSourceOf } from "../sources/store";
import type { Database } from "../storage";
import { tagsOfDocument } from "../tags";
import type { BlockedFile } from "./blockedFiles";
import { isPlaceholderDate } from "./creationDate";
import { fileCreatedAt, parseFileProperties } from "./fileProperties";
import { tooLargeLimit } from "./formats/errors";
import { parseStoredAliases } from "./obsidianVault";
import { readAlikeOf } from "./readAlike";
import { fileSizeLimit } from "./readFreshness";
import { restatedQuotes } from "./restatedQuotes";
import { type DocumentSideTables, loadDocumentSides } from "./sideTables";
import { transcriptVersions } from "./transcriptVersions";
import { webPageInfo } from "./web/store";

/**
 * The limit a "too-large" failure is over, where it is the file's own size: a part, or parts
 * together, over theirs isn't a number the User can see in the file's size.
 */
function tooLargeLimitOf(kind: string, message: string | null): Pick<DocumentFailure, "limit"> {
  const limit = message === null ? null : tooLargeLimit(message);
  return limit !== null && limit === fileSizeLimit(kind as DocumentKind) ? { limit } : {};
}

export interface DocumentMapperRow {
  id: string;
  content_hash: string;
  name: string;
  kind: string;
  size: number;
  page_count: number | null;
  status: string;
  failure_reason: string | null;
  failure_message: string | null;
  unread_parts: string | null;
  read_hidden_sheets: number;
  folder_id: string | null;
  embedding_model: string | null;
  embedding_model_b: string | null;
  path: string;
  linked_folder_id: string | null;
  file_status: string;
  source_kind: string;
  creation_date: string | null;
  title: string | null;
  own_file: string | null;
  converted_from: string | null;
  your_note_mind_id: string | null;
  your_note_at: string | null;
  meeting_mind_id: string | null;
  counted_as_evidence: number;
  not_cited: number;
  cited_by: string | null;
  processing_version: number;
  keywords_version: number;
  file_mtime_ms: number | null;
  file_created_ns: string | null;
  file_properties: string | null;
  saved_from: string | null;
  speakers: string | null;
  text_encoding: string | null;
  vault_root: string | null;
  aliases: string | null;
  created_at: string;
  updated_at: string;
}

/** `Document.counted`: a file IncarnaMind wrote says so in `ownFile` itself. */
export const countedOf = (
  row: Pick<DocumentMapperRow, "own_file" | "counted_as_evidence">,
): Pick<Document, "counted"> =>
  row.own_file === null && row.counted_as_evidence === 1 ? { counted: true } : {};

const fileBlockedOf = (
  row: Pick<DocumentMapperRow, "file_status">,
  blocked: BlockedFile | undefined,
): Pick<Document, "fileBlocked"> =>
  row.file_status === "unavailable" && (blocked?.why === "held" || blocked?.why === "refused")
    ? { fileBlocked: blocked.why }
    : {};

export interface DocumentMapperDeps<TRow extends DocumentMapperRow> {
  db: Database;
  log: Logger;
  parseUnreadParts(raw: string | null): Document["unreadParts"];
  readStoredSpeakers(raw: string | null): { speakers: TranscriptSpeakers | null; dropped: number };
  statusOf(row: TRow): DocumentStatus;
  progressOf(row: TRow): Document["progress"];
  scanProgressOf(documentId: string): Document["scan"];
  stillReadingOf(row: TRow): Document["stillReading"] | null;
  failureOfStored(stored: string | null): Pick<DocumentFailure, "reason" | "contentKind">;
  unreadPages(row: TRow): number[];
  ownFileOf(row: TRow): Document["ownFile"];
  blockedAt(path: string): BlockedFile | undefined;
  /** The row as it is told, where storage refused what its last reading came to. */
  shown(row: TRow): TRow;
}

export function createDocumentMapper<TRow extends DocumentMapperRow>(
  deps: DocumentMapperDeps<TRow>,
) {
  const { db, log } = deps;

  const importedMindOf = (documentId: string): string | null =>
    db.get<{ mind_id: string }>(
      `SELECT p.mind_id FROM word_packages p JOIN minds m ON m.id = p.mind_id
       WHERE p.document_id = ? AND p.deleted_at IS NULL AND m.deleted_at IS NULL
       ORDER BY p.created_at DESC, p.rowid DESC LIMIT 1`,
      [documentId],
    )?.mind_id ?? null;

  const handedByOf = (documentId: string): string | null =>
    db.get<{ agent: string }>(
      `SELECT agent FROM agent_files WHERE document_id = ? AND deleted_at IS NULL
       ORDER BY created_at, rowid LIMIT 1`,
      [documentId],
    )?.agent ?? null;

  const loggedUnreadParts = new Set<string>();
  const loggedSpeakers = new Set<string>();

  const toDocument = (stored: TRow, sides?: DocumentSideTables): Document => {
    const row = deps.shown(stored);
    const unreadParts = deps.parseUnreadParts(row.unread_parts);
    const unreadPartsUnknown = row.unread_parts !== null && unreadParts === null;
    if (unreadPartsUnknown && !loggedUnreadParts.has(row.id)) {
      loggedUnreadParts.add(row.id);
      log.warn("documents.unreadPartsUnreadable", { documentId: row.id });
    }
    const speakers =
      row.speakers === null
        ? { speakers: null, dropped: 0 }
        : deps.readStoredSpeakers(row.speakers);
    if (speakers.dropped > 0 && !loggedSpeakers.has(row.id)) {
      loggedSpeakers.add(row.id);
      log.warn("documents.speakersUnreadable", { documentId: row.id, dropped: speakers.dropped });
    }
    const status = deps.statusOf(row);
    const failed = status === "failed";
    const stillReading = deps.stillReadingOf(row);
    const obsidianVault = row.kind === "markdown" && row.vault_root !== null;
    const readAlike = sides
      ? (sides.readAlike.get(row.id) ?? [])
      : readAlikeOf(db, row.id, row.content_hash);
    const transcript =
      row.kind === "transcript"
        ? (sides?.transcripts ?? transcriptVersions(db, row.id)).get(row.id)
        : undefined;
    const restated = (sides?.restated ?? restatedQuotes(db, row.id)).get(row.id);
    const aliases = obsidianVault ? parseStoredAliases(row.aliases) : [];
    return {
      id: row.id,
      name: row.name,
      kind: row.kind as DocumentKind,
      contentHash: row.content_hash,
      ...(readAlike.length > 0 && { readAlike }),
      ...(transcript && { transcript }),
      ...(restated && { restated }),
      path: row.path,
      fileStatus: row.file_status as DocumentFileStatus,
      ...fileBlockedOf(row, deps.blockedAt(row.path)),
      keptByApp: row.source_kind === "data-folder",
      linkedFolderId: row.linked_folder_id,
      size: row.size,
      pageCount: row.page_count,
      status,
      progress: status === "embedding" ? deps.progressOf(row) : null,
      scan:
        status === "extracting" || status === "queued" || stillReading
          ? deps.scanProgressOf(row.id)
          : null,
      ...(stillReading && { stillReading }),
      failure: failed
        ? {
            ...deps.failureOfStored(row.failure_reason),
            message: row.failure_message ?? "",
            ...(row.failure_reason === "pages-unread"
              ? { pages: deps.unreadPages(row) }
              : row.failure_reason === "too-large"
                ? tooLargeLimitOf(row.kind, row.failure_message)
                : row.failure_reason === "forms-unread"
                  ? (() => {
                      const pages = deps.unreadPages(row);
                      return pages.length > 0 ? { pages } : {};
                    })()
                  : {}),
          }
        : null,
      unreadParts,
      unreadPartsUnknown,
      readHiddenSheets: row.read_hidden_sheets === 1,
      folderId: row.folder_id,
      tags: sides ? (sides.tags.get(row.id) ?? []) : tagsOfDocument(db, row.id),
      creationDate:
        row.creation_date && !isPlaceholderDate(row.creation_date) ? row.creation_date : null,
      modifiedAt: row.file_mtime_ms === null ? null : new Date(row.file_mtime_ms).toISOString(),
      fileCreatedAt: fileCreatedAt(row.file_created_ns),
      properties: parseFileProperties(row.file_properties),
      savedFrom: row.saved_from,
      title: row.title,
      web:
        row.kind === "web"
          ? sides
            ? (sides.webPages.get(row.id) ?? null)
            : webPageInfo(db, row.id)
          : null,
      reference: sides ? (sides.references.get(row.id) ?? null) : referenceOf(db, row.id),
      ownFile: deps.ownFileOf(row),
      ...countedOf(row),
      convertedFrom: row.converted_from,
      yourNote:
        row.your_note_mind_id === null
          ? null
          : { mindId: row.your_note_mind_id, snapshotAt: row.your_note_at ?? row.created_at },
      meetingMindId: row.meeting_mind_id,
      speakers: speakers.speakers,
      notCited: row.not_cited === 1,
      found: sides ? (sides.foundSources.get(row.id) ?? null) : foundSourceOf(db, row.id),
      importedAs: sides ? (sides.importedMinds.get(row.id) ?? null) : importedMindOf(row.id),
      handedBy: sides ? (sides.handedBy.get(row.id) ?? null) : handedByOf(row.id),
      citedBy: row.cited_by,
      textEncoding: row.text_encoding,
      ...(obsidianVault && { obsidianVault: true as const }),
      ...(aliases.length > 0 && { aliases }),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  };

  const toDocuments = (rows: readonly TRow[], allLive = false): Document[] => {
    if (rows.length === 0) return [];
    const [only] = rows;
    if (rows.length === 1 && only) return [toDocument(only)];
    const sides = loadDocumentSides(db, rows, allLive);
    return rows.map((row) => toDocument(row, sides));
  };

  return { toDocument, toDocuments };
}

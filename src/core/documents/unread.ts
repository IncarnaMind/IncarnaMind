import {
  failureExtension,
  isOlderOffice,
  noTextReason,
  sheetsUnreadOf,
  unreadOfParts,
} from "../../shared/unreadFiles";
import type { Document, UnreadFile, UnreadReason } from "../api";
import type { BlockedWhy } from "./blockedFiles";
import { nameAt } from "./files";

/** Why a Document that failed couldn't be read (#740): "damaged" for a broken file or anything else. */
const FAILED: Record<string, UnreadReason> = {
  "password-protected": "password",
  "too-large": "too-large",
  "pages-unread": "pages",
  "forms-unread": "pages",
  binary: "binary",
};

/** Why a Document that failed couldn't be read, by its failure. */
function failedReason(document: Document): UnreadReason {
  const failure = document.failure;
  if (document.kind === "image" && failure?.reason === "pages-unread") return "picture";
  if (failure?.reason === "misnamed" && failure.contentKind) {
    return isOlderOffice(failure.contentKind) ? "older-office" : "misnamed";
  }
  return FAILED[failure?.reason ?? ""] ?? "damaged";
}

const CHANGED: Record<BlockedWhy, UnreadReason> = {
  held: "changed-held",
  "online-only": "changed-online",
  saving: "changed",
  refused: "changed",
};

/** `unread`, after the Documents saved since their text was read: theirs is an older one. */
export function withChangedUnread(
  unread: readonly UnreadFile[],
  changed: readonly { id: string; why: BlockedWhy }[],
  rowOf: (
    id: string,
  ) => { name: string; path: string; linked_folder_id: string | null } | undefined,
): UnreadFile[] {
  const files = changed.flatMap(({ id, why }): UnreadFile[] => {
    const row = rowOf(id);
    if (!row) return [];
    return [
      {
        id,
        name: nameAt(row.path) || row.name,
        reason: CHANGED[why],
        extension: null,
        documentId: id,
        pages: [],
        ...(row.linked_folder_id !== null && { linked: true as const }),
      },
    ];
  });
  const ids = new Set(files.map((file) => file.id));
  return [...files, ...unread.filter((file) => !ids.has(file.id))];
}

/**
 * The Documents among `documents` that couldn't be read, and why: scans with no
 * text yet and other files with none, password-protected, damaged and misnamed
 * files and those holding binary data, those too large to open, scans some of
 * whose pages are unread, and files read in part. A file that has gone isn't
 * one: it is missing, and says so itself.
 */
export function findUnreadDocuments(
  documents: readonly Document[],
  withPassages?: ReadonlySet<string>,
): UnreadFile[] {
  const found: UnreadFile[] = [];
  for (const document of documents) {
    if (document.fileStatus === "missing") continue;
    const stored = document.unreadParts;
    const parts = stored && unreadOfParts(stored) ? stored : null;
    // Its stored parts are damaged: say that something wasn't read, never that all was.
    const unknown = document.unreadPartsUnknown;
    let reason: UnreadReason | null = null;
    // A file with no text says why it has none; only its hidden sheets or hidden text are its parts. A
    // scan's attached files are said after that it is a scan, which is what to act on (#4032).
    if (document.status === "no-text")
      reason =
        (parts && (sheetsUnreadOf(parts) || parts.hiddenText)) || unknown
          ? "parts"
          : noTextReason(document.kind);
    else if (document.status === "failed") reason = failedReason(document);
    else if (parts || unknown) reason = "parts";
    if (reason === null) continue;
    const pages = reason === "pages" ? (document.failure?.pages ?? []) : [];
    const forms = document.failure?.reason === "forms-unread";
    const partial =
      (reason === "pages" && (withPassages?.has(document.id) ?? false)) ||
      (reason === "parts" && document.status === "ready");
    found.push({
      id: document.id,
      name: nameAt(document.path) || document.name,
      reason,
      extension: document.failure ? failureExtension(document.failure) : null,
      documentId: document.id,
      pages,
      ...(forms && { forms: true as const }),
      ...(partial && { partial: true as const }),
      ...(parts && (reason === "parts" || document.status === "no-text") ? { parts } : {}),
      ...(document.linkedFolderId != null && { linked: true as const }),
    });
  }
  return found;
}

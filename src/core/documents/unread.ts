import { basename } from "node:path";
import {
  failureExtension,
  isOlderOffice,
  noTextReason,
  sheetsUnreadOf,
  unreadOfParts,
} from "../../shared/unreadFiles";
import type { Document, UnreadFile, UnreadReason } from "../api";
import type { BlockedWhy } from "./blockedFiles";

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

/** A Document saved since its text was read, its file not readable since: the text is an older one. */
export const changedUnread = (
  document: Pick<Document, "id" | "name" | "path" | "linkedFolderId">,
  why: BlockedWhy,
): UnreadFile => ({
  id: document.id,
  name: basename(document.path) || document.name,
  reason: CHANGED[why],
  extension: null,
  documentId: document.id,
  pages: [],
  ...(document.linkedFolderId != null && { linked: true as const }),
});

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
    // A file with no text says why it has none; only a workbook's hidden sheets are its parts. A
    // scan's attached files are said after that it is a scan, which is what to act on (#4032).
    if (document.status === "no-text")
      reason = (parts && sheetsUnreadOf(parts)) || unknown ? "parts" : noTextReason(document.kind);
    else if (document.status === "failed") reason = failedReason(document);
    else if (parts || unknown) reason = "parts";
    if (reason === null) continue;
    const pages = reason === "pages" ? (document.failure?.pages ?? []) : [];
    const forms = document.failure?.reason === "forms-unread";
    const partial = reason === "pages" && (withPassages?.has(document.id) ?? false);
    found.push({
      id: document.id,
      name: basename(document.path) || document.name,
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

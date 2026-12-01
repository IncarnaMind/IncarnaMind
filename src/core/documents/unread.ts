import { basename } from "node:path";
import { unreadOfParts } from "../../shared/unreadFiles";
import type { Document, UnreadFile, UnreadReason } from "../api";

/** Why a Document that failed couldn't be read (#740): "damaged" for a broken file or anything else. */
const FAILED: Record<string, UnreadReason> = {
  "password-protected": "password",
  "too-large": "too-large",
  "pages-unread": "pages",
  "forms-unread": "pages",
};

/**
 * The Documents among `documents` that couldn't be read, and why: scans with no
 * text yet, password-protected and damaged files, those too large to open,
 * scans some of whose pages are unread, and workbooks read in part. A file that
 * has gone isn't one: it is missing, and says so itself.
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
    if (document.status === "no-text")
      reason = parts || unknown ? "parts" : document.kind === "image" ? "picture" : "scan";
    else if (document.status === "failed")
      reason =
        document.kind === "image" && document.failure?.reason === "pages-unread"
          ? "picture"
          : (FAILED[document.failure?.reason ?? ""] ?? "damaged");
    else if (parts || unknown) reason = "parts";
    if (reason === null) continue;
    const pages = reason === "pages" ? (document.failure?.pages ?? []) : [];
    const forms = document.failure?.reason === "forms-unread";
    const partial = reason === "pages" && (withPassages?.has(document.id) ?? false);
    found.push({
      id: document.id,
      name: basename(document.path) || document.name,
      reason,
      extension: null,
      documentId: document.id,
      pages,
      ...(forms && { forms: true as const }),
      ...(partial && { partial: true as const }),
      ...(reason === "parts" && parts ? { parts } : {}),
    });
  }
  return found;
}

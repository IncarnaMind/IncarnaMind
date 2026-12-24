import type { Document, DocumentFailure, UnreadReason } from "../../core/api";
import { formatLimit } from "../../shared/bytes";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import { olderOfficeStep } from "../../shared/skippedFiles";
import { systemReason } from "../../shared/systemReasons";
import {
  CONTENT_KIND_NAMES,
  encodingDisplayName,
  failureExtension,
  isOlderOffice,
  noTextReason,
  sheetsUnreadOf,
} from "../../shared/unreadFiles";
import { userFile } from "./fileInfo";

/** What a Document that needs attention says, in plain words, and what can be done about it. */
export interface DocumentFix {
  reason: MessageKey;
  params?: MessageParams;
  /** Open its file in the system's app for it: it can be repaired, or unlocked, there. */
  open: boolean;
  /** Read it again, or open it in the app that can print a flattened copy. */
  retry: "retry" | "readAgain" | "print" | null;
  /**
   * The format LibreOffice converts a copy to, where this computer has one: a Word, Excel or
   * PowerPoint 97–2003 file under a newer one's name (#4032).
   */
  convert?: "docx" | "xlsx" | "pptx";
  /** The reading limit the file is over, in megabytes, for `reason` to name. */
  limit?: number;
}

/** Whether its text couldn't be kept because the disk was full. */
export const diskWasFull = (failure: Pick<DocumentFailure, "reason" | "message">): boolean =>
  failure.reason === "processing-error" && systemReason(failure.message) === "error.system.full";

/** Whether its parts stand so deep inside each other that reading it runs out of stack. */
export const nestedTooDeep = (failure: Pick<DocumentFailure, "reason" | "message">): boolean =>
  failure.reason === "processing-error" && /call stack size exceeded/i.test(failure.message);

/** What a Document with no text says, by why it has none (#4032). */
const NO_TEXT: Readonly<Partial<Record<UnreadReason, MessageKey>>> = {
  scan: "library.fix.scan",
  picture: "library.fix.pictureNoText",
  "empty-sheets": "library.fix.emptySheets",
  "empty-pictures": "library.fix.emptyPictures",
};

/**
 * The plain reason and the next steps for a Document that couldn't be read,
 * is a scan with no text, or is empty (#763); null for a Document that needs
 * none. Retrying needs the file where it was.
 */
export function documentFix(doc: Document): DocumentFix | null {
  const here = doc.fileStatus === "available";
  if (doc.size === 0 && doc.status !== "queued" && doc.status !== "extracting") {
    return { reason: "library.fix.empty", open: false, retry: here ? "retry" : null };
  }
  if (doc.status === "no-text") {
    // Only a scan and a picture are said so; a workbook whose sheets are hidden isn't empty.
    if (doc.unreadParts && sheetsUnreadOf(doc.unreadParts)) {
      return { reason: "library.fix.empty", open: here, retry: here ? "readAgain" : null };
    }
    const why = noTextReason(doc.kind);
    // Reading again finds text only in pictures (#4032): a file with none stays as it is.
    const recognised = why === "scan" || why === "picture";
    return {
      reason: NO_TEXT[why] ?? "library.fix.noText",
      open: here,
      retry: here && recognised ? "readAgain" : null,
    };
  }
  if (doc.status !== "failed" && doc.status !== "queued" && doc.status !== "extracting") {
    if (doc.unreadParts?.characters) {
      const reason: MessageKey =
        doc.linkedFolderId != null ? "library.fix.charactersLinked" : "library.fix.characters";
      return { reason, open: false, retry: null };
    }
    if (doc.unreadParts?.encoding) {
      const reason: MessageKey =
        doc.linkedFolderId != null ? "library.fix.encodingLinked" : "library.fix.encoding";
      return {
        reason,
        params: { encoding: encodingDisplayName(doc.unreadParts.encoding) },
        open: false,
        retry: null,
      };
    }
    return null;
  }
  if (doc.status !== "failed" || !doc.failure) return null;
  switch (doc.failure.reason) {
    case "binary":
      return { reason: "library.fix.binary", open: here, retry: null };
    case "misnamed": {
      const { contentKind } = doc.failure;
      if (!contentKind) {
        return { reason: "library.fix.damaged", open: here, retry: here ? "retry" : null };
      }
      if (isOlderOffice(contentKind)) {
        const step = olderOfficeStep(contentKind);
        return {
          reason: step.message,
          open: here,
          retry: null,
          ...(step.convert && { convert: step.convert }),
        };
      }
      return {
        reason: "library.fix.misnamed",
        params: {
          kind: CONTENT_KIND_NAMES[contentKind],
          extension: failureExtension(doc.failure) ?? "",
        },
        open: false,
        retry: null,
      };
    }
    case "unreadable":
      return {
        reason: doc.kind === "pdf" ? "library.fix.damaged.pdf" : "library.fix.damaged",
        open: here,
        retry: here ? "retry" : null,
      };
    case "password-protected":
      return { reason: "library.fix.password", open: here, retry: here ? "retry" : null };
    case "too-large":
      return doc.failure.limit === undefined
        ? { reason: "library.fix.tooLarge", open: here, retry: null }
        : {
            reason: "library.fix.tooLargeLimit",
            limit: doc.failure.limit,
            open: here,
            retry: null,
          };
    case "picture-unreadable":
      return { reason: "library.fix.pictureUnreadable", open: here, retry: null };
    case "pages-unread":
      return {
        reason: doc.kind === "image" ? "library.fix.picture" : "library.fix.pages",
        open: here,
        retry: here ? "readAgain" : null,
      };
    case "forms-unread":
      return { reason: "library.fix.forms", open: here, retry: here ? "print" : null };
    case "processing-error":
      if (nestedTooDeep(doc.failure)) {
        return { reason: "library.fix.unreadable", open: here, retry: null };
      }
      return {
        reason: diskWasFull(doc.failure) ? "library.fix.diskFull" : "library.fix.processing",
        open: false,
        retry: here ? "retry" : null,
      };
    case "app-stopped":
      return { reason: "library.fix.appStopped", open: false, retry: here ? "retry" : null };
    default:
      return null;
  }
}

/**
 * Whether the fix's Open in default app applies: the file is the User's to
 * open. A web page's snapshot and a Transcript have no such file (#763).
 */
export const canOpenFix = (doc: Document): boolean =>
  documentFix(doc)?.open === true && userFile(doc);

/** A fix's reason in words, with the limit a file is over in the User's units. */
export const fixReason = (
  fix: DocumentFix,
  t: (key: MessageKey, params?: MessageParams) => string,
): string =>
  t(fix.reason, fix.limit === undefined ? fix.params : { limit: formatLimit(fix.limit, t) });

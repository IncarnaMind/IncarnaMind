/**
 * What a check's scope couldn't read when it started, kept beside the Mind's
 * Blocks (`MIND_CHECK_UNREAD_FIELD`) by the request that made the checks, so
 * the line beside them and the AI use statement say what was unread then, not
 * now (ADR-0003).
 */
import type * as Y from "yjs";
import {
  type ContentKind,
  type Document,
  type DocumentFailure,
  type DocumentKind,
  type LibrarySnapshot,
  type LinkedFolder,
  MIND_CHECK_UNREAD_FIELD,
  type UnreadFile,
  type UnreadParts,
  type UnreadReason,
} from "../core/api";
import { isRecord } from "../core/errors";
import type { MessageKey, MessageParams } from "./i18n";
import {
  cloneUnreadParts,
  encodingDisplayName,
  parseUnreadParts,
  partsOf,
  sheetsUnreadOf,
  unreadOfParts,
  unreadPartsText,
} from "./unreadParts";
import { UNREAD_REASON_KEYS, unreadReasonText } from "./unreadReasons";
import { verificationOf } from "./verification";

export {
  encodingDisplayName,
  parseUnreadParts,
  partsOf,
  sheetsUnreadOf,
  unreadOfParts,
  unreadPartsText,
};

type Translate = (key: MessageKey, params?: MessageParams) => string;

/**
 * Why a Document of `kind` with no text has none (#4032): a PDF is a scan, a picture has no text
 * in it, a workbook's cells are empty, a Word file's or a deck's text may be in its pictures,
 * which aren't read, and any other file is empty.
 */
export function noTextReason(kind: DocumentKind): UnreadReason {
  switch (kind) {
    case "pdf":
      return "scan";
    case "image":
      return "picture";
    case "xlsx":
      return "empty-sheets";
    case "docx":
    case "pptx":
      return "empty-pictures";
    default:
      return "empty";
  }
}

/**
 * The extension a misnamed file is renamed to end in (#4032), or for a Word, Excel or PowerPoint
 * 97–2003 file under a newer one's name, the newer format it is saved as.
 */
const MISNAMED_EXTENSIONS: Readonly<Record<ContentKind, string>> = {
  pdf: ".pdf",
  docx: ".docx",
  xlsx: ".xlsx",
  pptx: ".pptx",
  rtf: ".rtf",
  doc: ".docx",
  xls: ".xlsx",
  ppt: ".pptx",
};

/** What a misnamed file is called by its kind, in either language: the app or format's name. */
export const CONTENT_KIND_NAMES: Readonly<Record<ContentKind, string>> = {
  pdf: "PDF",
  docx: "Word",
  xlsx: "Excel",
  pptx: "PowerPoint",
  rtf: "RTF",
  doc: "Word 97–2003",
  xls: "Excel 97–2003",
  ppt: "PowerPoint 97–2003",
};

export const isContentKind = (value: string): value is ContentKind =>
  Object.hasOwn(MISNAMED_EXTENSIONS, value);

/** A Word, Excel or PowerPoint 97–2003 file, which is saved in the newer format, not renamed. */
export const isOlderOffice = (kind: ContentKind): kind is "doc" | "xls" | "ppt" =>
  kind === "doc" || kind === "xls" || kind === "ppt";

/** The newer format an older Office file is saved as or converted to. */
export const newerFormatOf = (kind: "doc" | "xls" | "ppt"): "docx" | "xlsx" | "pptx" =>
  kind === "doc" ? "docx" : kind === "xls" ? "xlsx" : "pptx";

/** The extension a failed Document's line names (#4032): what to rename or save it as; else null. */
export function failureExtension(
  failure: Pick<DocumentFailure, "reason" | "contentKind">,
): string | null {
  return failure.reason === "misnamed" && failure.contentKind
    ? MISNAMED_EXTENSIONS[failure.contentKind]
    : null;
}

const REASONS = Object.keys(UNREAD_REASON_KEYS) as UnreadReason[];

/**
 * "Contract.doc: Format not read yet (.doc)…", as the list and the check record say it. A scan's
 * line says it is one, then what of it else wasn't read: the files attached to it (#4032).
 */
export function unreadFileText(
  file: Pick<UnreadFile, "name" | "reason" | "extension" | "parts" | "linked">,
  t: Translate,
): string {
  const parts = file.parts ? unreadPartsText(file.parts, t, { linked: file.linked }) : "";
  const why = unreadReasonText(file, t);
  const reason =
    file.reason === "parts" && parts
      ? parts
      : parts
        ? t("unread.file.alsoParts", { reason: why, parts })
        : why;
  return `${file.name}${t("unread.file.reason", { reason })}`;
}

/** A Document's unread parts once an earlier reading's text is kept: no encoding, its characters unsure (#4032). */
export function keptReadingParts({ encoding: _encoding, ...parts }: UnreadParts): UnreadParts {
  return { ...parts, characters: true };
}

/** Whether a sheet's rows weren't all read: some past a limit, or past damage (#3963). */
export const sheetRowsUnread = (parts: UnreadParts | null | undefined, sheet: string): boolean =>
  (parts?.rowsCut.some((each) => each.sheet === sheet) ?? false) ||
  (parts?.damagedSheets?.includes(sheet) ?? false);

/**
 * The sheets a run must read whole for a workbook to count as read in full: each with rows, and
 * each damaged one, empty or gone, which never is (#3963). `[""]` for a file with no sheets.
 */
export function requiredSheetsOf(
  sheets: readonly { name: string; empty?: true }[],
  parts: UnreadParts | null | undefined,
): string[] {
  if (sheets.length === 0) return [""];
  const withRows = sheets.filter((each) => !each.empty).map((each) => each.name);
  return [...new Set([...withRows, ...(parts?.damagedSheets ?? [])])];
}

export { unreadPartsCounts } from "./unreadPartsCounts";

/** The check record names at most this many files, then says how many more (#740). */
export const CHECK_RECORD_NAMES = 20;

/**
 * The lines the check record's summary holds: the count, then each file with why, at most
 * `CHECK_RECORD_NAMES` of them and a last line for the rest (#740).
 */
export function unreadRecordLines(
  files: readonly UnreadFile[],
  t: Translate,
  unnamed = 0,
): string[] {
  const total = files.length + unnamed;
  const shown = files.slice(0, CHECK_RECORD_NAMES).map((file) => unreadFileText(file, t));
  const left = total - shown.length;
  return [
    t(total === 1 ? "unread.count.one" : "unread.count", { count: total }),
    ...shown,
    ...(left > 0 && shown.length > 0 ? [t("unread.more", { count: left })] : []),
  ];
}

const unreadOf = (doc: Y.Doc): Y.Map<unknown> => doc.getMap(MIND_CHECK_UNREAD_FIELD);

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

function keptFiles(value: unknown): Omit<UnreadFile, "id">[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((each) => {
    if (!isRecord(each)) return [];
    const name = text(each.name);
    const reason = REASONS.find((known) => known === each.reason);
    if (!name || !reason) return [];
    const parts = partsOf(each.parts);
    return [
      {
        name,
        reason,
        extension: text(each.extension),
        documentId: text(each.documentId),
        pages: Array.isArray(each.pages)
          ? each.pages.filter((page): page is number => Number.isInteger(page) && page >= 1)
          : [],
        ...(parts ? { parts } : {}),
        ...(each.partial === true && { partial: true as const }),
        ...(each.linked === true && { linked: true as const }),
      },
    ];
  });
}

/**
 * Records what a request's scope couldn't read, and drops what earlier
 * requests recorded once no mark names them (`requests` is the ones the
 * Mind's marks name now), in one Yjs transaction.
 */
export function recordCheckUnread(
  doc: Y.Doc,
  request: string,
  files: readonly UnreadFile[],
  requests: ReadonlySet<string>,
): void {
  const unread = unreadOf(doc);
  doc.transact(() => {
    for (const key of [...unread.keys()]) {
      if (key !== request && !requests.has(key)) unread.delete(key);
    }
    if (files.length === 0) return;
    // Without a file's path, which is this computer's, not the Mind's.
    unread.set(
      request,
      files.map(({ name, reason, extension, documentId, pages, parts, partial, linked }) => ({
        name,
        reason,
        extension,
        documentId,
        pages: [...pages],
        ...(parts && { parts: cloneUnreadParts(parts) }),
        ...(partial && { partial: true }),
        ...(linked && { linked: true }),
      })),
    );
  });
}

/**
 * The files that couldn't be read when these requests' checks started, each
 * once: a Document by its id, any other file by its name (two of one name in
 * one request stay two). The file a check checks is never one of its sources,
 * so it isn't among them (#5038).
 */
export function checkUnreadOf(doc: Y.Doc, requests: Iterable<string>): UnreadFile[] {
  const unread = unreadOf(doc);
  const checked = verificationOf(doc)?.documentId;
  const found = new Map<string, UnreadFile>();
  for (const request of new Set(requests)) {
    const seen = new Map<string, number>();
    for (const file of keptFiles(unread.get(request))) {
      if (file.documentId !== null && file.documentId === checked) continue;
      const key = file.documentId ?? file.name;
      const nth = seen.get(key) ?? 0;
      seen.set(key, nth + 1);
      const id = nth === 0 ? key : `${key}#${nth}`;
      if (!found.has(id)) found.set(id, { id, ...file });
    }
  }
  return [...found.values()];
}

export function observeCheckUnread(doc: Y.Doc, listener: () => void): () => void {
  const unread = unreadOf(doc);
  unread.observe(listener);
  return () => unread.unobserve(listener);
}

/**
 * What could change the files a Search scope couldn't read, for the window to ask the core again
 * when it changes (#740): each Document that failed, has no text or was read in part, and where it
 * is filed; each whose file is held, and whether any is being read, as one saved again is unread
 * until then; each Linked folder's counts of files in a format not read and online-only; the count of
 * Documents; where
 * the Documents of a Linked folder holding such files are filed; and the Folders' places in each
 * other. A Folder of the Library names those files from the folders on disk its filed Documents are
 * in, so filing a Document beside one, or moving it, changes what a Folder's line names (#2789).
 */
export function unreadAskKey(
  documents: readonly Pick<
    Document,
    | "id"
    | "status"
    | "failure"
    | "fileStatus"
    | "fileBlocked"
    | "unreadParts"
    | "unreadPartsUnknown"
    | "linkedFolderId"
  >[],
  linkedFolders: readonly Pick<LinkedFolder, "id" | "unsupportedFiles" | "onlineOnly">[],
  library: Pick<LibrarySnapshot, "groups" | "assignments"> | null,
): string {
  const holding = new Set(linkedFolders.filter((f) => f.unsupportedFiles > 0).map((f) => f.id));
  const unreadDocs = documents.filter(
    (d) =>
      d.status === "failed" ||
      d.status === "no-text" ||
      d.unreadParts !== null ||
      d.unreadPartsUnknown,
  );
  const beside = documents.filter(
    (d) => d.linkedFolderId !== null && holding.has(d.linkedFolderId),
  );
  const filedIn = new Map(
    unreadDocs.length + beside.length > 0
      ? library?.assignments.map((a) => [a.documentId, a.groupId ?? ""])
      : [],
  );
  return [
    ...unreadDocs.map(
      (d) =>
        `${d.id}:${d.status}:${d.failure?.reason ?? ""}:${d.fileStatus}:${d.unreadParts ? JSON.stringify(d.unreadParts) : d.unreadPartsUnknown ? "?" : ""}:${filedIn.get(d.id) ?? ""}`,
    ),
    ...documents.flatMap((d) => (d.fileBlocked ? [`${d.id}:${d.fileBlocked}`] : [])),
    ...documents.flatMap((d) =>
      d.status === "queued" || d.status === "extracting" ? [`${d.id}:reading`] : [],
    ),
    ...linkedFolders.map((f) => `${f.id}:${f.unsupportedFiles}:${f.onlineOnly.files}`),
    documents.length,
    ...beside.map((d) => `${d.id}>${filedIn.get(d.id) ?? ""}`),
    ...(library?.groups.map(
      (g) => `${g.id}>${g.parentId ?? ""}:${Number(g.keepInside)}:${g.boundFolderId ?? ""}`,
    ) ?? []),
  ].join("|");
}

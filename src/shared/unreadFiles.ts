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

type Translate = (key: MessageKey, params?: MessageParams) => string;

export const UNREAD_REASON_KEYS: Record<UnreadReason, MessageKey> = {
  format: "unread.reason.format",
  scan: "unread.reason.scan",
  picture: "unread.reason.picture",
  password: "unread.reason.password",
  damaged: "unread.reason.damaged",
  "too-large": "unread.reason.too-large",
  pages: "unread.reason.pages",
  parts: "unread.reason.parts",
  binary: "unread.reason.binary",
  misnamed: "unread.reason.misnamed",
  "older-office": "unread.reason.olderOffice",
  empty: "unread.reason.empty",
  "empty-pictures": "unread.reason.emptyPictures",
  "empty-sheets": "unread.reason.emptySheets",
};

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

/** "3 files couldn't be read": the line beside an Answer, a check, and in what an export keeps. */
export function unreadCountText(files: readonly UnreadFile[], t: Translate): string {
  return t(files.length === 1 ? "unread.count.one" : "unread.count", { count: files.length });
}

const withThousandSeparators = (number: number) =>
  String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Names as a line lists them: each quoted, at most a few, then how many more. */
function namesText(names: readonly string[], t: Translate): string {
  const shown = names.slice(0, NAMED_PARTS).map((name) => `“${name}”`);
  const more = names.length - shown.length;
  return [...shown, ...(more > 0 ? [t("unread.more", { count: more })] : [])].join(
    t("unread.parts.names.separator"),
  );
}

/** A line names at most this many attached or embedded files, then counts the rest. */
const NAMED_PARTS = 3;

/** Human-readable display name for a stored text encoding label (#4032). */
const ENCODING_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  "utf-8": "UTF-8",
  "utf-16le": "UTF-16LE",
  "utf-16be": "UTF-16BE",
  gb18030: "GB18030",
  shift_jis: "Shift-JIS",
  big5: "Big5",
  "euc-jp": "EUC-JP",
  "euc-kr": "EUC-KR",
  "windows-1250": "Windows-1250",
  "windows-1251": "Windows-1251",
  "windows-1252": "Windows-1252",
  "windows-1253": "Windows-1253",
  "windows-1254": "Windows-1254",
  "windows-1255": "Windows-1255",
  "windows-1256": "Windows-1256",
  "windows-1257": "Windows-1257",
  "windows-1258": "Windows-1258",
  "windows-874": "Windows-874",
  "iso-8859-15": "ISO-8859-15",
  "koi8-r": "KOI8-R",
};

export function encodingDisplayName(encoding: string): string {
  return ENCODING_DISPLAY_NAMES[encoding.toLowerCase()] ?? encoding.toUpperCase();
}

/**
 * What of a Document wasn't read: a workbook's hidden sheets and the sheets its rows were cut
 * short in, named (#740); a text's unreadable characters or uncertain encoding, and a PDF's
 * attached files and a Word file's embedded ones (#4032).
 */
export function unreadPartsText(
  parts: UnreadParts,
  t: Translate,
  options?: { linked?: boolean },
): string {
  const segments: string[] = [];
  if (parts.characters) {
    segments.push(t(options?.linked ? "unread.parts.charactersLinked" : "unread.parts.characters"));
  } else if (parts.encoding) {
    segments.push(
      t(options?.linked ? "unread.parts.encodingLinked" : "unread.parts.encoding", {
        encoding: encodingDisplayName(parts.encoding),
      }),
    );
  }
  const attachments = parts.attachments ?? [];
  if (attachments.length > 0) {
    segments.push(
      t(
        attachments.length === 1
          ? "unread.parts.attachments.one"
          : "unread.parts.attachments.other",
        { names: namesText(attachments, t) },
      ),
    );
  }
  const embedded = parts.embedded ?? [];
  if (embedded.length > 0) {
    segments.push(
      t(embedded.length === 1 ? "unread.parts.embedded.one" : "unread.parts.embedded.other", {
        names: namesText(embedded, t),
      }),
    );
  }
  if (parts.hiddenSheets.length > 0) {
    segments.push(
      t(
        parts.hiddenSheets.length === 1
          ? "unread.parts.hiddenNames.one"
          : "unread.parts.hiddenNames.other",
        {
          names: parts.hiddenSheets
            .map((name) => `“${name}”`)
            .join(t("unread.parts.names.separator")),
        },
      ),
    );
  }
  for (const each of parts.rowsCut) {
    segments.push(
      each.sheet === ""
        ? t("unread.parts.rowsFile", { from: withThousandSeparators(each.from) })
        : t("unread.parts.rows", { names: each.sheet, from: withThousandSeparators(each.from) }),
    );
  }
  for (const sheet of parts.sheetsNotRead) {
    segments.push(t("unread.parts.notRead", { names: sheet }));
  }
  return segments.join(t("unread.parts.separator"));
}

/**
 * "Contract.doc: Format not read yet (.doc)…", as the list and the check record say it. A scan's
 * line says it is one, then what of it else wasn't read: the files attached to it (#4032).
 */
export function unreadFileText(
  file: Pick<UnreadFile, "name" | "reason" | "extension" | "parts" | "linked">,
  t: Translate,
): string {
  const parts = file.parts ? unreadPartsText(file.parts, t, { linked: file.linked }) : "";
  const why = t(UNREAD_REASON_KEYS[file.reason], { extension: file.extension ?? "" });
  const reason =
    file.reason === "parts" && parts
      ? parts
      : parts
        ? t("unread.file.alsoParts", { reason: why, parts })
        : why;
  return `${file.name}${t("unread.file.reason", { reason })}`;
}

/** A stored UnreadParts, or null when there is none or it isn't one. */
export function parseUnreadParts(json: string | null): UnreadParts | null {
  if (json === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  const parts = partsOf(value);
  return parts && unreadOfParts(parts) ? parts : null;
}

/** An UnreadParts a Mind's check kept, or one read from storage; null when it isn't one. */
export function partsOf(value: unknown): UnreadParts | null {
  if (!isRecord(value)) return null;
  const names = (list: unknown): string[] | null =>
    Array.isArray(list) && list.every((each) => typeof each === "string") ? list : null;
  const hiddenSheets = names(value.hiddenSheets);
  const sheetsNotRead = names(value.sheetsNotRead);
  const rowsCut = Array.isArray(value.rowsCut)
    ? value.rowsCut.flatMap((each): { sheet: string; from: number }[] =>
        isRecord(each) &&
        typeof each.sheet === "string" &&
        typeof each.from === "number" &&
        Number.isInteger(each.from) &&
        each.from >= 1
          ? [{ sheet: each.sheet, from: each.from }]
          : [],
      )
    : null;
  if (!hiddenSheets || !sheetsNotRead || !rowsCut) return null;
  const attachments = names(value.attachments);
  const embedded = names(value.embedded);
  const encoding =
    typeof value.encoding === "string" && value.encoding !== "" ? value.encoding : undefined;
  return {
    hiddenSheets,
    rowsCut,
    sheetsNotRead,
    ...(value.characters === true && { characters: true as const }),
    ...(encoding && { encoding }),
    ...(attachments && attachments.length > 0 && { attachments }),
    ...(embedded && embedded.length > 0 && { embedded }),
  };
}

/** Whether a workbook said some of its sheets or rows weren't read (#740). */
export const sheetsUnreadOf = (parts: UnreadParts): boolean =>
  parts.hiddenSheets.length > 0 || parts.rowsCut.length > 0 || parts.sheetsNotRead.length > 0;

/** Whether a Document said some of it wasn't read (#740, #4032). */
export const unreadOfParts = (parts: UnreadParts): boolean =>
  sheetsUnreadOf(parts) ||
  parts.characters === true ||
  (typeof parts.encoding === "string" && parts.encoding !== "") ||
  (parts.attachments?.length ?? 0) > 0 ||
  (parts.embedded?.length ?? 0) > 0;

/**
 * What workbooks, CSVs and other files left unread, counted, for an export that doesn't name files
 * (#740, #3962, #4032).
 */
export function unreadPartsCounts(files: readonly UnreadFile[], t: Translate): string[] {
  let hidden = 0;
  let sheetCut = 0;
  let fileCut = 0;
  let characters = 0;
  let encodings = 0;
  let inside = 0;
  for (const file of files) {
    if (!file.parts) continue;
    hidden += file.parts.hiddenSheets.length;
    for (const each of file.parts.rowsCut) {
      if (each.sheet === "") fileCut += 1;
      else sheetCut += 1;
    }
    sheetCut += file.parts.sheetsNotRead.length;
    if (file.parts.characters) characters += 1;
    else if (file.parts.encoding) encodings += 1;
    inside += (file.parts.attachments?.length ?? 0) + (file.parts.embedded?.length ?? 0);
  }
  return [
    ...(characters > 0
      ? [
          t(
            characters === 1
              ? "unread.parts.charactersCount.one"
              : "unread.parts.charactersCount.other",
            { count: characters },
          ),
        ]
      : []),
    ...(encodings > 0
      ? [
          t(
            encodings === 1 ? "unread.parts.encodingCount.one" : "unread.parts.encodingCount.other",
            { count: encodings },
          ),
        ]
      : []),
    ...(inside > 0
      ? [
          t(inside === 1 ? "unread.parts.insideCount.one" : "unread.parts.insideCount.other", {
            count: inside,
          }),
        ]
      : []),
    ...(hidden > 0
      ? [
          t(hidden === 1 ? "unread.parts.hidden.one" : "unread.parts.hidden.other", {
            count: hidden,
          }),
        ]
      : []),
    ...(sheetCut > 0
      ? [
          t(sheetCut === 1 ? "unread.parts.rowsCount.one" : "unread.parts.rowsCount.other", {
            count: sheetCut,
          }),
        ]
      : []),
    ...(fileCut > 0
      ? [
          t(fileCut === 1 ? "unread.parts.fileRowsCount.one" : "unread.parts.fileRowsCount.other", {
            count: fileCut,
          }),
        ]
      : []),
  ];
}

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
      files.map(({ name, reason, extension, documentId, pages, parts, linked }) => ({
        name,
        reason,
        extension,
        documentId,
        pages: [...pages],
        ...(parts && {
          parts: {
            hiddenSheets: [...parts.hiddenSheets],
            rowsCut: parts.rowsCut.map((each) => ({ ...each })),
            sheetsNotRead: [...parts.sheetsNotRead],
            ...(parts.characters && { characters: true }),
            ...(parts.encoding && { encoding: parts.encoding }),
            ...(parts.attachments && { attachments: [...parts.attachments] }),
            ...(parts.embedded && { embedded: [...parts.embedded] }),
          },
        }),
        ...(linked && { linked: true }),
      })),
    );
  });
}

/**
 * The files that couldn't be read when these requests' checks started, each
 * once: a Document by its id, any other file by its name (two of one name in
 * one request stay two).
 */
export function checkUnreadOf(doc: Y.Doc, requests: Iterable<string>): UnreadFile[] {
  const unread = unreadOf(doc);
  const found = new Map<string, UnreadFile>();
  for (const request of new Set(requests)) {
    const seen = new Map<string, number>();
    for (const file of keptFiles(unread.get(request))) {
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
 * is filed; each Linked folder's count of files in a format not read; the count of Documents; where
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
    | "unreadParts"
    | "unreadPartsUnknown"
    | "linkedFolderId"
  >[],
  linkedFolders: readonly Pick<LinkedFolder, "id" | "unsupportedFiles">[],
  library: Pick<LibrarySnapshot, "groups" | "assignments"> | null,
): string {
  const holdingUnread = new Set(
    linkedFolders.filter((each) => each.unsupportedFiles > 0).map((each) => each.id),
  );
  const unreadDocuments = documents.filter(
    (each) =>
      each.status === "failed" ||
      each.status === "no-text" ||
      each.unreadParts !== null ||
      each.unreadPartsUnknown,
  );
  const besideUnread = documents.filter(
    (each) => each.linkedFolderId !== null && holdingUnread.has(each.linkedFolderId),
  );
  const filedIn =
    unreadDocuments.length + besideUnread.length > 0
      ? new Map(library?.assignments.map((each) => [each.documentId, each.groupId ?? ""]))
      : new Map<string, string>();
  return [
    ...unreadDocuments.map(
      (each) =>
        `${each.id}:${each.status}:${each.failure?.reason ?? ""}:${each.fileStatus}:${
          each.unreadParts ? JSON.stringify(each.unreadParts) : each.unreadPartsUnknown ? "?" : ""
        }:${filedIn.get(each.id) ?? ""}`,
    ),
    ...linkedFolders.map((each) => `${each.id}:${each.unsupportedFiles}`),
    documents.length,
    ...besideUnread.map((each) => `${each.id}>${filedIn.get(each.id) ?? ""}`),
    ...(library?.groups.map((each) => `${each.id}>${each.parentId ?? ""}`) ?? []),
  ].join("|");
}

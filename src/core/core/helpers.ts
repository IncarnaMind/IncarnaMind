import { userInfo } from "node:os";
import { parseCitedArea } from "../../shared/locations";
import {
  type CitedArea,
  DELETED_KINDS,
  type DeletedAgainRef,
  type DocumentStatus,
  type Meeting,
  type ScannedQuoteInput,
  type SelectedPart,
  type UnboundFolder,
  type UnlockDocumentInput,
} from "../api";
import { InvalidInputError, isRecord } from "../errors";

/** How long a Question asked during a call waits for the live transcript's newest lines to be indexed (#144). */
export const LIVE_TRANSCRIPT_WAIT_MS = 3_000;

export const isBehind = (meeting: Meeting) => meeting.transcript?.state === "behind";

/** The longest password a PDF is unlocked with: far beyond any real one, short enough to refuse junk. */
export const MAX_PDF_PASSWORD = 1_024;

/**
 * How much of Recently deleted's 30 days an item must have left for Undo of a Restore to keep its
 * deletion time: with less, it is deleted at the Undo's own moment, so the Redo that follows isn't
 * refused once those last seconds pass (#2274).
 */
export const DELETE_AGAIN_MARGIN_MS = 24 * 60 * 60 * 1000;

export const parseDocumentId = (input: unknown): string => {
  if (typeof input !== "string" || input === "") {
    throw new InvalidInputError({ key: "error.document.notFound" });
  }
  return input;
};

/** `unlockDocument`'s input. Its errors never repeat the password. */
export function parseUnlock(input: unknown): UnlockDocumentInput {
  if (!isRecord(input)) throw new InvalidInputError({ key: "error.document.passwordMissing" });
  const { password } = input;
  if (typeof password !== "string" || password === "" || password.length > MAX_PDF_PASSWORD) {
    throw new InvalidInputError({ key: "error.document.passwordMissing" });
  }
  return { documentId: parseDocumentId(input.documentId), password };
}

/** Where migration 162 lists the Linked folders the first start binds (#3613). */
export const LINKED_FOLDERS_TO_BIND = "linkedFoldersToBind";

/** Starts that try to bind one of them before it is left with its filing as one Folder off. */
export const BIND_TRIES = 3;

/** The list at `LINKED_FOLDERS_TO_BIND`, and how many starts have tried it, or null for none. */
export function parseFoldersToBind(
  value: unknown,
): { linkedFolderIds: string[]; tries: number } | null {
  if (!isRecord(value) || !Array.isArray(value.linkedFolderIds)) return null;
  return {
    linkedFolderIds: value.linkedFolderIds.filter((id): id is string => typeof id === "string"),
    tries: typeof value.tries === "number" ? value.tries : 0,
  };
}

/** `rebindFolder`'s input, as `unbindFolder` gave it, its refiled changes still to be read. */
export function parseUnboundFolder(
  input: unknown,
): Omit<UnboundFolder, "refiled"> & { refiled: unknown[] } {
  if (
    !isRecord(input) ||
    typeof input.groupId !== "string" ||
    input.groupId === "" ||
    (input.boundFolderId !== null && typeof input.boundFolderId !== "string") ||
    typeof input.removed !== "boolean" ||
    !Array.isArray(input.refiled)
  ) {
    // Only Undo sends it, as `unbindFolder` gave it: anything else can't be put back.
    throw new InvalidInputError({ key: "error.library.projectUndo" });
  }
  return {
    groupId: input.groupId,
    boundFolderId: input.boundFolderId,
    removed: input.removed,
    refiled: input.refiled,
  };
}

/** The Folder each refiled Document went to, by that Folder: `unfileBound` checks the rest. */
export function refiledByFolder(refiled: readonly unknown[]): Map<string, string[]> {
  const by = new Map<string, string[]>();
  for (const change of refiled) {
    const after = isRecord(change) && isRecord(change.after) ? change.after.assignment : undefined;
    const to = isRecord(after) && typeof after.groupId === "string" ? after.groupId : null;
    if (!to || !isRecord(change) || typeof change.documentId !== "string") {
      throw new InvalidInputError({ key: "error.library.projectUndo" });
    }
    by.set(to, [...(by.get(to) ?? []), change.documentId]);
  }
  return by;
}

/** `deleteAgain`'s input: each item, and the time it was deleted before its Restore. */
export function parseDeletedAgain(input: unknown): DeletedAgainRef[] {
  if (!Array.isArray(input))
    throw new InvalidInputError("deleteAgain expects a list of { kind, id, deletedAt }.");
  return input.map((each): DeletedAgainRef => {
    if (
      !isRecord(each) ||
      typeof each.id !== "string" ||
      each.id === "" ||
      typeof each.deletedAt !== "string" ||
      Number.isNaN(Date.parse(each.deletedAt))
    )
      throw new InvalidInputError("deleteAgain expects a list of { kind, id, deletedAt }.");
    const kind = DELETED_KINDS.find((known) => known === each.kind);
    if (!kind) throw new InvalidInputError(`deleteAgain can't take a ${String(each.kind)}.`);
    return {
      kind,
      id: each.id,
      deletedAt: new Date(Date.parse(each.deletedAt)).toISOString(),
    };
  });
}

/** A Citation's Document, Units and quote, as `readScannedQuote` and `readableQuote` take them. */
export function parseQuoted(input: unknown): ScannedQuoteInput {
  if (!isRecord(input) || typeof input.quote !== "string") {
    throw new InvalidInputError("A Citation's Document, Units and quote are needed.");
  }
  const unit = (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
  return {
    documentId: typeof input.documentId === "string" ? input.documentId : "",
    contentHash: typeof input.contentHash === "string" ? input.contentHash : null,
    pageFrom: unit(input.pageFrom),
    pageTo: unit(input.pageTo),
    quote: input.quote,
  };
}

/** The words just before and after an area (#118), where the view doesn't know its Unit. */
export function parseAround(value: unknown): { before?: string; after?: string } | undefined {
  if (!isRecord(value)) return undefined;
  const before = typeof value.before === "string" ? value.before : undefined;
  const after = typeof value.after === "string" ? value.after : undefined;
  return before === undefined && after === undefined
    ? undefined
    : { ...(before !== undefined && { before }), ...(after !== undefined && { after }) };
}

/** The region a selection was drawn on (#118), or a refusal when it isn't a rectangle inside a Unit. */
export function selectionArea(value: unknown): CitedArea {
  const area = parseCitedArea(value);
  if (!area) throw new InvalidInputError({ key: "error.selection.none" });
  return area;
}

export function parseSelectedPart(input: unknown): SelectedPart {
  if (!isRecord(input) || typeof input.text !== "string") {
    throw new InvalidInputError({ key: "error.selection.none" });
  }
  const count = (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
  const unit = input.unit === null || input.unit === undefined ? null : count(input.unit);
  // A Unit that isn't one would read as no Unit, and widen the check to the whole Document.
  if (unit === undefined || unit === 0)
    throw new InvalidInputError({ key: "error.selection.none" });
  const linesBefore = count(input.linesBefore);
  const linesAfter = count(input.linesAfter);
  return {
    unit,
    text: input.text,
    ...(linesBefore !== undefined && { linesBefore }),
    ...(linesAfter !== undefined && { linesAfter }),
    ...(typeof input.before === "string" && { before: input.before }),
    ...(typeof input.after === "string" && { after: input.after }),
  };
}

export const STILL_PROCESSING: ReadonlySet<DocumentStatus> = new Set([
  "queued",
  "waiting-for-model",
  "embedding",
]);

/** The account's name, or "" where the OS can't say (`userInfo` throws for a user without one). */
export function accountName(): string {
  try {
    return userInfo().username;
  } catch (error) {
    console.warn("settings.accountName", error instanceof Error ? error.message : String(error));
    return "";
  }
}

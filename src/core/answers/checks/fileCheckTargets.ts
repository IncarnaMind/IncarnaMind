/**
 * What a check is of, as the rest of the core names it (#4170): a Note, a reply, or a version of a file or
 * a Canvas (`file:<id>`, ./fileChecks), which takes the file's or the Canvas's name and Folder and
 * opens as its tab.
 */
import { readFile } from "node:fs/promises";
import type * as Y from "yjs";
import { displayName } from "../../../shared/documentNames";
import { verificationOf } from "../../../shared/verification";
import { replyTurnIdOf } from "../../agents/askedChecks";
import {
  type CheckedDocument,
  DEFAULT_MIND_KIND,
  type Document,
  type LayoutChange,
  type Mind,
} from "../../api";
import { hashBytes } from "../../documents/files";
import { InvalidInputError, TranslatableError } from "../../errors";
import { type FileChecks, fileCheckIdOf } from "./fileChecks";

/** Validates an explicit Word check-comments choice on `ExportMindOptions` (#4170). */
export function exportCheckCommentsOf(options: unknown): boolean | undefined {
  if (typeof options !== "object" || options === null) return undefined;
  const value = (options as { checkComments?: unknown }).checkComments;
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new InvalidInputError({ key: "error.export.checkComments" });
  }
  return value;
}

export interface FileCheckTargetsOptions {
  fileChecks: Pick<FileChecks, "ofTarget" | "content">;
  document(documentId: string): Document | null;
  filePath?(documentId: string): Promise<string>;
  noteWordPackage?(mindId: string): Promise<Uint8Array>;
  folderOf(documentId: string): string | null;
  peekNote<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T;
  /** A reply's check (`reply:<turnId>`), as ./replyContent reads it. */
  peekReply<T>(targetId: string, look: (blocks: Y.XmlFragment) => T): T;
  noteTitle(mindId: string): string;
  /** A Canvas's name and Folder; null once it is removed. */
  canvas(canvasId: string): { title: string; folderId: string | null } | null;
}

export function createFileCheckTargets(options: FileCheckTargetsOptions) {
  const { fileChecks } = options;
  /** The Document a file's check reads; null for a Note, or a check taken back. */
  const documentOf = (targetId: string | null): Document | null => {
    const check = targetId === null ? null : fileChecks.ofTarget(targetId);
    return check?.kind === "document" ? options.document(check.itemId) : null;
  };
  /** What a file's or a Canvas's check is of, while it is there; null for a Note. */
  const itemOf = (targetId: string): { title: string; folderId: string | null } | null => {
    const check = fileCheckIdOf(targetId) === null ? null : fileChecks.ofTarget(targetId);
    if (!check) return null;
    if (check.kind === "canvas") return options.canvas(check.itemId);
    const document = options.document(check.itemId);
    return document
      ? { title: displayName(document), folderId: options.folderOf(document.id) }
      : null;
  };

  return {
    documentOf,
    /** Whether a file's or a Canvas's check is of something still there. */
    exists: (targetId: string): boolean => itemOf(targetId) !== null,
    /** The Folder a file's or a Canvas's check reads from. */
    folderOf: (targetId: string): string | null => itemOf(targetId)?.folderId ?? null,
    /** A check's document as it is now, a Note's, a file's or a reply's. */
    peek: <T>(targetId: string, look: (blocks: Y.XmlFragment) => T): T =>
      replyTurnIdOf(targetId) !== null
        ? options.peekReply(targetId, look)
        : fileCheckIdOf(targetId) === null
          ? options.peekNote(targetId, look)
          : fileChecks.content.read(targetId, look),
    title(targetId: string): string {
      if (replyTurnIdOf(targetId) !== null) return "";
      if (fileCheckIdOf(targetId) === null) return options.noteTitle(targetId);
      return itemOf(targetId)?.title ?? "";
    },
    /** A check as a check's Tools and records name it: the file's or the Canvas's Folder and name. */
    mind(targetId: string): Mind | undefined {
      const check = fileCheckIdOf(targetId) === null ? null : fileChecks.ofTarget(targetId);
      const item = check ? itemOf(targetId) : null;
      if (!check || !item) return undefined;
      return {
        id: targetId,
        title: item.title,
        autoTitle: "",
        kind: DEFAULT_MIND_KIND,
        createdAt: check.createdAt,
        updatedAt: check.updatedAt,
        folderId: item.folderId,
      };
    },
    /** A tab opened for a check is its file's or its Canvas's tab. */
    tabOf(change: LayoutChange): LayoutChange {
      if (change.type !== "open" || change.item.kind !== "mind") return change;
      const check = itemOf(change.item.mindId) && fileChecks.ofTarget(change.item.mindId);
      if (!check) return change;
      return check.kind === "canvas"
        ? { ...change, item: { kind: "canvas", canvasId: check.itemId } }
        : { ...change, item: { kind: "document", documentId: check.itemId } };
    },
    /** A Note reader extended so exports can read a checked Word file's document and package (#4170). */
    exportNotes<
      T extends {
        mind(mindId: unknown): Mind;
        read<R>(mindId: string, look: (blocks: Y.XmlFragment) => R): R;
        readSettings<R>(mindId: string, look: (settings: Y.Map<unknown>) => R): R;
      },
    >(notes: T) {
      return {
        mind: (mindId: unknown): Mind =>
          (typeof mindId === "string" && this.mind(mindId)) || notes.mind(mindId),
        read: <R>(mindId: string, look: (blocks: Y.XmlFragment) => R): R =>
          fileCheckIdOf(mindId) !== null
            ? fileChecks.content.read(mindId, look)
            : notes.read(mindId, look),
        readSettings: <R>(mindId: string, look: (settings: Y.Map<unknown>) => R): R =>
          fileCheckIdOf(mindId) !== null
            ? fileChecks.content.readSettings(mindId, look)
            : notes.readSettings(mindId, look),
        wordPackage: async (mindId: string): Promise<Uint8Array> => {
          const check = fileCheckIdOf(mindId) !== null ? fileChecks.ofTarget(mindId) : null;
          if (check?.kind !== "document") {
            if (options.noteWordPackage) return options.noteWordPackage(mindId);
            throw new TranslatableError({ key: "error.export.wordPackageMissing" });
          }
          if (options.filePath) {
            try {
              const bytes = await readFile(await options.filePath(check.itemId));
              if (hashBytes(bytes) === check.version) return bytes;
            } catch {
              // Missing or unreadable file: reported as a missing Word package below.
            }
          }
          throw new TranslatableError({ key: "error.export.wordPackageMissing" });
        },
      };
    },
    /** Stored Note state for a Note export; null for a file's check, which keeps no Note History. */
    noteStateOf: (mindId: unknown, read: (id: string) => Uint8Array): Uint8Array | null =>
      typeof mindId === "string" && fileCheckIdOf(mindId) === null ? read(mindId) : null,
    /**
     * What a check leaves out as its own source: a file check's Document, a Word import's
     * original, an earlier check Note's `verification.documentId`, and a duplicated Note's source.
     */
    originalOf(
      mindId: string,
      wordOriginal: CheckedDocument | null,
      duplicated: string | null,
    ): CheckedDocument | null {
      if (replyTurnIdOf(mindId) !== null) return null;
      if (fileCheckIdOf(mindId) !== null) {
        const document = documentOf(mindId);
        return document ? { documentIds: [document.id] } : null;
      }
      const verifiedDocId = options.peekNote(mindId, (blocks) => {
        const verification = blocks.doc ? verificationOf(blocks.doc) : null;
        return verification && !verification.canvas ? verification.documentId : null;
      });
      const documentIds = [
        ...new Set([
          ...(wordOriginal?.documentIds ?? []),
          ...(verifiedDocId !== null ? [verifiedDocId] : []),
        ]),
      ];
      const ownNoteMindIds =
        duplicated !== null
          ? [duplicated, ...(wordOriginal?.ownNoteMindIds ?? [])]
          : wordOriginal?.ownNoteMindIds;
      if (
        documentIds.length === 0 &&
        !wordOriginal?.contentHashes?.length &&
        !ownNoteMindIds?.length
      ) {
        return null;
      }
      return {
        ...(wordOriginal?.contentHashes && { contentHashes: wordOriginal.contentHashes }),
        ...(documentIds.length > 0 && { documentIds }),
        ...(ownNoteMindIds && { ownNoteMindIds }),
      };
    },
  };
}

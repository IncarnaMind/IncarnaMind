/**
 * What a check is of, as the rest of the core names it (#4170): a Note, a reply, or a version of a file or
 * a Canvas (`file:<id>`, ./fileChecks), which takes the file's or the Canvas's name and Folder and
 * opens as its tab.
 */
import type * as Y from "yjs";
import { displayName } from "../../../shared/documentNames";
import { DEFAULT_MIND_KIND, type Document, type LayoutChange, type Mind } from "../../api";
import { replyTurnIdOf } from "../../agents/askedChecks";
import { type FileChecks, fileCheckIdOf } from "./fileChecks";

export interface FileCheckTargetsOptions {
  fileChecks: Pick<FileChecks, "ofTarget" | "content">;
  document(documentId: string): Document | null;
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
  };
}

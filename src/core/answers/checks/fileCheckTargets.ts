/**
 * What a check is of, as the rest of the core names it (#4170): a Note, or a version of a file
 * (`file:<id>`, ./fileChecks), which takes its Document's name and Folder and opens as its tab.
 */
import type * as Y from "yjs";
import { displayName } from "../../../shared/documentNames";
import { DEFAULT_MIND_KIND, type Document, type LayoutChange, type Mind } from "../../api";
import { type FileChecks, fileCheckIdOf } from "./fileChecks";

export interface FileCheckTargetsOptions {
  fileChecks: Pick<FileChecks, "ofTarget" | "content">;
  document(documentId: string): Document | null;
  folderOf(documentId: string): string | null;
  peekNote<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T;
  noteTitle(mindId: string): string;
}

export function createFileCheckTargets(options: FileCheckTargetsOptions) {
  const { fileChecks } = options;
  /** The Document a file's check reads; null for a Note, or a check taken back. */
  const documentOf = (targetId: string | null): Document | null => {
    const check = targetId === null ? null : fileChecks.ofTarget(targetId);
    return check ? options.document(check.documentId) : null;
  };

  return {
    documentOf,
    /** A check's document as it is now, a Note's or a file's. */
    peek: <T>(targetId: string, look: (blocks: Y.XmlFragment) => T): T =>
      fileCheckIdOf(targetId) === null
        ? options.peekNote(targetId, look)
        : fileChecks.content.read(targetId, look),
    title(targetId: string): string {
      if (fileCheckIdOf(targetId) === null) return options.noteTitle(targetId);
      const document = documentOf(targetId);
      return document ? displayName(document) : "";
    },
    /** A file's check as a check's Tools and records name it: the file's Folder and name. */
    mind(targetId: string): Mind | undefined {
      const check = fileCheckIdOf(targetId) === null ? null : fileChecks.ofTarget(targetId);
      const document = check ? documentOf(targetId) : null;
      if (!check || !document) return undefined;
      return {
        id: targetId,
        title: displayName(document),
        autoTitle: "",
        kind: DEFAULT_MIND_KIND,
        createdAt: check.createdAt,
        updatedAt: check.updatedAt,
        folderId: options.folderOf(document.id),
      };
    },
    /** A tab opened for a file's check is its Document's tab. */
    tabOf(change: LayoutChange): LayoutChange {
      if (change.type !== "open" || change.item.kind !== "mind") return change;
      const document = documentOf(change.item.mindId);
      return document ? { ...change, item: { kind: "document", documentId: document.id } } : change;
    },
  };
}

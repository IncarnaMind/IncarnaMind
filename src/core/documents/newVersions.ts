import type { Document, NewVersionMade } from "../api";
import { InvalidInputError, isRecord, NotFoundError } from "../errors";
import type { CheckedFiles } from "./checkedFiles";
import { isLegacyCopy } from "./files";
import type { FileExchange } from "./libraryTypes";

export interface NewVersionsDependencies {
  dataDir: string;
  checkedFiles: Pick<CheckedFiles, "closest" | "checked">;
  /** Settles once every Document's text is fingerprinted. */
  textFingerprinted(): Promise<void>;
  documents: {
    getMany(ids: readonly string[]): Document[];
    newVersionFrom(documentId: string, path: string, exchange: FileExchange): Promise<boolean>;
  };
  isChecked(documentId: string): boolean;
  remove(documentId: string): void;
  restore(documentId: string): void;
  /** Says a Document is there after all, once its removal was undone with the write it was part of. */
  stillThere(documentId: string): void;
}

/**
 * A file just added that is the User's corrected draft of one they checked (#5011), or the newer
 * version of one a check's results rest on: that Document can take the file as its new version,
 * keeping its id, Folder, Tags and the results of the lines that didn't change, in place of the
 * one the add made. Only when the User asks.
 */
export function createNewVersions(deps: NewVersionsDependencies) {
  const live = (id: unknown): Document | undefined =>
    typeof id === "string" ? deps.documents.getMany([id])[0] : undefined;

  /** A file on its own: in a Linked folder both files are there, so they stay two. */
  const alone = (document: Document | undefined): document is Document =>
    document !== undefined &&
    document.web === null &&
    document.meetingMindId === null &&
    document.linkedFolderId === null &&
    document.ownFile === null &&
    document.handedBy === null &&
    document.fileStatus === "available" &&
    !isLegacyCopy(deps.dataDir, document.path);

  /** The Document an added file may be the new version of; null for none. */
  async function olderOf(addedId: unknown): Promise<Document | null> {
    await deps.textFingerprinted();
    const added = live(addedId);
    if (!alone(added) || deps.isChecked(added.id)) return null;
    const older = deps.checkedFiles.closest(
      { documentId: added.id, contentHash: added.contentHash },
      (id) => {
        const each = live(id);
        return (
          alone(each) &&
          each.id !== added.id &&
          each.kind === added.kind &&
          each.contentHash !== added.contentHash
        );
      },
    );
    return live(older) ?? null;
  }

  return {
    olderOf,

    async make(input: unknown): Promise<NewVersionMade> {
      const { documentId, addedId } = isRecord(input) ? input : {};
      const older = live(documentId);
      const added = live(addedId);
      if (!older || !added) throw new NotFoundError({ key: "error.document.notFound" });
      if (!alone(older) || !alone(added) || older.id === added.id || older.kind !== added.kind) {
        throw new InvalidInputError({ key: "error.document.notNewVersion" });
      }
      let removed = false;
      let taken = false;
      try {
        taken = await deps.documents.newVersionFrom(older.id, added.path, {
          replacing: added.id,
          before: () => {
            removed = true;
            deps.remove(added.id);
          },
        });
      } finally {
        if (removed && !taken) deps.stillThere(added.id);
      }
      if (!taken) throw new InvalidInputError({ key: "error.document.notNewVersion" });
      const now = live(older.id);
      if (!now) throw new NotFoundError({ key: "error.document.notFound" });
      return {
        document: now,
        addedId: added.id,
        before: older.path,
        checked: deps.checkedFiles.checked(older.id),
      };
    },

    /** Puts both files back: the Document on the file it was, and the one the add made. */
    async takeBack(input: unknown): Promise<void> {
      const { documentId, addedId, before } = isRecord(input) ? input : {};
      if (typeof before !== "string" || typeof addedId !== "string" || !live(documentId)) {
        throw new NotFoundError({ key: "error.document.notFound" });
      }
      const back = await deps.documents.newVersionFrom(documentId as string, before, {
        after: () => deps.restore(addedId),
      });
      if (!back) throw new InvalidInputError({ key: "error.document.olderGone" });
    },
  };
}

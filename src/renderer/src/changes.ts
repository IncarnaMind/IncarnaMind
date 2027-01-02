/**
 * The changes the undo stack takes back, each with the core call that undoes
 * it and the one that does it again (docs/designs/interaction-system.md, C.6):
 * a rename by the other name, a delete by `restore`. Each says what happened in the words of the undo
 * line, and what it was, for the Edit menu.
 */
import type {
  Document,
  ExpiredAudio,
  NewVersionMade,
  RestoreRef,
  RestoreResult,
} from "../../core/api";
import { useAllView } from "./allView";
import { core } from "./core";
import { languageNow } from "./i18n";
import type { Words } from "./lineNames";
import { formatCount } from "./linkedFolders";
import type { Translate } from "./objects";
import type { Undoable } from "./undo";

/** A name the User gave, or the words for what it is called when it has none. */
type Shown = string | Words;

const shownIn = (t: Translate, shown: Shown) => (typeof shown === "string" ? shown : shown(t));

/** What a restore says of a Meeting whose audio's day ended while its Note waited (#1253). */
export const expiredKey = (expired: ExpiredAudio) =>
  expired.memo
    ? expired.transcript
      ? "memos.audio.expired"
      : "memos.audio.expiredAlone"
    : expired.transcript
      ? "meetings.audio.expired"
      : "meetings.audio.expiredAlone";

/**
 * Sent to Recently deleted: undone by restoring it, done again by deleting it again.
 * Several are Documents, and are said by their count; one by its name.
 */
export function deleted(
  shown: Shown,
  refs: RestoreRef[],
  remove: () => Promise<unknown>,
  here?: { putBack(): void; takeOut(): void },
): Undoable {
  const count = refs.length;
  const counted = () => formatCount(count, languageNow());
  /** Whether the last Undo brought a Meeting back without its audio, and why (#1253). */
  let audio: RestoreResult = { audioLost: [], audioExpired: [] };
  // Undo puts the User back where they were, so a Mind's tabs come back; a restore from
  // Recently deleted leaves the window as it is.
  const restore = async () => {
    audio = await core.restore(refs, { reopen: true });
  };
  return {
    said: (t) =>
      count > 1
        ? t("object.deleted.documents", { count: counted() })
        : t("object.deleted", { name: shownIn(t, shown) }),
    name: (t) =>
      count > 1
        ? t("undo.name.delete.documents", { count: counted() })
        : t("undo.name.delete", { name: shownIn(t, shown) }),
    undo: async () => {
      if (!here) return restore();
      // Back on the page at once, as they went: the core follows, and a refusal takes them out again.
      here.putBack();
      try {
        await restore();
      } catch (error) {
        here.takeOut();
        throw error;
      }
    },
    undoneNote: () => {
      const [expired] = audio.audioExpired;
      const key =
        audio.audioLost.length > 0
          ? "meetings.audio.notRestored"
          : expired
            ? expiredKey(expired)
            : null;
      return key ? (t) => t(key, { name: shownIn(t, shown) }) : null;
    },
    redo: async () => {
      await remove();
    },
  };
}

/**
 * Documents added: undone by moving to Recently deleted those of the ones this add brought in that
 * are still its own, done again by bringing back exactly those. `take` says which it took.
 */
export function documentsAdded(
  ids: readonly string[],
  take: () => Promise<RestoreRef[]>,
): Undoable {
  let taken: RestoreRef[] = [];
  let added = new Set(ids);
  return {
    said: (t) =>
      t(added.size === 1 ? "undo.documentAdded.one" : "undo.documentsAdded", {
        count: formatCount(added.size, languageNow()),
      }),
    name: (t) => t("undo.name.addDocuments"),
    get addedDocuments() {
      return added;
    },
    takenBack: () =>
      taken.length === 0
        ? null
        : (t) =>
            t(taken.length === 1 ? "undo.documentRemoved.one" : "undo.documentsRemoved", {
              count: formatCount(taken.length, languageNow()),
            }),
    undo: async () => {
      taken = await take();
      const shown = useAllView.getState().batchIds;
      if (!shown) return;
      const removed = new Set(taken.map((ref) => ref.id));
      const left = [...shown].filter((id) => !removed.has(id));
      if (left.length !== shown.size) {
        useAllView.setState({ batchIds: left.length === 0 ? null : new Set(left) });
      }
    },
    redo: async () => {
      await core.restore(taken);
      // Some may have been deleted before the Undo: it brought back only the others.
      added = new Set(taken.map((ref) => ref.id));
    },
  };
}

/**
 * A checked file that took the file just added as its new version (#5011): undone by putting both
 * files back, done again by taking it once more. Its line offers the check of what changed.
 */
export function newVersionMade(
  before: string,
  made: NewVersionMade,
  { make, check }: { make: () => Promise<unknown>; check: (document: Document) => void },
): Undoable {
  const { document, addedId } = made;
  return {
    said: (t) =>
      document.name === before
        ? t("undo.newVersion", { name: before })
        : t("undo.newVersion.renamed", { name: before, document: document.name }),
    name: (t) => t("undo.newVersionOf", { name: before }),
    ...(made.checked && {
      also: {
        label: (t) => t("checks.file.checkNew"),
        testId: "check-new-version",
        run: () => check(document),
      },
    }),
    undo: () => core.takeBackNewVersion({ documentId: document.id, addedId, before: made.before }),
    redo: async () => {
      await make();
    },
  };
}

/** A folder linked: undone by unlinking it, which touches nothing on disk, done again by linking it again. */
export function folderLinked(
  shown: () => string,
  unlink: () => Promise<unknown>,
  link: () => Promise<unknown>,
  linkedFolderId: () => string,
): Undoable {
  return {
    linkedFolderId,
    said: (t) => t("undo.folderLinked", { name: shown() }),
    name: (t) => t("undo.name.linkFolder", { name: shown() }),
    takenBack: () => (t) => t("undo.folderUnlinked", { name: shown() }),
    undo: async () => {
      await unlink();
    },
    redo: async () => {
      await link();
    },
  };
}

/** A folder unlinked: undone by linking it again, which brings back what its files had, done again by unlinking it. */
export function folderUnlinked(
  name: string,
  link: () => Promise<unknown>,
  unlink: () => Promise<unknown>,
): Undoable {
  return {
    said: (t) => t("undo.folderUnlinked", { name }),
    name: (t) => t("undo.name.unlinkFolder", { name }),
    takenBack: () => (t) => t("undo.folderLinked", { name }),
    undo: async () => {
      await link();
    },
    redo: async () => {
      await unlink();
    },
  };
}

/** A Linked folder paused or resumed: undone and done again by setting it as it was and as it is. */
export function linkedFolderPaused(
  shown: string,
  paused: boolean,
  setPaused: (paused: boolean) => Promise<unknown>,
): Undoable {
  return {
    said: (t) =>
      t(paused ? "undo.linkedFolderPaused" : "undo.linkedFolderResumed", { name: shown }),
    name: (t) => t(paused ? "linkedFolders.pause" : "linkedFolders.resume"),
    undo: async () => {
      await setPaused(!paused);
    },
    redo: async () => {
      await setPaused(paused);
    },
  };
}

import {
  CONVERSATION_INDEX_FILE,
  type ConversationIndexFolder,
  type ConversationScopeNotice,
  formatConversationIndex,
  utf8BytesOf,
} from "./conversationFilesFormat";
import { NAME_COLLATOR } from "./conversationFilesLayout";

/**
 * Above this, INDEX.txt lists Folders and each Folder has its own INDEX.txt (#4392). Every
 * conversation is told to read INDEX.txt first: 16 KiB is about 4,000 to 5,000 tokens and about
 * 180 Documents, one small read for any program, where the full list for 2,000 Documents is about
 * 185 kB (some 50,000 tokens), more than one read returns in Claude Code.
 */
export const CONVERSATION_INDEX_SPLIT_BYTES = 16 * 1024;

type IndexInput = Parameters<typeof formatConversationIndex>[0];
type IndexDocument = IndexInput["documents"][number] & { readonly relPath: string };
type IndexUnready = IndexInput["unready"][number];
type IndexNote = IndexInput["notes"][number] & { readonly relPath: string };
type IndexOwnTranscript =
  | (Extract<NonNullable<IndexInput["ownTranscript"]>, { ready: true }> & {
      readonly relPath: string;
    })
  | Extract<NonNullable<IndexInput["ownTranscript"]>, { ready: false }>;

/** A Folder's own INDEX.txt, written after its Documents so it gives their laid-out sizes. */
export interface ConversationFolderListing {
  readonly relPath: string;
  readonly fullRelPath: string;
  render(sizes?: ReadonlyMap<string, number>): string;
}

interface FolderGroup {
  readonly dir: string;
  readonly label: string;
  readonly placePrefix?: string;
  readonly documents: IndexDocument[];
  readonly unready: IndexUnready[];
}

/**
 * Each entry with the size it was written at. Given the sizes written, a copy not among them was
 * withheld, as one taken away while it was read, and is not listed (#4392).
 */
const sized = <T extends { readonly relPath: string; readonly size: number }>(
  entries: readonly T[],
  sizes?: ReadonlyMap<string, number>,
): readonly T[] =>
  sizes
    ? entries.flatMap((each) => {
        const size = sizes.get(each.relPath);
        return size === undefined ? [] : [{ ...each, size }];
      })
    : entries;

/**
 * Chooses between one INDEX.txt listing every Document and a short one listing Folders, each with
 * its own INDEX.txt, by the full list's size in bytes (#4392).
 */
export function splitOwnTranscript<
  TDoc extends { readonly documentId: string },
  TUnready extends { readonly id: string },
>(
  transcriptId: string | null | undefined,
  documents: readonly TDoc[],
  unready: readonly TUnready[],
  pending?: TUnready | null,
): {
  readonly ownTranscript:
    | ({ readonly ready: true } & TDoc)
    | ({ readonly ready: false } & TUnready)
    | null;
  readonly documents: readonly TDoc[];
  readonly unready: readonly TUnready[];
} {
  const id = transcriptId ?? null;
  const readyDoc = id !== null ? (documents.find((doc) => doc.documentId === id) ?? null) : null;
  const unreadyDoc =
    id !== null && !readyDoc ? (unready.find((doc) => doc.id === id) ?? null) : null;
  return {
    ownTranscript: readyDoc
      ? { ready: true as const, ...readyDoc }
      : unreadyDoc
        ? { ready: false as const, ...unreadyDoc }
        : pending
          ? { ready: false as const, ...pending }
          : null,
    documents: readyDoc
      ? documents.filter((doc) => doc.documentId !== readyDoc.documentId)
      : documents,
    unready: unreadyDoc ? unready.filter((doc) => doc.id !== unreadyDoc.id) : unready,
  };
}

export function planConversationIndex(input: {
  readonly libraryDir: string;
  readonly nothingShared: boolean;
  readonly notSharedCount: number;
  readonly scopeNotice?: ConversationScopeNotice | null;
  readonly ownTranscript?: IndexOwnTranscript | null;
  readonly notes: readonly IndexNote[];
  readonly documents: readonly (IndexDocument & {
    readonly dir: string;
    readonly groupLabel?: string;
    readonly groupPlacePrefix?: string;
  })[];
  readonly unready: readonly (IndexUnready & {
    readonly dir: string;
    readonly groupLabel?: string;
    readonly groupPlacePrefix?: string;
  })[];
}): {
  readonly listings: readonly ConversationFolderListing[];
  renderIndex(sizes?: ReadonlyMap<string, number>): string;
} {
  const sizedTranscript = (sizes?: ReadonlyMap<string, number>) => {
    const t = input.ownTranscript;
    if (!t?.ready || !sizes) return t ?? null;
    const size = sizes.get(t.relPath);
    // Its copy withheld, as one taken away while it was read, it is not named (#4392).
    return size === undefined ? null : { ...t, size };
  };
  const flat = (sizes?: ReadonlyMap<string, number>) =>
    formatConversationIndex({
      nothingShared: input.nothingShared,
      notSharedCount: input.notSharedCount,
      scopeNotice: input.scopeNotice,
      ownTranscript: sizedTranscript(sizes),
      documents: sized(input.documents, sizes),
      notes: sized(input.notes, sizes),
      unready: input.unready,
    });
  if (utf8BytesOf(flat()) <= CONVERSATION_INDEX_SPLIT_BYTES) {
    return { listings: [], renderIndex: flat };
  }
  const groups = new Map<string, FolderGroup>();
  const groupOf = (dir: string, label: string, placePrefix?: string): FolderGroup => {
    let group = groups.get(dir);
    if (!group) {
      group = {
        dir,
        label,
        ...(placePrefix !== undefined && { placePrefix }),
        documents: [],
        unready: [],
      };
      groups.set(dir, group);
    }
    return group;
  };
  for (const doc of input.documents) {
    groupOf(doc.dir, doc.groupLabel ?? doc.folderLabel, doc.groupPlacePrefix).documents.push(doc);
  }
  for (const doc of input.unready) {
    groupOf(doc.dir, doc.groupLabel ?? doc.folderLabel, doc.groupPlacePrefix).unready.push(doc);
  }
  const sorted = [...groups.values()].sort(
    (a, b) => NAME_COLLATOR.compare(a.label, b.label) || NAME_COLLATOR.compare(a.dir, b.dir),
  );
  const listings = sorted.map((group) => {
    const relPath = `${group.dir}/${CONVERSATION_INDEX_FILE}`;
    return {
      group,
      relPath,
      fullRelPath: `${input.libraryDir}/${relPath}`,
      render: (sizes?: ReadonlyMap<string, number>) =>
        formatConversationIndex({
          nothingShared: false,
          notSharedCount: 0,
          documents: sized(group.documents, sizes),
          notes: [],
          unready: group.unready,
        }),
    };
  });
  return {
    listings: listings.map(({ relPath, fullRelPath, render }) => ({
      relPath,
      fullRelPath,
      render,
    })),
    renderIndex(sizes) {
      const folders: ConversationIndexFolder[] = listings.map(({ group, fullRelPath }) => ({
        fullRelPath,
        label: group.label,
        ...(group.placePrefix !== undefined && { placePrefix: group.placePrefix }),
        documents: group.documents.length,
        notReady: group.unready.length,
        size: sized(group.documents, sizes).reduce((sum, doc) => sum + doc.size, 0),
      }));
      return formatConversationIndex({
        nothingShared: input.nothingShared,
        notSharedCount: input.notSharedCount,
        scopeNotice: input.scopeNotice,
        ownTranscript: sizedTranscript(sizes),
        documents: input.documents,
        notes: sized(input.notes, sizes),
        unready: input.unready,
        folders,
      });
    },
  };
}

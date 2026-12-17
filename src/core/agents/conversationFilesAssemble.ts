/** Builds a conversation's file plan from laid-out entries, and narrows it without renaming (#4392). */
import type { ConversationFileSyncItem } from "./conversationFilesAdapter";
import {
  type ConversationScopeNotice,
  conversationIndexRel,
  foldFileKey,
} from "./conversationFilesFormat";
import { planConversationIndex, splitOwnTranscript } from "./conversationFilesIndex";
import type {
  ConversationFileEntry,
  ConversationFileLookup,
  ConversationFilePlan,
  ConversationFileUnreadyMeta,
} from "./conversationFilesPlan";

export interface UnreadyLine {
  readonly name: string;
  readonly kind: string;
  readonly id: string;
  readonly folderLabel: string;
  readonly dir: string;
  readonly reason: ConversationFileUnreadyMeta["reason"];
}

/** A Document's entry with the folder it is laid out in, which a split index groups by. */
export type DocEntry = Extract<ConversationFileEntry, { kind: "document" }> & {
  readonly dir: string;
};
export type NoteEntry = Extract<ConversationFileEntry, { kind: "note" }>;
interface PlanLookups {
  readonly byPath: Map<string, ConversationFileLookup>;
  readonly byPathLower: Map<string, ConversationFileLookup>;
}

const register = (lookups: PlanLookups, fullRelPath: string, target: ConversationFileLookup) => {
  lookups.byPath.set(fullRelPath, target);
  lookups.byPathLower.set(foldFileKey(fullRelPath), target);
};

const entryOf = ({ dir: _dir, ...entry }: DocEntry): ConversationFileEntry => entry;

export function lookupsOf(
  libraryDir: string,
  docEntries: readonly DocEntry[],
  noteEntries: readonly NoteEntry[],
): PlanLookups {
  const lookups: PlanLookups = { byPath: new Map(), byPathLower: new Map() };
  const indexRel = conversationIndexRel(libraryDir);
  register(lookups, indexRel, { kind: "index", fullRelPath: indexRel });
  for (const doc of docEntries) {
    register(lookups, doc.fullRelPath, {
      kind: "document",
      documentId: doc.documentId,
      name: doc.name,
      contentHash: doc.contentHash,
      fullRelPath: doc.fullRelPath,
      ...(doc.incomplete && { incomplete: true }),
    });
  }
  for (const note of noteEntries) {
    register(lookups, note.fullRelPath, {
      kind: "note",
      mindId: note.mindId,
      title: note.title,
      fullRelPath: note.fullRelPath,
    });
  }
  return lookups;
}

export function assemblePlan(input: {
  readonly libraryDir: string;
  readonly docEntries: readonly DocEntry[];
  readonly noteEntries: readonly NoteEntry[];
  readonly unready: readonly UnreadyLine[];
  readonly notSharedCount: number;
  readonly nothingShared: boolean;
  readonly scopeNotice?: ConversationScopeNotice | null;
  readonly ownTranscriptId?: string | null;
  readonly lookups: PlanLookups;
  readonly folderNames: ReadonlyMap<string, string>;
}): ConversationFilePlan {
  const { libraryDir, docEntries, noteEntries, unready, lookups, folderNames } = input;
  const {
    ownTranscript,
    documents: scopeDocs,
    unready: scopeUnready,
  } = splitOwnTranscript(input.ownTranscriptId, docEntries, unready);
  const index = planConversationIndex({
    libraryDir,
    nothingShared: input.nothingShared,
    notSharedCount: input.notSharedCount,
    scopeNotice: input.scopeNotice,
    ownTranscript,
    notes: noteEntries,
    documents: scopeDocs,
    unready: scopeUnready,
  });
  for (const listing of index.listings) {
    register(lookups, listing.fullRelPath, { kind: "index", fullRelPath: listing.fullRelPath });
  }
  const renderIndex = (sizes?: ReadonlyMap<string, number>): string => index.renderIndex(sizes);
  let cachedIndexText: string | undefined;
  return {
    libraryDir,
    entries: [...docEntries.map(entryOf), ...noteEntries],
    get indexText(): string {
      cachedIndexText ??= renderIndex();
      return cachedIndexText;
    },
    renderIndex,
    listings: index.listings,
    byPath: lookups.byPath,
    byPathLower: lookups.byPathLower,
    folderNames,
    narrowed: (keep, shared) =>
      assemblePlan({
        ...input,
        ...(shared && {
          notSharedCount: shared.notSharedCount,
          nothingShared: shared.nothingShared,
        }),
        docEntries: docEntries.filter((doc) => keep({ documentId: doc.documentId })),
        noteEntries: noteEntries.filter((note) => keep({ mindId: note.mindId })),
        unready: unready.filter((doc) => keep({ documentId: doc.id })),
      }),
  };
}

/** What the store lays out for a plan: every copy, then each Folder's own INDEX.txt. */
export function syncItemsOf(
  plan: ConversationFilePlan,
  readEntry: (entry: ConversationFileEntry) => string,
): ConversationFileSyncItem[] {
  return [
    ...plan.entries.map((entry) => ({
      relPath: entry.relPath,
      contentKey: entry.contentKey,
      readContent: () => readEntry(entry),
    })),
    ...plan.listings.map((listing) => ({
      relPath: listing.relPath,
      contentKey: "",
      readContent: () => listing.render(),
      listing: (sizes: ReadonlyMap<string, number>) => listing.render(sizes),
    })),
  ];
}

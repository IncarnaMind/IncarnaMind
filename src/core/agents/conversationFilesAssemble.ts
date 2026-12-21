/** Builds a conversation's file plan from laid-out entries, and narrows it without renaming (#4392). */
import type { DocumentKind } from "../api";
import type { UnitsReadPace } from "../documents/unitsInPages";
import type { ConversationFileSyncItem } from "./conversationFilesAdapter";
import {
  type ConversationScopeNotice,
  conversationIndexRel,
  foldFileKey,
} from "./conversationFilesFormat";
import { planConversationIndex, splitOwnTranscript } from "./conversationFilesIndex";
import { NAME_COLLATOR } from "./conversationFilesLayout";
import type {
  ConversationDocPlace,
  LiveTranscriptStatus,
  MeetingTranscriptMeta,
} from "./conversationFilesMeeting";
import { readTranscriptKey } from "./conversationFilesMeeting";
import type {
  ConversationFileEntry,
  ConversationFileLookup,
  ConversationFilePlan,
  ConversationFileUnreadyMeta,
} from "./conversationFilesPlan";

export interface PendingLiveOwnTranscript {
  readonly name: string;
  readonly kind: DocumentKind;
  readonly folderId: string | null;
  readonly meeting: MeetingTranscriptMeta;
  readonly live: LiveTranscriptStatus;
}

export interface UnreadyLine {
  readonly name: string;
  readonly kind: string;
  readonly id: string;
  readonly folderLabel: string;
  readonly placeLabel?: string;
  readonly live?: LiveTranscriptStatus;
  readonly dir: string;
  readonly groupLabel?: string;
  readonly groupPlacePrefix?: string;
  readonly reason: ConversationFileUnreadyMeta["reason"];
}

export function buildUnreadyLines(
  unreadyDocuments: readonly ConversationFileUnreadyMeta[],
  placeOf: (doc: ConversationFileUnreadyMeta) => ConversationDocPlace,
): UnreadyLine[] {
  return unreadyDocuments
    .map((doc) => {
      const place = placeOf(doc);
      return {
        name: doc.name,
        kind: doc.kind,
        id: doc.id,
        folderLabel: place.folderLabel,
        ...(place.placeLabel !== undefined && { placeLabel: place.placeLabel }),
        ...(doc.live && { live: doc.live }),
        dir: place.dir,
        ...(place.groupLabel !== undefined && { groupLabel: place.groupLabel }),
        ...(place.groupPlacePrefix !== undefined && { groupPlacePrefix: place.groupPlacePrefix }),
        reason: doc.reason,
      };
    })
    .sort(
      (a, b) =>
        NAME_COLLATOR.compare(a.folderLabel, b.folderLabel) ||
        NAME_COLLATOR.compare(a.name, b.name) ||
        NAME_COLLATOR.compare(a.id, b.id),
    );
}

export function pendingOwnTranscriptLine(
  pending: PendingLiveOwnTranscript | null | undefined,
  placeOf: (doc: PendingLiveOwnTranscript) => ConversationDocPlace,
): UnreadyLine | null {
  if (!pending) return null;
  const place = placeOf(pending);
  return {
    name: pending.name,
    kind: pending.kind,
    id: "",
    folderLabel: place.folderLabel,
    ...(place.placeLabel !== undefined && { placeLabel: place.placeLabel }),
    live: pending.live,
    dir: place.dir,
    reason: "reading",
  };
}

/** A Document's entry with the folder it is laid out in, which a split index groups by. */
export type DocEntry = Extract<ConversationFileEntry, { kind: "document" }> & {
  readonly dir: string;
  readonly placeLabel?: string;
  readonly live?: LiveTranscriptStatus;
  readonly groupLabel?: string;
  readonly groupPlacePrefix?: string;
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

const entryOf = ({
  dir: _dir,
  placeLabel: _placeLabel,
  live: _live,
  groupLabel: _groupLabel,
  groupPlacePrefix: _groupPlacePrefix,
  ...entry
}: DocEntry): ConversationFileEntry => entry;

export function lookupsOf(
  libraryDir: string,
  docEntries: readonly DocEntry[],
  noteEntries: readonly NoteEntry[],
): PlanLookups {
  const lookups: PlanLookups = { byPath: new Map(), byPathLower: new Map() };
  const indexRel = conversationIndexRel(libraryDir);
  register(lookups, indexRel, { kind: "index", fullRelPath: indexRel });
  for (const doc of docEntries) {
    const readKey = readTranscriptKey(doc.contentKey);
    register(lookups, doc.fullRelPath, {
      kind: "document",
      documentId: doc.documentId,
      name: doc.name,
      contentHash: doc.contentHash,
      fullRelPath: doc.fullRelPath,
      ...(doc.incomplete && { incomplete: true }),
      ...(readKey !== null && { readTranscriptKey: readKey }),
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
  readonly pendingOwnTranscript?: UnreadyLine | null;
  readonly lookups: PlanLookups;
  readonly folderNames: ReadonlyMap<string, string>;
}): ConversationFilePlan {
  const { libraryDir, docEntries, noteEntries, unready, lookups, folderNames } = input;
  const {
    ownTranscript,
    documents: scopeDocs,
    unready: scopeUnready,
  } = splitOwnTranscript(input.ownTranscriptId, docEntries, unready, input.pendingOwnTranscript);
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
          ...(shared.nothingShared || shared.ownNoteReachable === false
            ? { pendingOwnTranscript: null }
            : {}),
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
  /** A Document's text a part at a time (#4392), as `readContentInPages` gives it. */
  readDocumentInPages?: (
    entry: Extract<ConversationFileEntry, { kind: "document" }>,
    pace: UnitsReadPace,
  ) => Promise<string | null | undefined>,
): ConversationFileSyncItem[] {
  return [
    ...plan.entries.map((entry) => ({
      relPath: entry.relPath,
      contentKey: entry.contentKey,
      readContent: () => readEntry(entry),
      ...(readDocumentInPages &&
        entry.kind === "document" && {
          readContentInPages: (pace: UnitsReadPace) => readDocumentInPages(entry, pace),
        }),
    })),
    ...plan.listings.map((listing) => ({
      relPath: listing.relPath,
      contentKey: "",
      readContent: () => listing.render(),
      listing: (sizes: ReadonlyMap<string, number>) => listing.render(sizes),
    })),
  ];
}

/** Paths laid out under `before` that `after` no longer keeps. */
export function gonePathsOf(before: ConversationFilePlan, after: ConversationFilePlan): string[] {
  const kept = new Set([...after.entries, ...after.listings].map((each) => each.relPath));
  return [...before.entries, ...before.listings]
    .map((each) => each.relPath)
    .filter((relPath) => !kept.has(relPath));
}

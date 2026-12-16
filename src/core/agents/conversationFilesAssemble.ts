/** Builds a conversation's file plan from laid-out entries, and narrows it without renaming (#4392). */
import {
  conversationIndexRel,
  foldFileKey,
  formatConversationIndex,
} from "./conversationFilesFormat";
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
  readonly reason: ConversationFileUnreadyMeta["reason"];
}

export type DocEntry = Extract<ConversationFileEntry, { kind: "document" }>;
export type NoteEntry = Extract<ConversationFileEntry, { kind: "note" }>;
type PlanLookups = Pick<ConversationFilePlan, "byPath" | "byPathLower">;

export function lookupsOf(
  libraryDir: string,
  docEntries: readonly DocEntry[],
  noteEntries: readonly NoteEntry[],
): PlanLookups {
  const byPath = new Map<string, ConversationFileLookup>();
  const byPathLower = new Map<string, ConversationFileLookup>();
  const register = (fullRelPath: string, target: ConversationFileLookup) => {
    byPath.set(fullRelPath, target);
    byPathLower.set(foldFileKey(fullRelPath), target);
  };
  const indexRel = conversationIndexRel(libraryDir);
  register(indexRel, { kind: "index", fullRelPath: indexRel });
  for (const doc of docEntries) {
    register(doc.fullRelPath, {
      kind: "document",
      documentId: doc.documentId,
      name: doc.name,
      contentHash: doc.contentHash,
      fullRelPath: doc.fullRelPath,
    });
  }
  for (const note of noteEntries) {
    register(note.fullRelPath, {
      kind: "note",
      mindId: note.mindId,
      title: note.title,
      fullRelPath: note.fullRelPath,
    });
  }
  return { byPath, byPathLower };
}

export function assemblePlan(input: {
  readonly libraryDir: string;
  readonly docEntries: readonly DocEntry[];
  readonly noteEntries: readonly NoteEntry[];
  readonly unready: readonly UnreadyLine[];
  readonly notSharedCount: number;
  readonly nothingShared: boolean;
  readonly lookups: PlanLookups;
}): ConversationFilePlan {
  const { libraryDir, docEntries, noteEntries, unready, lookups } = input;
  const renderIndex = (sizes?: ReadonlyMap<string, number>): string =>
    formatConversationIndex({
      nothingShared: input.nothingShared,
      notSharedCount: input.notSharedCount,
      documents: sizes
        ? docEntries.map((doc) => ({ ...doc, size: sizes.get(doc.relPath) ?? doc.size }))
        : docEntries,
      notes: sizes
        ? noteEntries.map((note) => ({ ...note, size: sizes.get(note.relPath) ?? note.size }))
        : noteEntries,
      unready,
    });
  let cachedIndexText: string | undefined;
  return {
    libraryDir,
    entries: [...docEntries, ...noteEntries],
    get indexText(): string {
      cachedIndexText ??= renderIndex();
      return cachedIndexText;
    },
    renderIndex,
    byPath: lookups.byPath,
    byPathLower: lookups.byPathLower,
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

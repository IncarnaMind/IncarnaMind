import type { DocumentKind } from "../api";
import type { ConversationFilePathBinding } from "./conversationFilesAdapter";
import {
  assemblePlan,
  buildUnreadyLines,
  type DocEntry,
  lookupsOf,
  type NoteEntry,
  type PendingLiveOwnTranscript,
  pendingOwnTranscriptLine,
} from "./conversationFilesAssemble";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_LIBRARY_DIR,
  type ConversationFileLookup,
  type ConversationScopeNotice,
  DEFAULT_MAX_DIR_CHARS,
  DEFAULT_MAX_REL_PATH_CHARS,
  foldFileKey,
  sanitizeFileSegment,
} from "./conversationFilesFormat";
import type { ConversationFolderListing } from "./conversationFilesIndex";
import {
  claimUniqueName,
  type FolderDirMeta,
  NAME_COLLATOR,
  reclaimDocumentFileName,
  reservePreviousDocumentPaths,
  resolveFolderDirs,
} from "./conversationFilesLayout";
import {
  CONVERSATION_MEETINGS_DIR,
  isMeetingDocument,
  type LiveTranscriptStatus,
  type MeetingTranscriptMeta,
  resolveDocPlace,
} from "./conversationFilesMeeting";

export {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
  type ConversationFileLookup,
  formatDocumentUnitsText,
  lookupConversationFile,
  sanitizeFileSegment,
} from "./conversationFilesFormat";
export type { PendingLiveOwnTranscript };

const TXT_EXTENSION = /\.txt$/i;

export type ConversationFileFolderMeta = FolderDirMeta;

export interface ConversationFileDocMeta {
  readonly id: string;
  readonly name: string;
  readonly kind: DocumentKind;
  readonly folderId: string | null;
  readonly meeting?: MeetingTranscriptMeta;
  readonly live?: LiveTranscriptStatus;
  readonly contentHash: string;
  readonly contentKey: string;
  readonly size: number;
  readonly notRead?: string;
  readonly incomplete?: boolean;
}

export interface ConversationFileUnreadyMeta {
  readonly id: string;
  readonly name: string;
  readonly kind: DocumentKind;
  readonly folderId: string | null;
  readonly meeting?: MeetingTranscriptMeta;
  readonly live?: LiveTranscriptStatus;
  readonly reason: "reading" | "no-text" | "failed" | "missing";
}

export interface ConversationFileNoteMeta {
  readonly id: string;
  readonly title: string;
  readonly folderId: string | null;
  readonly contentKey: string;
  readonly size: number;
}

export type ConversationFileEntry =
  | {
      readonly kind: "document";
      readonly documentId: string;
      readonly name: string;
      readonly documentKind: DocumentKind;
      readonly folderLabel: string;
      readonly contentHash: string;
      readonly contentKey: string;
      readonly size: number;
      readonly relPath: string;
      readonly fullRelPath: string;
      readonly notRead?: string;
      readonly incomplete?: boolean;
    }
  | {
      readonly kind: "note";
      readonly mindId: string;
      readonly title: string;
      readonly folderLabel: string;
      readonly contentKey: string;
      readonly size: number;
      readonly relPath: string;
      readonly fullRelPath: string;
    };

export interface ConversationFilePlan {
  readonly libraryDir: string;
  readonly entries: readonly ConversationFileEntry[];
  readonly indexText: string;
  renderIndex(sizes?: ReadonlyMap<string, number>): string;
  /** Each Folder's own INDEX.txt when the full list is too long for one (#4392). */
  readonly listings: readonly ConversationFolderListing[];
  readonly byPath: ReadonlyMap<string, ConversationFileLookup>;
  readonly byPathLower: ReadonlyMap<string, ConversationFileLookup>;
  /**
   * The same plan without the Documents and Notes `keep` refuses, every other path unchanged, so a
   * copy that left reach goes without renaming the copies the program may be reading. A path that
   * went still looks up to its Document, so a quote from it answers as it did before (#4392).
   */
  narrowed(
    keep: (target: { documentId?: string; mindId?: string }) => boolean,
    shared?: {
      readonly notSharedCount: number;
      readonly nothingShared: boolean;
      readonly ownNoteReachable?: boolean;
    },
  ): ConversationFilePlan;
}

export function planConversationFiles(input: {
  readonly libraryDir?: string;
  readonly maxRelPathChars?: number;
  readonly maxDirChars?: number;
  readonly folders: readonly ConversationFileFolderMeta[];
  readonly documents: readonly ConversationFileDocMeta[];
  readonly unreadyDocuments: readonly ConversationFileUnreadyMeta[];
  readonly notes: readonly ConversationFileNoteMeta[];
  readonly notSharedCount: number;
  readonly nothingShared: boolean;
  readonly scopeNotice?: ConversationScopeNotice | null;
  readonly ownTranscriptId?: string | null;
  readonly pendingOwnTranscript?: PendingLiveOwnTranscript | null;
  /** Earlier relPath -> Document bindings for this conversation so no other Document steals a path (#4392). */
  readonly previousBindings?: Readonly<Record<string, ConversationFilePathBinding>>;
  /** Extra paths reserved by unrecognized manifest bindings so no new Document takes them (#4392). */
  readonly reservedPaths?: readonly string[];
}): ConversationFilePlan {
  const libraryDir = input.libraryDir ?? CONVERSATION_LIBRARY_DIR;
  const maxRelPathChars = Math.max(24, input.maxRelPathChars ?? DEFAULT_MAX_REL_PATH_CHARS);
  const maxDirChars = Math.max(
    12,
    Math.min(input.maxDirChars ?? DEFAULT_MAX_DIR_CHARS, maxRelPathChars - 13),
  );
  const isMeetingDoc = (doc: { readonly id?: string; readonly meeting?: MeetingTranscriptMeta }) =>
    isMeetingDocument(doc, input.ownTranscriptId);
  const needUnfiled =
    input.documents.some((doc) => doc.folderId === null && !isMeetingDoc(doc)) ||
    input.unreadyDocuments.some((doc) => doc.folderId === null && !isMeetingDoc(doc)) ||
    input.notes.some((note) => note.folderId === null);
  const takenByDir = new Map<string, Set<string>>();
  const nextSuffixByDir = new Map<string, Map<string, number>>();
  const takenIn = (dir: string) => {
    const key = foldFileKey(dir);
    let set = takenByDir.get(key);
    if (!set) {
      // Kept free in every folder so a Folder's own INDEX.txt never takes a Document's name.
      set = new Set<string>([foldFileKey(CONVERSATION_INDEX_FILE)]);
      takenByDir.set(key, set);
    }
    return set;
  };
  const nextIn = (dir: string) => {
    const key = foldFileKey(dir);
    let map = nextSuffixByDir.get(key);
    if (!map) {
      map = new Map<string, number>();
      nextSuffixByDir.set(key, map);
    }
    return map;
  };
  const { dirOf, labelOf, unfiledDir } = resolveFolderDirs(
    input.folders,
    needUnfiled,
    takenIn,
    maxDirChars,
  );
  const needsMeetingDir = (doc: {
    readonly id?: string;
    readonly folderId: string | null;
    readonly meeting?: MeetingTranscriptMeta;
  }) => (doc.folderId === null || !dirOf.has(doc.folderId)) && isMeetingDoc(doc);
  const needMeetings =
    input.documents.some(needsMeetingDir) ||
    input.unreadyDocuments.some(needsMeetingDir) ||
    (input.pendingOwnTranscript != null && needsMeetingDir(input.pendingOwnTranscript));
  const meetingsDir = needMeetings
    ? claimUniqueName(takenIn(""), CONVERSATION_MEETINGS_DIR, "", maxDirChars)
    : CONVERSATION_MEETINGS_DIR;
  const dirOfFolder = (folderId: string | null) =>
    folderId !== null ? (dirOf.get(folderId) ?? unfiledDir) : unfiledDir;
  const labelOfFolder = (folderId: string | null) =>
    folderId !== null ? (labelOf.get(folderId) ?? "Not in a Folder") : "Not in a Folder";
  const placeCtx = {
    dirOf,
    labelOf,
    unfiledDir,
    meetingsDir,
    ownTranscriptId: input.ownTranscriptId,
  };
  const placeOfDoc = (doc: Parameters<typeof resolveDocPlace>[0]) => resolveDocPlace(doc, placeCtx);

  const sortedDocs = input.documents
    .map((doc) => ({ doc, place: placeOfDoc(doc) }))
    .sort(
      (a, b) =>
        NAME_COLLATOR.compare(a.place.folderLabel, b.place.folderLabel) ||
        NAME_COLLATOR.compare(a.doc.name, b.doc.name) ||
        NAME_COLLATOR.compare(a.doc.id, b.doc.id),
    );
  const sortedNotes = input.notes
    .map((note) => ({ note, folderLabel: labelOfFolder(note.folderId) }))
    .sort(
      (a, b) =>
        NAME_COLLATOR.compare(a.folderLabel, b.folderLabel) ||
        NAME_COLLATOR.compare(a.note.title, b.note.title) ||
        NAME_COLLATOR.compare(a.note.id, b.note.id),
    );

  const docEntries: DocEntry[] = [];
  const noteEntries: NoteEntry[] = [];

  const priorByDoc = reservePreviousDocumentPaths(
    input.previousBindings,
    takenIn,
    input.reservedPaths,
  );
  const reclaimedInDir = new Map<string, Set<string>>();
  const reclaimedSet = (dir: string) => {
    const key = foldFileKey(dir);
    let set = reclaimedInDir.get(key);
    if (!set) {
      set = new Set<string>();
      reclaimedInDir.set(key, set);
    }
    return set;
  };

  for (const { doc, place } of sortedDocs) {
    const { dir, folderLabel, placeLabel, groupLabel, groupPlacePrefix } = place;
    const maxFileChars = Math.max(12, maxRelPathChars - dir.length - 1);
    const baseName = sanitizeFileSegment(doc.name.replace(TXT_EXTENSION, ""), "document");
    const fileName =
      reclaimDocumentFileName(
        priorByDoc.get(doc.id),
        dir,
        baseName,
        maxFileChars,
        reclaimedSet(dir),
      ) ?? claimUniqueName(takenIn(dir), baseName, ".txt", maxFileChars, nextIn(dir));
    const relPath = `${dir}/${fileName}`;
    const fullRelPath = `${libraryDir}/${relPath}`;
    const incomplete = doc.incomplete === true || Boolean(doc.notRead);
    const entry: DocEntry = {
      kind: "document",
      documentId: doc.id,
      name: doc.name,
      documentKind: doc.kind,
      folderLabel,
      ...(placeLabel !== undefined && { placeLabel }),
      ...(doc.live && { live: doc.live }),
      ...(groupLabel !== undefined && { groupLabel }),
      ...(groupPlacePrefix !== undefined && { groupPlacePrefix }),
      contentHash: doc.contentHash,
      contentKey: doc.contentKey,
      size: doc.size,
      relPath,
      fullRelPath,
      ...(doc.notRead !== undefined && { notRead: doc.notRead }),
      ...(incomplete && { incomplete: true }),
      dir,
    };
    docEntries.push(entry);
  }

  for (const { note, folderLabel } of sortedNotes) {
    const dir = dirOfFolder(note.folderId);
    const maxFileChars = Math.max(12, maxRelPathChars - dir.length - 1);
    const title = note.title.trim() || "Untitled";
    const baseName = sanitizeFileSegment(title.replace(TXT_EXTENSION, ""), "note");
    const fileName = claimUniqueName(takenIn(dir), baseName, ".txt", maxFileChars, nextIn(dir));
    const relPath = `${dir}/${fileName}`;
    const fullRelPath = `${libraryDir}/${relPath}`;
    const entry: NoteEntry = {
      kind: "note",
      mindId: note.id,
      title,
      folderLabel,
      contentKey: note.contentKey,
      size: note.size,
      relPath,
      fullRelPath,
    };
    noteEntries.push(entry);
  }

  return assemblePlan({
    libraryDir,
    docEntries,
    noteEntries,
    unready: buildUnreadyLines(input.unreadyDocuments, placeOfDoc),
    notSharedCount: input.notSharedCount,
    nothingShared: input.nothingShared,
    scopeNotice: input.scopeNotice,
    ownTranscriptId: input.ownTranscriptId,
    pendingOwnTranscript: pendingOwnTranscriptLine(input.pendingOwnTranscript, placeOfDoc),
    lookups: lookupsOf(libraryDir, docEntries, noteEntries),
  });
}

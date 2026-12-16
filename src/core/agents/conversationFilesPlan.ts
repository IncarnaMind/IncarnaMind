import type { DocumentKind } from "../api";
import type { ConversationFilePathBinding } from "./conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_LIBRARY_DIR,
  type ConversationFileLookup,
  type ConversationScopeNotice,
  conversationIndexRel,
  DEFAULT_MAX_DIR_CHARS,
  DEFAULT_MAX_REL_PATH_CHARS,
  foldFileKey,
  sanitizeFileSegment,
} from "./conversationFilesFormat";
import {
  type ConversationFolderListing,
  planConversationIndex,
  splitOwnTranscript,
} from "./conversationFilesIndex";
import {
  claimUniqueName,
  type FolderDirMeta,
  NAME_COLLATOR,
  reclaimDocumentFileName,
  reservePreviousDocumentPaths,
  resolveFolderDirs,
} from "./conversationFilesLayout";

export {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
  type ConversationFileLookup,
  formatDocumentUnitsText,
  lookupConversationFile,
  sanitizeFileSegment,
} from "./conversationFilesFormat";

const TXT_EXTENSION = /\.txt$/i;

export type ConversationFileFolderMeta = FolderDirMeta;

export interface ConversationFileDocMeta {
  readonly id: string;
  readonly name: string;
  readonly kind: DocumentKind;
  readonly folderId: string | null;
  readonly contentHash: string;
  readonly contentKey: string;
  readonly size: number;
}

export interface ConversationFileUnreadyMeta {
  readonly id: string;
  readonly name: string;
  readonly kind: DocumentKind;
  readonly folderId: string | null;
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
  const indexRel = conversationIndexRel(libraryDir);
  const needUnfiled =
    input.documents.some((doc) => doc.folderId === null) ||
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

  const dirOfFolder = (folderId: string | null) =>
    folderId !== null ? (dirOf.get(folderId) ?? unfiledDir) : unfiledDir;
  const labelOfFolder = (folderId: string | null) =>
    folderId !== null ? (labelOf.get(folderId) ?? "Not in a Folder") : "Not in a Folder";

  const sortedDocs = input.documents
    .map((doc) => ({ doc, folderLabel: labelOfFolder(doc.folderId) }))
    .sort(
      (a, b) =>
        NAME_COLLATOR.compare(a.folderLabel, b.folderLabel) ||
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

  const entries: ConversationFileEntry[] = [];
  const docEntries: (Extract<ConversationFileEntry, { kind: "document" }> & { dir: string })[] = [];
  const noteEntries: Extract<ConversationFileEntry, { kind: "note" }>[] = [];
  const byPath = new Map<string, ConversationFileLookup>();
  const byPathLower = new Map<string, ConversationFileLookup>();

  const register = (fullRelPath: string, target: ConversationFileLookup) => {
    byPath.set(fullRelPath, target);
    byPathLower.set(foldFileKey(fullRelPath), target);
  };
  register(indexRel, { kind: "index", fullRelPath: indexRel });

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

  for (const { doc, folderLabel } of sortedDocs) {
    const dir = dirOfFolder(doc.folderId);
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
    const entry: Extract<ConversationFileEntry, { kind: "document" }> = {
      kind: "document",
      documentId: doc.id,
      name: doc.name,
      documentKind: doc.kind,
      folderLabel,
      contentHash: doc.contentHash,
      contentKey: doc.contentKey,
      size: doc.size,
      relPath,
      fullRelPath,
    };
    entries.push(entry);
    docEntries.push({ ...entry, dir });
    register(fullRelPath, {
      kind: "document",
      documentId: doc.id,
      name: doc.name,
      contentHash: doc.contentHash,
      fullRelPath,
    });
  }

  for (const { note, folderLabel } of sortedNotes) {
    const dir = dirOfFolder(note.folderId);
    const maxFileChars = Math.max(12, maxRelPathChars - dir.length - 1);
    const title = note.title.trim() || "Untitled";
    const baseName = sanitizeFileSegment(title.replace(TXT_EXTENSION, ""), "note");
    const fileName = claimUniqueName(takenIn(dir), baseName, ".txt", maxFileChars, nextIn(dir));
    const relPath = `${dir}/${fileName}`;
    const fullRelPath = `${libraryDir}/${relPath}`;
    const entry: Extract<ConversationFileEntry, { kind: "note" }> = {
      kind: "note",
      mindId: note.id,
      title,
      folderLabel,
      contentKey: note.contentKey,
      size: note.size,
      relPath,
      fullRelPath,
    };
    entries.push(entry);
    noteEntries.push(entry);
    register(fullRelPath, { kind: "note", mindId: note.id, title, fullRelPath });
  }

  const unready = input.unreadyDocuments
    .map((doc) => ({
      name: doc.name,
      kind: doc.kind,
      id: doc.id,
      folderLabel: labelOfFolder(doc.folderId),
      dir: dirOfFolder(doc.folderId),
      reason: doc.reason,
    }))
    .sort(
      (a, b) =>
        NAME_COLLATOR.compare(a.folderLabel, b.folderLabel) ||
        NAME_COLLATOR.compare(a.name, b.name) ||
        NAME_COLLATOR.compare(a.id, b.id),
    );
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
  const renderIndex = (sizes?: ReadonlyMap<string, number>): string => index.renderIndex(sizes);
  for (const listing of index.listings) {
    register(listing.fullRelPath, { kind: "index", fullRelPath: listing.fullRelPath });
  }

  let cachedIndexText: string | undefined;
  return {
    libraryDir,
    entries,
    get indexText(): string {
      cachedIndexText ??= renderIndex();
      return cachedIndexText;
    },
    renderIndex,
    listings: index.listings,
    byPath,
    byPathLower,
  };
}

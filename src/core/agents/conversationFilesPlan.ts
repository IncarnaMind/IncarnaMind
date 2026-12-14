import type { DocumentKind } from "../api";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
  clipSafeSegment,
  formatConversationIndex,
  MAX_SEGMENT_CHARS,
  MAX_SEGMENT_UTF8_BYTES,
  sanitizeFileSegment,
  utf8BytesOf,
} from "./conversationFilesFormat";

export {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
  formatDocumentUnitsText,
  sanitizeFileSegment,
} from "./conversationFilesFormat";

const TXT_EXTENSION = /\.txt$/i;

export interface ConversationFileFolderMeta {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
}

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

export type ConversationFileLookup =
  | {
      readonly kind: "document";
      readonly documentId: string;
      readonly name: string;
      readonly contentHash: string;
      readonly fullRelPath: string;
    }
  | {
      readonly kind: "note";
      readonly mindId: string;
      readonly title: string;
      readonly fullRelPath: string;
    }
  | { readonly kind: "index"; readonly fullRelPath: string };

export interface ConversationFilePlan {
  readonly entries: readonly ConversationFileEntry[];
  readonly indexText: string;
  readonly byPath: ReadonlyMap<string, ConversationFileLookup>;
  readonly byPathLower: ReadonlyMap<string, ConversationFileLookup>;
}

function claimUniqueName(takenLower: Set<string>, base: string, suffix: string): string {
  const joinName = (stem: string, tail: string) => {
    const maxStemChars = Math.max(8, MAX_SEGMENT_CHARS - tail.length);
    const maxStemBytes = Math.max(16, MAX_SEGMENT_UTF8_BYTES - utf8BytesOf(tail));
    const head = clipSafeSegment(stem, maxStemChars, maxStemBytes) || "unnamed";
    return `${head}${tail}`;
  };
  let candidate = joinName(base, suffix);
  if (!takenLower.has(candidate.toLowerCase())) {
    takenLower.add(candidate.toLowerCase());
    return candidate;
  }
  for (let n = 2; ; n += 1) {
    candidate = joinName(base, ` (${n})${suffix}`);
    if (!takenLower.has(candidate.toLowerCase())) {
      takenLower.add(candidate.toLowerCase());
      return candidate;
    }
  }
}

function resolveFolderDirs(
  folders: readonly ConversationFileFolderMeta[],
  needUnfiled: boolean,
): {
  dirOf: ReadonlyMap<string, string>;
  labelOf: ReadonlyMap<string, string>;
  unfiledDir: string;
} {
  const byId = new Map(folders.map((each) => [each.id, each]));
  const childrenOf = new Map<string | null, ConversationFileFolderMeta[]>();
  for (const folder of folders) {
    const parent = folder.parentId !== null && byId.has(folder.parentId) ? folder.parentId : null;
    const list = childrenOf.get(parent) ?? [];
    list.push(folder);
    childrenOf.set(parent, list);
  }
  const dirOf = new Map<string, string>();
  const labelOf = new Map<string, string>();
  const topTaken = new Set<string>([CONVERSATION_INDEX_FILE.toLowerCase()]);

  const walk = (
    parentId: string | null,
    parentDir: string,
    parentLabel: string,
    taken: Set<string>,
  ) => {
    const kids = [...(childrenOf.get(parentId) ?? [])].sort(
      (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    );
    for (const folder of kids) {
      const segment = claimUniqueName(taken, sanitizeFileSegment(folder.name, "Folder"), "");
      const rel = parentDir === "" ? segment : `${parentDir}/${segment}`;
      const label = parentLabel === "" ? folder.name : `${parentLabel} / ${folder.name}`;
      dirOf.set(folder.id, rel);
      labelOf.set(folder.id, label);
      walk(folder.id, rel, label, new Set<string>());
    }
  };
  walk(null, "", "", topTaken);

  const unfiledDir = needUnfiled ? claimUniqueName(topTaken, "Unfiled", "") : "Unfiled";
  return { dirOf, labelOf, unfiledDir };
}

export function planConversationFiles(input: {
  readonly folders: readonly ConversationFileFolderMeta[];
  readonly documents: readonly ConversationFileDocMeta[];
  readonly unreadyDocuments: readonly ConversationFileUnreadyMeta[];
  readonly notes: readonly ConversationFileNoteMeta[];
  readonly notSharedCount: number;
  readonly nothingShared: boolean;
}): ConversationFilePlan {
  const needUnfiled =
    input.documents.some((doc) => doc.folderId === null) ||
    input.notes.some((note) => note.folderId === null);
  const { dirOf, labelOf, unfiledDir } = resolveFolderDirs(input.folders, needUnfiled);

  const dirOfFolder = (folderId: string | null) =>
    folderId !== null ? (dirOf.get(folderId) ?? unfiledDir) : unfiledDir;
  const labelOfFolder = (folderId: string | null) =>
    folderId !== null ? (labelOf.get(folderId) ?? "Not in a Folder") : "Not in a Folder";

  const takenByDir = new Map<string, Set<string>>();
  const takenIn = (dir: string) => {
    let set = takenByDir.get(dir);
    if (!set) {
      set = new Set<string>();
      takenByDir.set(dir, set);
    }
    return set;
  };

  const sortedDocs = [...input.documents].sort(
    (a, b) =>
      labelOfFolder(a.folderId).localeCompare(labelOfFolder(b.folderId)) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
  const sortedNotes = [...input.notes].sort(
    (a, b) =>
      labelOfFolder(a.folderId).localeCompare(labelOfFolder(b.folderId)) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  );

  const entries: ConversationFileEntry[] = [];
  const byPath = new Map<string, ConversationFileLookup>();
  const byPathLower = new Map<string, ConversationFileLookup>();

  const register = (relPath: string, fullRelPath: string, target: ConversationFileLookup) => {
    byPath.set(fullRelPath, target);
    byPath.set(relPath, target);
    byPathLower.set(fullRelPath.toLowerCase(), target);
    byPathLower.set(relPath.toLowerCase(), target);
  };
  register(CONVERSATION_INDEX_FILE, CONVERSATION_INDEX_REL, {
    kind: "index",
    fullRelPath: CONVERSATION_INDEX_REL,
  });

  for (const doc of sortedDocs) {
    const dir = dirOfFolder(doc.folderId);
    const baseName = sanitizeFileSegment(doc.name.replace(TXT_EXTENSION, ""), "document");
    const fileName = claimUniqueName(takenIn(dir), baseName, ".txt");
    const relPath = `${dir}/${fileName}`;
    const fullRelPath = `${CONVERSATION_LIBRARY_DIR}/${relPath}`;
    entries.push({
      kind: "document",
      documentId: doc.id,
      name: doc.name,
      documentKind: doc.kind,
      folderLabel: labelOfFolder(doc.folderId),
      contentHash: doc.contentHash,
      contentKey: doc.contentKey,
      size: doc.size,
      relPath,
      fullRelPath,
    });
    register(relPath, fullRelPath, {
      kind: "document",
      documentId: doc.id,
      name: doc.name,
      contentHash: doc.contentHash,
      fullRelPath,
    });
  }

  for (const note of sortedNotes) {
    const dir = dirOfFolder(note.folderId);
    const title = note.title.trim() || "Untitled";
    const baseName = sanitizeFileSegment(title.replace(TXT_EXTENSION, ""), "note");
    const fileName = claimUniqueName(takenIn(dir), baseName, ".txt");
    const relPath = `${dir}/${fileName}`;
    const fullRelPath = `${CONVERSATION_LIBRARY_DIR}/${relPath}`;
    entries.push({
      kind: "note",
      mindId: note.id,
      title,
      folderLabel: labelOfFolder(note.folderId),
      contentKey: note.contentKey,
      size: note.size,
      relPath,
      fullRelPath,
    });
    register(relPath, fullRelPath, { kind: "note", mindId: note.id, title, fullRelPath });
  }

  const docEntries = entries.filter(
    (each): each is Extract<ConversationFileEntry, { kind: "document" }> =>
      each.kind === "document",
  );
  const noteEntries = entries.filter(
    (each): each is Extract<ConversationFileEntry, { kind: "note" }> => each.kind === "note",
  );
  const unready = [...input.unreadyDocuments]
    .sort(
      (a, b) =>
        labelOfFolder(a.folderId).localeCompare(labelOfFolder(b.folderId)) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    )
    .map((doc) => ({
      name: doc.name,
      kind: doc.kind,
      folderLabel: labelOfFolder(doc.folderId),
      reason: doc.reason,
    }));
  const indexText = formatConversationIndex({
    nothingShared: input.nothingShared,
    notSharedCount: input.notSharedCount,
    documents: docEntries,
    notes: noteEntries,
    unready,
  });

  return { entries, indexText, byPath, byPathLower };
}

/** Resolves a program-reported path inside the conversation folder to its mirrored Library entry. */
export function lookupConversationFile(
  plan: Pick<ConversationFilePlan, "byPath" | "byPathLower">,
  rawPath: string,
): ConversationFileLookup | null {
  const normalized = rawPath
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
  if (normalized === "") return null;
  return (
    plan.byPath.get(normalized) ??
    plan.byPath.get(`${CONVERSATION_LIBRARY_DIR}/${normalized}`) ??
    plan.byPathLower.get(normalized.toLowerCase()) ??
    plan.byPathLower.get(`${CONVERSATION_LIBRARY_DIR}/${normalized}`.toLowerCase()) ??
    null
  );
}

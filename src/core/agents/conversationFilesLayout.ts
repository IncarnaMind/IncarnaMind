import type { ConversationFilePathBinding } from "./conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  clipSafeSegment,
  foldFileKey,
  isWindowsReservedStem,
  MAX_SEGMENT_CHARS,
  MAX_SEGMENT_UTF8_BYTES,
  sanitizeFileSegment,
  shortFolderHash,
  utf8BytesOf,
} from "./conversationFilesFormat";
import type { LiveMeetingTranscript, MeetingTranscriptMeta } from "./conversationFilesMeeting";

export const NAME_COLLATOR = new Intl.Collator("en");

export interface FolderDirMeta {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
}

/** Claims a case-insensitively unique segment within `takenFolded`, clipped to `maxChars`. */
export function claimUniqueName(
  takenFolded: Set<string>,
  base: string,
  suffix: string,
  maxChars = MAX_SEGMENT_CHARS,
  nextSuffix?: Map<string, number>,
): string {
  const joinName = (stem: string, tail: string) => {
    const limitChars = Math.min(MAX_SEGMENT_CHARS, Math.max(tail.length + 1, maxChars));
    const maxStemChars = Math.max(1, limitChars - tail.length);
    const maxStemBytes = Math.max(4, MAX_SEGMENT_UTF8_BYTES - utf8BytesOf(tail));
    let head = clipSafeSegment(stem, maxStemChars, maxStemBytes);
    if (head === "" || head === "." || head === "..") head = "f";
    if (isWindowsReservedStem(head)) {
      const safe = clipSafeSegment(`_${head}`, maxStemChars, maxStemBytes);
      head = safe && safe !== "_" ? safe : "f";
    }
    return `${head}${tail}`;
  };
  let candidate = joinName(base, suffix);
  const baseKey = foldFileKey(candidate);
  if (!takenFolded.has(baseKey)) {
    takenFolded.add(baseKey);
    return candidate;
  }
  const counterKey = `${baseKey}\0${maxChars}`;
  for (let n = nextSuffix?.get(counterKey) ?? 2; ; n += 1) {
    candidate = joinName(base, ` (${n})${suffix}`);
    const key = foldFileKey(candidate);
    if (!takenFolded.has(key)) {
      takenFolded.add(key);
      nextSuffix?.set(counterKey, n + 1);
      return candidate;
    }
  }
}

/**
 * Resolves mirrored directory paths for a Library Folder tree while keeping every relative folder
 * path within `maxDirChars` (#4392): deep or overly long branches move stably under `_/<leaf>-<hash>`
 * while `labelOf` keeps the full human-readable Folder trail for `INDEX.txt`.
 */
export function resolveFolderDirs(
  folders: readonly FolderDirMeta[],
  needUnfiled: boolean,
  takenIn: (dir: string) => Set<string>,
  maxDirChars: number,
): {
  dirOf: ReadonlyMap<string, string>;
  labelOf: ReadonlyMap<string, string>;
  unfiledDir: string;
} {
  const byId = new Map(folders.map((each) => [each.id, each]));
  const childrenOf = new Map<string | null, FolderDirMeta[]>();
  for (const folder of folders) {
    const parent = folder.parentId !== null && byId.has(folder.parentId) ? folder.parentId : null;
    const list = childrenOf.get(parent) ?? [];
    list.push(folder);
    childrenOf.set(parent, list);
  }
  const dirOf = new Map<string, string>();
  const labelOf = new Map<string, string>();
  takenIn("").add(foldFileKey(CONVERSATION_INDEX_FILE));

  const walk = (
    parentId: string | null,
    parentDir: string,
    parentLabel: string,
    parentShortened: boolean,
  ) => {
    const kids = [...(childrenOf.get(parentId) ?? [])].sort(
      (a, b) => NAME_COLLATOR.compare(a.name, b.name) || NAME_COLLATOR.compare(a.id, b.id),
    );
    const taken = takenIn(parentDir);
    const naturalPrefixLen = parentDir === "" ? 0 : parentDir.length + 1;
    for (const folder of kids) {
      const label = parentLabel === "" ? folder.name : `${parentLabel} / ${folder.name}`;
      const rawSeg = sanitizeFileSegment(folder.name, "Folder");
      let rel: string;
      let shortened = parentShortened;
      const remaining = maxDirChars - naturalPrefixLen;
      if (!parentShortened && remaining >= 12 && rawSeg.length <= remaining) {
        const segment = claimUniqueName(taken, rawSeg, "", remaining);
        rel = parentDir === "" ? segment : `${parentDir}/${segment}`;
      } else {
        shortened = true;
        const maxShortSeg = Math.max(8, maxDirChars - 2);
        const hash = shortFolderHash(folder.id);
        let base = hash;
        if (maxShortSeg >= 13) {
          const leafBudget = Math.min(24, maxShortSeg - 9);
          const leaf = clipSafeSegment(rawSeg, leafBudget, Math.min(48, leafBudget * 3));
          if (leaf !== "") base = `${leaf}-${hash}`;
        }
        const segment = claimUniqueName(takenIn("_"), base, "", maxShortSeg);
        rel = `_/${segment}`;
      }
      dirOf.set(folder.id, rel);
      labelOf.set(folder.id, label);
      walk(folder.id, rel, label, shortened);
    }
  };
  walk(null, "", "", false);

  const unfiledDir = needUnfiled
    ? claimUniqueName(takenIn(""), "Unfiled", "", maxDirChars)
    : "Unfiled";
  return { dirOf, labelOf, unfiledDir };
}

export function unreadyReasonOf(doc: {
  readonly status: string;
  readonly fileStatus: string;
  readonly failureReason: string | null;
  readonly kind?: string;
  readonly notRead?: string | null;
}): "missing" | "reading" | "no-text" | "failed" | null {
  if (doc.fileStatus === "missing") return "missing";
  if (doc.status === "queued" || doc.status === "extracting") return "reading";
  if (doc.status === "no-text") return "no-text";
  if (doc.status === "failed") {
    const partialPdf =
      doc.kind !== "image" &&
      (doc.failureReason === "pages-unread" || doc.failureReason === "forms-unread") &&
      doc.notRead !== null;
    return partialPdf ? null : "failed";
  }
  return null;
}

const NUMBERED_TXT_SUFFIX = /^(.*?)((?: \(\d+\))?\.txt)$/i;

/**
 * Reserves every previously bound document path so no other Document can steal an earlier file's
 * path in the same conversation, and indexes prior filenames per `(documentId, dir)` so unchanged
 * Documents keep their exact path when same-name siblings arrive (#4392).
 */
export function reservePreviousDocumentPaths(
  previousBindings: Readonly<Record<string, ConversationFilePathBinding>> | undefined,
  takenIn: (dir: string) => Set<string>,
  reservedPaths?: readonly string[],
): ReadonlyMap<string, readonly { readonly dirKey: string; readonly fileName: string }[]> {
  const byDoc = new Map<string, { readonly dirKey: string; readonly fileName: string }[]>();
  if (reservedPaths) {
    for (const relPath of reservedPaths) {
      const slash = relPath.lastIndexOf("/");
      if (slash <= 0 || slash >= relPath.length - 1) continue;
      takenIn(relPath.slice(0, slash)).add(foldFileKey(relPath.slice(slash + 1)));
    }
  }
  if (!previousBindings) return byDoc;
  for (const [relPath, binding] of Object.entries(previousBindings)) {
    const slash = relPath.lastIndexOf("/");
    if (slash <= 0 || slash >= relPath.length - 1) continue;
    const dir = relPath.slice(0, slash);
    const fileName = relPath.slice(slash + 1);
    const taken = takenIn(dir);
    const folded = foldFileKey(fileName);
    if (taken.has(folded)) continue;
    taken.add(folded);
    const list = byDoc.get(binding.documentId) ?? [];
    list.push({ dirKey: foldFileKey(dir), fileName });
    byDoc.set(binding.documentId, list);
  }
  return byDoc;
}

/** Reclaims a Document's earlier filename in `dir` when it still matches its current name and length budget. */
export function reclaimDocumentFileName(
  priorForDoc: readonly { readonly dirKey: string; readonly fileName: string }[] | undefined,
  dir: string,
  baseName: string,
  maxFileChars: number,
  usedFolded: Set<string>,
): string | null {
  if (!priorForDoc) return null;
  const dirKey = foldFileKey(dir);
  for (const entry of priorForDoc) {
    if (entry.dirKey !== dirKey || entry.fileName.length > maxFileChars) continue;
    const folded = foldFileKey(entry.fileName);
    if (usedFolded.has(folded)) continue;
    const match = NUMBERED_TXT_SUFFIX.exec(entry.fileName);
    const stem = match?.[1];
    const tail = match?.[2];
    if (!stem || !tail) continue;
    const limitChars = Math.min(MAX_SEGMENT_CHARS, Math.max(tail.length + 1, maxFileChars));
    let expected = clipSafeSegment(
      baseName,
      Math.max(1, limitChars - tail.length),
      Math.max(4, MAX_SEGMENT_UTF8_BYTES - utf8BytesOf(tail)),
    );
    if (expected === "" || expected === "." || expected === "..") expected = "f";
    if (isWindowsReservedStem(expected)) {
      const safe = clipSafeSegment(
        `_${expected}`,
        Math.max(1, limitChars - tail.length),
        Math.max(4, MAX_SEGMENT_UTF8_BYTES - utf8BytesOf(tail)),
      );
      expected = safe && safe !== "_" ? safe : "f";
    }
    if (foldFileKey(stem) === foldFileKey(expected)) {
      usedFolded.add(folded);
      return entry.fileName;
    }
  }
  return null;
}

export async function collectSyncDocuments<
  TDoc extends {
    readonly id: string;
    readonly name: string;
    readonly kind: import("../api").DocumentKind;
    readonly folderId: string | null;
    readonly meeting?: MeetingTranscriptMeta;
    readonly contentHash: string;
    readonly updatedAt: string;
    readonly status: string;
    readonly fileStatus: string;
    readonly failureReason: string | null;
    readonly notRead?: string | null;
  },
>(input: {
  readonly allDocs: readonly TDoc[];
  readonly documentIds: ReadonlySet<string>;
  readonly folderMap: ReadonlyMap<string, string> | undefined;
  readonly liveByDocId?: ReadonlyMap<string, LiveMeetingTranscript>;
  readonly maybeYield: () => Promise<void>;
  readonly abandoned: () => boolean;
}): Promise<{
  readonly documents: import("./conversationFilesPlan").ConversationFileDocMeta[];
  readonly unreadyDocuments: import("./conversationFilesPlan").ConversationFileUnreadyMeta[];
} | null> {
  const documents: import("./conversationFilesPlan").ConversationFileDocMeta[] = [];
  const unreadyDocuments: import("./conversationFilesPlan").ConversationFileUnreadyMeta[] = [];
  for (let i = 0; i < input.allDocs.length; i += 1) {
    if (i > 0 && i % 500 === 0) {
      await input.maybeYield();
      if (input.abandoned()) return null;
    }
    const doc = input.allDocs[i];
    if (!doc || !input.documentIds.has(doc.id)) continue;
    const folderId = input.folderMap?.get(doc.id) ?? doc.folderId;
    const live = input.liveByDocId?.get(doc.id);
    const meeting = live?.meeting ?? doc.meeting;
    if (live?.live && !live.live.hasWords) {
      unreadyDocuments.push({
        id: doc.id,
        name: doc.name,
        kind: doc.kind,
        folderId,
        ...(meeting && { meeting }),
        live: live.live,
        reason: "reading",
      });
      continue;
    }
    if (live && live.text !== "") {
      documents.push({
        id: doc.id,
        name: doc.name,
        kind: doc.kind,
        folderId,
        ...(meeting && { meeting }),
        ...(live.live && { live: live.live }),
        contentHash: doc.contentHash,
        contentKey: live.contentKey,
        size: 0,
      });
      continue;
    }
    const reason = unreadyReasonOf(doc);
    if (reason !== null) {
      unreadyDocuments.push({
        id: doc.id,
        name: doc.name,
        kind: doc.kind,
        folderId,
        ...(meeting && { meeting }),
        reason,
      });
      continue;
    }
    const notRead = doc.notRead || undefined;
    const incomplete =
      notRead !== undefined ||
      (doc.status === "failed" &&
        (doc.failureReason === "pages-unread" || doc.failureReason === "forms-unread"));
    documents.push({
      id: doc.id,
      name: doc.name,
      kind: doc.kind,
      folderId,
      ...(meeting && { meeting }),
      contentHash: doc.contentHash,
      contentKey: `${doc.contentHash}:${doc.updatedAt}:${doc.status}:${notRead ?? ""}`,
      size: 0,
      ...(notRead !== undefined && { notRead }),
      ...(incomplete && { incomplete: true }),
    });
  }
  return { documents, unreadyDocuments };
}

export function createCoreSliceYielder(budgetMs = 8): () => Promise<void> {
  let sliceStart = Date.now();
  return async () => {
    if (Date.now() - sliceStart < budgetMs) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    sliceStart = Date.now();
  };
}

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

export function formatMirroredDocumentBody(
  unitsBody: string,
  fallbackPassages: readonly { page?: number | null; text: string }[],
  notRead?: string,
): string {
  const body =
    unitsBody !== ""
      ? unitsBody
      : fallbackPassages
          .map((each) =>
            each.page !== null && each.page !== undefined
              ? `[Page ${each.page}]\n${each.text}`
              : each.text,
          )
          .join("\n\n");
  if (!notRead) return body;
  return body !== "" ? `[Not read: ${notRead}]\n\n${body}` : `[Not read: ${notRead}]`;
}

export function createCoreSliceYielder(budgetMs = 8): () => Promise<void> {
  let sliceStart = Date.now();
  return async () => {
    if (Date.now() - sliceStart < budgetMs) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    sliceStart = Date.now();
  };
}

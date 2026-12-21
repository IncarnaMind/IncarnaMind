import { isAbsolute } from "node:path";
import { isCandidateMirroredDir } from "./conversationFilesIo";

export interface RecordedConversationDir {
  readonly folder: string;
  readonly realFolder?: string;
  readonly libraryDir: string;
  /**
   * The most entries the file list has held, its files and the old paths it keeps, which sizes the
   * limit it is read back with. The key stays `fileCount`: older versions drop a record without it.
   */
  readonly fileCount: number;
  readonly totalBytes?: number;
  /** Bytes of the file list as last written, which sizes the limit it is read back with. */
  readonly manifestBytes?: number;
  readonly lastUsedAt?: number;
  readonly pendingClear?: true;
  readonly unsafeSkipCount?: number;
}

export interface StateFilePayload {
  version: 1;
  damaged?: true;
  conversations: Record<string, RecordedConversationDir>;
}

const optionalNonNegInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;

export const isUsableFolderPath = (value: unknown): value is string =>
  typeof value === "string" &&
  value !== "" &&
  !value.includes("\0") &&
  !value.split(/[\\/]/).includes("..") &&
  isAbsolute(value);

export function parseState(raw: string): {
  readonly map: Map<string, RecordedConversationDir>;
  readonly droppedInvalid: boolean;
  readonly damaged: boolean;
} | null {
  const map = new Map<string, RecordedConversationDir>();
  let droppedInvalid = false;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (
      obj.version !== 1 ||
      !obj.conversations ||
      typeof obj.conversations !== "object" ||
      Array.isArray(obj.conversations)
    ) {
      return null;
    }
    const damaged = obj.damaged === true;
    for (const [key, value] of Object.entries(obj.conversations as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        droppedInvalid = true;
        continue;
      }
      const entry = value as Record<string, unknown>;
      if (
        isUsableFolderPath(entry.folder) &&
        typeof entry.libraryDir === "string" &&
        isCandidateMirroredDir(entry.libraryDir) &&
        typeof entry.fileCount === "number" &&
        Number.isFinite(entry.fileCount) &&
        entry.fileCount >= 0
      ) {
        const totalBytes = optionalNonNegInt(entry.totalBytes);
        const manifestBytes = optionalNonNegInt(entry.manifestBytes);
        const lastUsedAt = optionalNonNegInt(entry.lastUsedAt);
        const unsafeSkipCount = optionalNonNegInt(entry.unsafeSkipCount);
        map.set(key, {
          folder: entry.folder,
          ...(isUsableFolderPath(entry.realFolder) && { realFolder: entry.realFolder }),
          libraryDir: entry.libraryDir,
          fileCount: Math.floor(entry.fileCount),
          ...(totalBytes !== undefined && { totalBytes }),
          ...(manifestBytes !== undefined && { manifestBytes }),
          ...(lastUsedAt !== undefined && { lastUsedAt }),
          ...(entry.pendingClear === true && { pendingClear: true as const }),
          ...(unsafeSkipCount !== undefined && unsafeSkipCount > 0 && { unsafeSkipCount }),
        });
      } else {
        droppedInvalid = true;
      }
    }
    return { map, droppedInvalid, damaged };
  } catch {
    return null;
  }
}

export const sameRecord = (a: RecordedConversationDir, b: RecordedConversationDir): boolean =>
  a.folder === b.folder &&
  a.realFolder === b.realFolder &&
  a.libraryDir === b.libraryDir &&
  a.fileCount === b.fileCount &&
  a.totalBytes === b.totalBytes &&
  a.manifestBytes === b.manifestBytes &&
  a.lastUsedAt === b.lastUsedAt &&
  a.pendingClear === b.pendingClear &&
  a.unsafeSkipCount === b.unsafeSkipCount;

export const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Extracts unknown top-level keys from `source`, dropping prototype-polluting names. */
export function unknownFieldsOf(
  source: Record<string, unknown>,
  known: ReadonlySet<string>,
): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (known.has(key) || UNSAFE_OBJECT_KEYS.has(key) || value === undefined) continue;
    extra[key] = value;
  }
  return extra;
}

export function toSafeSegments(relPath: string): string[] {
  const parts = relPath.split("/").filter((each) => each !== "");
  if (
    parts.length === 0 ||
    parts.some((each) => each === "." || each === ".." || each.includes("\\"))
  ) {
    throw new Error(`Unsafe mirrored file path: ${relPath}`);
  }
  return parts;
}

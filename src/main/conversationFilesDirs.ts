import { chmod, lstat, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../core/agents/conversationFilesFormat";
import {
  errorCode,
  isSafeSingleSegment,
  MANIFEST_FILE,
  type ManifestData,
  parseManifest,
  readOwnerFileStatus,
  SYNC_CONCURRENCY,
} from "./conversationFilesIo";
import {
  manifestReadLimit,
  type RecordedConversationDir,
  writeOwnerFileAtomic,
} from "./conversationFilesState";

export type ManifestRead =
  | { readonly kind: "ok"; readonly manifest: ManifestData }
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" }
  | { readonly kind: "error"; readonly error: Error };

export async function readManifestStatus(folder: string, fileCount = 0): Promise<ManifestRead> {
  const read = await readOwnerFileStatus(join(folder, MANIFEST_FILE), manifestReadLimit(fileCount));
  if (read.kind !== "ok") return read;
  const manifest = parseManifest(read.text);
  return manifest ? { kind: "ok", manifest } : { kind: "invalid" };
}

export async function writeManifest(folder: string, manifest: ManifestData): Promise<void> {
  await writeOwnerFileAtomic(join(folder, MANIFEST_FILE), JSON.stringify(manifest));
}

/**
 * Removes a mirrored folder recorded by our manifest or app-data record; removes our manifest
 * only after the folder itself is gone, leaves unowned `library/` intact, and reports an
 * existing record that cannot be opened (#4392).
 */
export async function removeMirroredFolder(
  folder: string,
  recorded?: RecordedConversationDir | null,
): Promise<void> {
  const read = await readManifestStatus(folder, recorded?.fileCount ?? 0);
  const ownedDir =
    read.kind === "ok"
      ? read.manifest.libraryDir
      : recorded && recorded.folder === folder
        ? recorded.libraryDir
        : null;
  if (!ownedDir) {
    if (read.kind === "error") throw read.error;
    if (read.kind === "invalid") {
      throw new Error("Mirrored library record exists but could not be read.");
    }
    return;
  }
  await rm(join(folder, ownedDir), { recursive: true, force: true });
  await rm(join(folder, MANIFEST_FILE), { recursive: true, force: true });
}

export async function runBatched<T>(
  items: readonly T[],
  run: (item: T) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < items.length; i += SYNC_CONCURRENCY) {
    // Wait for every writer in the batch to finish before rethrowing so clear cannot race them (#4392).
    const settled = await Promise.allSettled(items.slice(i, i + SYNC_CONCURRENCY).map(run));
    const failed = settled.find((each) => each.status === "rejected");
    if (failed) throw failed.reason;
  }
}

/** Runs every item in batches, continuing after failures and returning all rejection reasons (#4392). */
export async function runBatchedAll<T>(
  items: readonly T[],
  run: (item: T) => Promise<void>,
): Promise<unknown[]> {
  const errors: unknown[] = [];
  for (let i = 0; i < items.length; i += SYNC_CONCURRENCY) {
    const settled = await Promise.allSettled(items.slice(i, i + SYNC_CONCURRENCY).map(run));
    for (const each of settled) {
      if (each.status === "rejected") errors.push(each.reason);
    }
  }
  return errors;
}

/** Chooses our mirrored subfolder name without touching any pre-existing unowned `library/` (#4392). */
export async function chooseLibraryDir(
  folder: string,
  prevManifest: ManifestData | null,
): Promise<string> {
  if (prevManifest) return prevManifest.libraryDir;
  const existsAt = async (name: string): Promise<boolean> => {
    try {
      await lstat(join(folder, name));
      return true;
    } catch (error: unknown) {
      if (errorCode(error) === "ENOENT") return false;
      throw error;
    }
  };
  if (!(await existsAt(CONVERSATION_LIBRARY_DIR))) return CONVERSATION_LIBRARY_DIR;
  if (!(await existsAt(CONVERSATION_LIBRARY_FALLBACK_DIR))) {
    return CONVERSATION_LIBRARY_FALLBACK_DIR;
  }
  for (let n = 2; ; n += 1) {
    const candidate = `${CONVERSATION_LIBRARY_FALLBACK_DIR}-${n}`;
    if (!(await existsAt(candidate))) return candidate;
  }
}

/** Claims a brand-new mirrored subfolder via exclusive `mkdir` so a concurrent User folder is never taken over (#4392). */
export async function claimNewLibraryDir(folder: string, preferredDir?: string): Promise<string> {
  const tryCreate = async (name: string): Promise<boolean> => {
    const full = join(folder, name);
    try {
      await mkdir(full, { recursive: false, mode: 0o700 });
      if (process.platform !== "win32") await chmod(full, 0o700).catch(() => undefined);
      return true;
    } catch (error: unknown) {
      if (errorCode(error) === "EEXIST") return false;
      throw error;
    }
  };
  const first: string[] = [];
  if (preferredDir && isSafeSingleSegment(preferredDir)) first.push(preferredDir);
  if (!first.includes(CONVERSATION_LIBRARY_DIR)) first.push(CONVERSATION_LIBRARY_DIR);
  if (!first.includes(CONVERSATION_LIBRARY_FALLBACK_DIR)) {
    first.push(CONVERSATION_LIBRARY_FALLBACK_DIR);
  }
  for (const name of first) {
    if (await tryCreate(name)) return name;
  }
  for (let n = 2; ; n += 1) {
    const candidate = `${CONVERSATION_LIBRARY_FALLBACK_DIR}-${n}`;
    if (await tryCreate(candidate)) return candidate;
  }
}

/** True when `--conversation-files` or `INCARNAMIND_CONVERSATION_FILES=1` enables mirrored Library files (#4392). */
export function isConversationFilesEnabled(
  argv: readonly string[] = process.argv,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return argv.includes("--conversation-files") || env.INCARNAMIND_CONVERSATION_FILES === "1";
}

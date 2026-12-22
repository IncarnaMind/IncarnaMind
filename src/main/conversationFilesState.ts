import { constants as fsConstants } from "node:fs";
import { lstat, open, readdir, rename, rm, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Logger } from "../core/adapters";
import {
  ensureOwnerDir,
  errorCode,
  isCandidateMirroredDir,
  MAX_MANIFEST_BYTES,
  readOwnerFileStatus,
} from "./conversationFilesIo";
import {
  isUsableFolderPath,
  parseState,
  type RecordedConversationDir,
  type StateFilePayload,
  sameRecord,
} from "./conversationFilesStateFormat";

export type { RecordedConversationDir };

export const MANIFEST_BYTES_PER_FILE = 1024;

/**
 * The limit a conversation's file list is read back with: the bytes it was last written with, or
 * for a record from before those were kept, its number of entries; long names make an entry far
 * larger than its share (#4392).
 */
export function manifestReadLimit(fileCount: number, writtenBytes = 0): number {
  const safeCount = Number.isFinite(fileCount) && fileCount > 0 ? Math.ceil(fileCount) : 0;
  const safeBytes = Number.isFinite(writtenBytes) && writtenBytes > 0 ? Math.ceil(writtenBytes) : 0;
  return Math.max(
    MAX_MANIFEST_BYTES,
    safeCount * MANIFEST_BYTES_PER_FILE + 1024 * 1024,
    safeBytes + 1024 * 1024,
  );
}

let atomicSeq = 0;

const ATOMIC_TMP_FLAGS =
  fsConstants.O_WRONLY |
  fsConstants.O_CREAT |
  fsConstants.O_EXCL |
  (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0);

/** Writes a file atomically via a sibling temp file and rename without following symlinks (#4392). */
export async function writeOwnerFileAtomic(absPath: string, text: string): Promise<void> {
  atomicSeq += 1;
  const tmpPath = `${absPath}.${process.pid}.${atomicSeq}.tmp`;
  const bytes = Buffer.from(text, "utf8");
  try {
    const handle = await open(tmpPath, ATOMIC_TMP_FLAGS, 0o600);
    try {
      await handle.writeFile(bytes);
      if (process.platform !== "win32") await handle.chmod(0o600).catch(() => undefined);
    } finally {
      await handle.close();
    }
    try {
      const existing = await lstat(absPath);
      if (existing.isSymbolicLink() || !existing.isFile()) {
        await rm(absPath, { recursive: true, force: true });
      }
    } catch (error: unknown) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    await rename(tmpPath, absPath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

const LEFTOVER_TEMP = /^\.(\d+)\.\d+\.tmp$/;

/**
 * Removes the temp files `writeOwnerFileAtomic` left beside `absPath` when an earlier run stopped
 * in the middle of a write, by quitting past the close limit or crashing (#1741). This run's own are
 * left, as one may be being written.
 */
export async function removeLeftoverTemps(absPath: string, log?: Logger): Promise<void> {
  const dir = dirname(absPath);
  const prefix = basename(absPath);
  try {
    for (const name of await readdir(dir)) {
      const rest = name.startsWith(prefix) ? name.slice(prefix.length) : "";
      const pid = LEFTOVER_TEMP.exec(rest)?.[1];
      if (!pid || Number(pid) === process.pid) continue;
      await unlink(join(dir, name)).catch((error: unknown) => {
        if (errorCode(error) !== "ENOENT") throw error;
      });
    }
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    log?.warn("agents.conversationFiles.leftoverTempsFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
  }
}

/**
 * Persists each conversation's owned mirrored subfolder name, size, last-used time, and pending
 * clear flag in the app's own data folder, outside every conversation folder (#4392). Lets
 * sync/clear/sweep recover when a manifest is missing/corrupt and retry failed clears.
 */
export function createConversationFilesState(stateFile?: string, log?: Logger) {
  let loaded: Map<string, RecordedConversationDir> | null = null;
  let loadedCorrupt = false;
  let startedCorrupt = false;
  let loggedCorrupt = false;
  let hasInvalidEntries = false;
  let loggedInvalidEntries = false;
  let queue: Promise<void> = Promise.resolve();

  const serialize = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const load = async (): Promise<Map<string, RecordedConversationDir>> => {
    if (loaded) return loaded;
    if (!stateFile) {
      loaded = new Map();
      return loaded;
    }
    await removeLeftoverTemps(stateFile, log);
    const read = await readOwnerFileStatus(stateFile, MAX_MANIFEST_BYTES);
    if (read.kind === "missing") {
      loaded = new Map();
      return loaded;
    }
    if (read.kind === "error") throw read.error;
    if (read.kind === "invalid") {
      loadedCorrupt = true;
      startedCorrupt = true;
      if (!loggedCorrupt) {
        loggedCorrupt = true;
        log?.warn("agents.conversationFiles.corruptState", { reason: "invalid-file" });
      }
      loaded = new Map();
      return loaded;
    }
    const parsed = parseState(read.text);
    if (!parsed) {
      loadedCorrupt = true;
      startedCorrupt = true;
      if (!loggedCorrupt) {
        loggedCorrupt = true;
        log?.warn("agents.conversationFiles.corruptState", { reason: "parse-failed" });
      }
      loaded = new Map();
      return loaded;
    }
    if (parsed.damaged) {
      startedCorrupt = true;
    }
    if (parsed.droppedInvalid) {
      hasInvalidEntries = true;
      if (!loggedInvalidEntries) {
        loggedInvalidEntries = true;
        log?.warn("agents.conversationFiles.droppedUnsafeRecord", { reason: "invalid-record" });
      }
    }
    loaded = parsed.map;
    return loaded;
  };

  const save = async (map: Map<string, RecordedConversationDir>): Promise<void> => {
    if (!stateFile) return;
    await ensureOwnerDir(dirname(stateFile), new Set());
    const payload: StateFilePayload = {
      version: 1,
      ...(startedCorrupt && { damaged: true as const }),
      conversations: Object.fromEntries(map.entries()),
    };
    await writeOwnerFileAtomic(stateFile, JSON.stringify(payload));
    loadedCorrupt = false;
    hasInvalidEntries = false;
  };

  const drop = async (key: string): Promise<void> => {
    const map = await load();
    const next = new Map(map);
    if (!next.delete(key) && !loadedCorrupt && !hasInvalidEntries) return;
    await save(next);
    loaded = next;
  };

  return {
    get(key: string): Promise<RecordedConversationDir | null> {
      return serialize(async () => (await load()).get(key) ?? null);
    },

    findByFolder(folder: string): Promise<{ key: string; entry: RecordedConversationDir } | null> {
      return serialize(async () => {
        const map = await load();
        for (const [key, entry] of map.entries()) {
          if (entry.folder === folder) return { key, entry };
        }
        return null;
      });
    },

    all(): Promise<ReadonlyArray<{ key: string; entry: RecordedConversationDir }>> {
      return serialize(async () =>
        [...(await load()).entries()].map(([key, entry]) => ({ key, entry })),
      );
    },

    wasCorrupt(): Promise<boolean> {
      return serialize(async () => {
        await load();
        return startedCorrupt;
      });
    },

    set(
      key: string,
      entry: RecordedConversationDir,
      opts?: { readonly shouldSkip?: () => boolean },
    ): Promise<void> {
      return serialize(async () => {
        if (opts?.shouldSkip?.()) return;
        const map = await load();
        if (opts?.shouldSkip?.()) return;
        const prev = map.get(key);
        if (prev && sameRecord(prev, entry) && !loadedCorrupt && !hasInvalidEntries) return;
        const next = new Map(map);
        next.set(key, entry);
        await save(next);
        loaded = next;
      });
    },

    markPendingClear(
      key: string,
      fallback?: { readonly folder: string; readonly libraryDir?: string },
    ): Promise<void> {
      return serialize(async () => {
        const map = await load();
        const prev = map.get(key);
        if (prev) {
          if (prev.pendingClear === true && !loadedCorrupt && !hasInvalidEntries) return;
          const next = new Map(map);
          next.set(key, { ...prev, pendingClear: true });
          await save(next);
          loaded = next;
          return;
        }
        if (
          isUsableFolderPath(fallback?.folder) &&
          fallback?.libraryDir &&
          isCandidateMirroredDir(fallback.libraryDir)
        ) {
          const next = new Map(map);
          next.set(key, {
            folder: fallback.folder,
            libraryDir: fallback.libraryDir,
            fileCount: 0,
            totalBytes: 0,
            lastUsedAt: 0,
            pendingClear: true,
          });
          await save(next);
          loaded = next;
        }
      });
    },

    /** Counts idle time from `nowMs`; false when nothing is recorded, or a clear is pending. */
    touch(key: string, nowMs: number): Promise<boolean> {
      return serialize(async () => {
        const map = await load();
        const entry = map.get(key);
        if (!entry || entry.pendingClear) return false;
        if ((entry.lastUsedAt ?? 0) >= nowMs) return true;
        const next = new Map(map).set(key, { ...entry, lastUsedAt: nowMs });
        await save(next);
        loaded = next;
        return true;
      });
    },

    delete(key: string): Promise<void> {
      return serialize(() => drop(key));
    },

    /** False, with the record kept, when a clear is pending for it. */
    deleteUnlessPending(key: string): Promise<boolean> {
      return serialize(async () => {
        if ((await load()).get(key)?.pendingClear) return false;
        await drop(key);
        return true;
      });
    },

    pruneInvalid(): Promise<void> {
      return serialize(async () => {
        const map = await load();
        if (!hasInvalidEntries) return;
        await save(map);
      });
    },

    clear(): Promise<void> {
      return serialize(async () => {
        const map = await load();
        if (map.size === 0 && !loadedCorrupt && !hasInvalidEntries && !startedCorrupt) {
          return;
        }
        const prevCorrupt = startedCorrupt;
        startedCorrupt = false;
        const next = new Map<string, RecordedConversationDir>();
        try {
          await save(next);
        } catch (error) {
          startedCorrupt = prevCorrupt;
          throw error;
        }
        loaded = next;
      });
    },
  };
}

export type ConversationFilesState = ReturnType<typeof createConversationFilesState>;

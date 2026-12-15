import { constants as fsConstants } from "node:fs";
import { lstat, open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "../core/adapters";
import {
  ensureOwnerDir,
  errorCode,
  isSafeSingleSegment,
  MAX_MANIFEST_BYTES,
  readOwnerFileStatus,
} from "./conversationFilesIo";

export const MANIFEST_BYTES_PER_FILE = 1024;

/** Scales the manifest read limit from the file count so large Libraries stay readable (#4392). */
export function manifestReadLimit(fileCount: number): number {
  const safeCount = Number.isFinite(fileCount) && fileCount > 0 ? Math.ceil(fileCount) : 0;
  return Math.max(MAX_MANIFEST_BYTES, safeCount * MANIFEST_BYTES_PER_FILE + 1024 * 1024);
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

export interface RecordedConversationDir {
  readonly folder: string;
  readonly libraryDir: string;
  readonly fileCount: number;
}

interface StateFilePayload {
  version: 1;
  conversations: Record<string, RecordedConversationDir>;
}

function parseState(raw: string): Map<string, RecordedConversationDir> | null {
  const map = new Map<string, RecordedConversationDir>();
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
    for (const [key, value] of Object.entries(obj.conversations as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const entry = value as Record<string, unknown>;
      if (
        typeof entry.folder === "string" &&
        entry.folder !== "" &&
        typeof entry.libraryDir === "string" &&
        isSafeSingleSegment(entry.libraryDir) &&
        typeof entry.fileCount === "number" &&
        Number.isFinite(entry.fileCount) &&
        entry.fileCount >= 0
      ) {
        map.set(key, {
          folder: entry.folder,
          libraryDir: entry.libraryDir,
          fileCount: Math.floor(entry.fileCount),
        });
      }
    }
    return map;
  } catch {
    return null;
  }
}

/**
 * Persists each conversation's owned mirrored subfolder name and file count in the app's own data
 * folder, outside every conversation folder (#4392). Lets sync/clear recover and remove the owned
 * folder when a conversation's in-folder manifest is missing, symlinked, or corrupted.
 */
export function createConversationFilesState(stateFile?: string, log?: Logger) {
  let loaded: Map<string, RecordedConversationDir> | null = null;
  let loggedCorrupt = false;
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
    const read = await readOwnerFileStatus(stateFile, MAX_MANIFEST_BYTES);
    if (read.kind === "missing") {
      loaded = new Map();
      return loaded;
    }
    if (read.kind === "error") throw read.error;
    if (read.kind === "invalid") {
      if (!loggedCorrupt) {
        loggedCorrupt = true;
        log?.warn("agents.conversationFiles.corruptState", { reason: "invalid-file" });
      }
      loaded = new Map();
      return loaded;
    }
    const parsed = parseState(read.text);
    if (!parsed) {
      if (!loggedCorrupt) {
        loggedCorrupt = true;
        log?.warn("agents.conversationFiles.corruptState", { reason: "parse-failed" });
      }
      loaded = new Map();
      return loaded;
    }
    loaded = parsed;
    return loaded;
  };

  const save = async (map: Map<string, RecordedConversationDir>): Promise<void> => {
    if (!stateFile) return;
    await ensureOwnerDir(dirname(stateFile), new Set());
    const payload: StateFilePayload = {
      version: 1,
      conversations: Object.fromEntries(map.entries()),
    };
    await writeOwnerFileAtomic(stateFile, JSON.stringify(payload));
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

    set(key: string, entry: RecordedConversationDir): Promise<void> {
      return serialize(async () => {
        const map = await load();
        const prev = map.get(key);
        if (
          prev &&
          prev.folder === entry.folder &&
          prev.libraryDir === entry.libraryDir &&
          prev.fileCount === entry.fileCount
        ) {
          return;
        }
        map.set(key, entry);
        await save(map);
      });
    },

    delete(key: string): Promise<void> {
      return serialize(async () => {
        const map = await load();
        if (!map.delete(key)) return;
        await save(map);
      });
    },

    clear(): Promise<void> {
      return serialize(async () => {
        const map = await load();
        if (map.size === 0) return;
        map.clear();
        await save(map);
      });
    },
  };
}

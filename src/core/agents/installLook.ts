import { constants } from "node:fs";
import { access, lstat, readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { InstallLook } from "./clients";

const EMPTY_NAMES: ReadonlyMap<string, string> = new Map();

function isMissingFolderError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * `isInstalled`'s reads for one scan (#3644, #1741). Lists each PATH folder once via `readdir` so
 * missing commands skip `stat`/`lstat` syscalls instead of probing every client × folder × ending
 * combination, while unreadable (execute-only) folders fall back to direct probes and Store
 * AppExecLinks on Windows still match through `lstat`.
 */
export async function createDiskLook(
  platform: NodeJS.Platform,
  commandFolders: readonly string[],
): Promise<InstallLook> {
  const windows = platform === "win32";
  const key = (value: string) => (windows ? value.toLowerCase() : value);
  const dirKey = (folder: string) => key(dirname(join(folder, "_")));

  const uniqueFolders = new Map<string, string>();
  for (const folder of commandFolders) {
    if (!folder) continue;
    const normalized = dirKey(folder);
    if (!uniqueFolders.has(normalized)) uniqueFolders.set(normalized, folder);
  }

  const folderEntries = new Map<string, ReadonlyMap<string, string>>();
  await Promise.all(
    [...uniqueFolders.entries()].map(async ([normalized, folder]) => {
      try {
        const names = await readdir(folder);
        const map = new Map<string, string>();
        for (const name of names) {
          const nameKey = key(name);
          if (!map.has(nameKey)) map.set(nameKey, name);
        }
        folderEntries.set(normalized, map);
      } catch (error) {
        if (isMissingFolderError(error)) folderEntries.set(normalized, EMPTY_NAMES);
      }
    }),
  );

  const found = async (path: string, file: boolean) => {
    const target = await stat(path).catch(() => null);
    if (target) return !file || target.isFile();
    const link = windows ? await lstat(path).catch(() => null) : null;
    return link !== null && !(file && link.isDirectory());
  };

  const existsCache = new Map<string, Promise<boolean>>();
  const runnableCache = new Map<string, Promise<boolean>>();
  const readCache = new Map<string, Promise<string | null>>();
  const listCache = new Map<string, Promise<readonly string[]>>();

  const cached = <T>(cache: Map<string, Promise<T>>, target: string, compute: () => Promise<T>) => {
    const k = key(target);
    let pending = cache.get(k);
    if (!pending) {
      pending = compute();
      cache.set(k, pending);
    }
    return pending;
  };

  return {
    exists: (path) => cached(existsCache, path, () => found(path, false)),
    runnable: (path) => {
      const parent = dirname(path);
      const entries = folderEntries.get(key(parent));
      let target = path;
      if (entries !== undefined) {
        const actual = entries.get(key(basename(path)));
        if (actual === undefined) return Promise.resolve(false);
        target = join(parent, actual);
      }
      return cached(
        runnableCache,
        target,
        async () =>
          (await found(target, true)) &&
          (windows ||
            (await access(target, constants.X_OK).then(
              () => true,
              () => false,
            ))),
      );
    },
    read: (path) => cached(readCache, path, () => readFile(path, "utf8").catch(() => null)),
    list: (folder) => cached(listCache, folder, () => readdir(folder).catch(() => [])),
  };
}

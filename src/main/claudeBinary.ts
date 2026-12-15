import { constants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { splitSearchPath, windowsPathExts } from "./cliPresence";

export async function isRunnableFile(path: string, platform: NodeJS.Platform): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return false;
  if (platform === "win32") return true;
  return access(path, constants.X_OK).then(
    () => true,
    () => false,
  );
}

export function envValue(env: Readonly<Record<string, string | undefined>>, name: string): string {
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === name.toUpperCase() && typeof value === "string") return value;
  }
  return "";
}

export function localClaudeBinaryPath(home: string, platform: NodeJS.Platform): string {
  return join(home, ".local", "bin", platform === "win32" ? "claude.exe" : "claude");
}

async function readFolderNames(folder: string): Promise<readonly string[] | null | "unreadable"> {
  try {
    return await readdir(folder);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? null : "unreadable";
  }
}

export async function resolveCommandInFolders(
  command: string,
  folders: readonly string[],
  platform: NodeJS.Platform = process.platform,
  pathExt?: string,
): Promise<string | null> {
  if (isAbsolute(command)) return (await isRunnableFile(command, platform)) ? command : null;
  const windows = platform === "win32";
  const names = windows ? windowsPathExts(pathExt).map((ext) => `${command}${ext}`) : [command];
  const absoluteFolders = folders.filter((folder) => isAbsolute(folder));
  const listings = await Promise.all(absoluteFolders.map((folder) => readFolderNames(folder)));
  for (let index = 0; index < absoluteFolders.length; index++) {
    const folder = absoluteFolders[index];
    const listing = listings[index];
    if (!folder || listing === null || listing === undefined) continue;
    if (listing === "unreadable") {
      for (const name of names) {
        const candidate = join(folder, name);
        if (await isRunnableFile(candidate, platform)) return candidate;
      }
      continue;
    }
    const byKey = new Map<string, string>();
    for (const entry of listing) {
      const entryKey = windows ? entry.toLowerCase() : entry;
      if (!byKey.has(entryKey)) byKey.set(entryKey, entry);
    }
    for (const name of names) {
      const actual = byKey.get(windows ? name.toLowerCase() : name);
      if (!actual) continue;
      const candidate = join(folder, actual);
      if (await isRunnableFile(candidate, platform)) return candidate;
    }
  }
  return null;
}

/**
 * Resolves `command` using the login shell's PATH first (so an existing Homebrew/npm/system
 * installation is always found and preferred), falling back to Anthropic's default user-folder
 * launcher (`~/.local/bin/claude` or `%USERPROFILE%\.local\bin\claude.exe`) only when not on PATH.
 */
export async function resolveCommandOnPath(
  command: string,
  options: {
    environment: () => Promise<Readonly<Record<string, string | undefined>>>;
    home: string;
    platform?: NodeJS.Platform;
  },
): Promise<string | null> {
  const platform = options.platform ?? process.platform;
  if (isAbsolute(command)) return (await isRunnableFile(command, platform)) ? command : null;

  const env = await options.environment();
  const found = await resolveCommandInFolders(
    command,
    splitSearchPath(envValue(env, "PATH"), platform),
    platform,
    envValue(env, "PATHEXT"),
  );
  if (found !== null) return found;

  if (command === "claude") {
    const local = localClaudeBinaryPath(options.home, platform);
    if (await isRunnableFile(local, platform)) return local;
  }
  return null;
}

/** Shares one in-flight PATH scan across concurrent callers while each later call scans fresh. */
export function createCommandFinder(
  command: string,
  options: Parameters<typeof resolveCommandOnPath>[1],
): () => Promise<string | null> {
  let pending: Promise<string | null> | null = null;
  return () => {
    if (pending) return pending;
    const scan = resolveCommandOnPath(command, options);
    pending = scan;
    const clear = () => {
      if (pending === scan) pending = null;
    };
    scan.then(clear, clear);
    return scan;
  };
}

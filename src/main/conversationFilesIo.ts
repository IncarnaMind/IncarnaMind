import { type Dirent, constants as fsConstants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../core/agents/conversationFilesFormat";

export const MANIFEST_FILE = ".incarnamind-library-manifest.json";
export const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
export const SYNC_CONCURRENCY = 64;

const OPEN_FLAGS =
  fsConstants.O_WRONLY |
  fsConstants.O_CREAT |
  fsConstants.O_TRUNC |
  (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0);

const READ_FLAGS =
  fsConstants.O_RDONLY |
  (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0) |
  (typeof fsConstants.O_NONBLOCK === "number" ? fsConstants.O_NONBLOCK : 0);

export interface ManifestEntry {
  contentKey: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
  ino: string;
}

export interface ManifestData {
  version: 1;
  libraryDir: string;
  index?: ManifestEntry;
  files: Record<string, ManifestEntry>;
}

export const isSafeSingleSegment = (value: string): boolean =>
  value !== "" &&
  value !== "." &&
  value !== ".." &&
  !value.includes("/") &&
  !value.includes("\\") &&
  !value.includes("\0");

export const errorCode = (error: unknown): string =>
  error instanceof Error && "code" in error ? String(error.code) : "";

function parseEntry(raw: unknown): ManifestEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.contentKey !== "string" ||
    typeof r.size !== "number" ||
    typeof r.mtimeNs !== "string" ||
    typeof r.ctimeNs !== "string" ||
    typeof r.ino !== "string"
  ) {
    return null;
  }
  return {
    contentKey: r.contentKey,
    size: r.size,
    mtimeNs: r.mtimeNs,
    ctimeNs: r.ctimeNs,
    ino: r.ino,
  };
}

export function parseManifest(raw: string): ManifestData | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (
      obj.version !== 1 ||
      !obj.files ||
      typeof obj.files !== "object" ||
      Array.isArray(obj.files)
    ) {
      return null;
    }
    const rawDir = obj.libraryDir;
    const libraryDir =
      rawDir === undefined
        ? CONVERSATION_LIBRARY_DIR
        : typeof rawDir === "string" && isSafeSingleSegment(rawDir)
          ? rawDir
          : null;
    if (libraryDir === null) return null;
    const files: Record<string, ManifestEntry> = {};
    for (const [key, val] of Object.entries(obj.files as Record<string, unknown>)) {
      const entry = parseEntry(val);
      if (entry) files[key] = entry;
    }
    const index = parseEntry(obj.index);
    return { version: 1, libraryDir, ...(index && { index }), files };
  } catch {
    return null;
  }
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

export async function runBatched<T>(
  items: readonly T[],
  run: (item: T) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < items.length; i += SYNC_CONCURRENCY) {
    await Promise.all(items.slice(i, i + SYNC_CONCURRENCY).map(run));
  }
}

export async function ensureOwnerDir(dir: string, ensured: Set<string>): Promise<void> {
  if (ensured.has(dir)) return;
  try {
    const info = await lstat(dir);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true, mode: 0o700 });
    }
  } catch (error: unknown) {
    if (errorCode(error) !== "ENOENT") throw error;
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }
  if (process.platform !== "win32") {
    await chmod(dir, 0o700).catch(() => undefined);
  }
  ensured.add(dir);
}

/** Reads a regular non-symlink file safely up to `maxBytes` without blocking on FIFOs (#4392). */
export async function readOwnerFile(absPath: string, maxBytes: number): Promise<string | null> {
  try {
    const info = await lstat(absPath);
    if (info.isSymbolicLink() || !info.isFile() || info.size > maxBytes) return null;
  } catch {
    return null;
  }
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(absPath, READ_FLAGS);
  } catch {
    return null;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const chunks: Buffer[] = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1));
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) return null;
      chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, total).toString("utf8");
  } catch {
    return null;
  } finally {
    await handle.close();
  }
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

export async function writeOwnerFile(
  absPath: string,
  text: string,
  contentKey: string,
): Promise<ManifestEntry> {
  try {
    const existing = await lstat(absPath);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      await rm(absPath, { recursive: true, force: true });
    }
  } catch (error: unknown) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  const bytes = Buffer.from(text, "utf8");
  const handle = await open(absPath, OPEN_FLAGS, 0o600);
  try {
    await handle.writeFile(bytes);
    if (process.platform !== "win32") {
      await handle.chmod(0o600).catch(() => undefined);
    }
    const stat = await handle.stat({ bigint: true });
    return {
      contentKey,
      size: Number(stat.size),
      mtimeNs: stat.mtimeNs.toString(),
      ctimeNs: stat.ctimeNs.toString(),
      ino: stat.ino.toString(),
    };
  } finally {
    await handle.close();
  }
}

export async function fileMatchesManifest(
  absPath: string,
  expectedKey: string,
  entry: ManifestEntry | undefined,
): Promise<boolean> {
  if (!entry || entry.contentKey !== expectedKey) return false;
  try {
    const stat = await lstat(absPath, { bigint: true });
    return (
      stat.isFile() &&
      !stat.isSymbolicLink() &&
      Number(stat.size) === entry.size &&
      stat.mtimeNs.toString() === entry.mtimeNs &&
      stat.ctimeNs.toString() === entry.ctimeNs &&
      stat.ino.toString() === entry.ino
    );
  } catch {
    return false;
  }
}

/** Prunes unexpected files, symlinks, and empty folders inside `library/` without following symlinks. */
export async function pruneUnexpected(
  dir: string,
  relPrefix: string,
  wantedFiles: ReadonlySet<string>,
  wantedDirs: ReadonlySet<string>,
): Promise<boolean> {
  let changed = false;
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error: unknown) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
  for (const entry of entries) {
    const rel = relPrefix === "" ? entry.name : `${relPrefix}/${entry.name}`;
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      await rm(full, { recursive: true, force: true });
      changed = true;
    } else if (entry.isDirectory()) {
      if (!wantedDirs.has(rel)) {
        await rm(full, { recursive: true, force: true });
        changed = true;
      } else if (await pruneUnexpected(full, rel, wantedFiles, wantedDirs)) {
        changed = true;
      }
    } else if (!wantedFiles.has(rel)) {
      await rm(full, { force: true });
      changed = true;
    }
  }
  return changed;
}

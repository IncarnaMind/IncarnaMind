import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join } from "node:path";
import { NotFoundError } from "../errors";
import type { Database } from "../storage";
import { isInside, openFile, pathIn } from "./files";

/** The pictures a Markdown file may show from beside it, by extension, with their media types. */
export const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

/** The largest picture shown beside a Markdown file, in bytes. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/**
 * Opens a picture a Markdown file shows (`![…](figures/map.png)`): `path`, as
 * written in the file, from the file's own folder or below it, links
 * followed and still inside it. Only images; nothing above the folder.
 * Rejects if it isn't one.
 */
export async function openImageBeside(
  documentPath: string,
  path: string,
): Promise<{ stream: ReadableStream<Uint8Array>; size: number; type: string }> {
  const parts = path.split(/[\\/]/);
  if (path === "" || isAbsolute(path) || parts.includes("..")) {
    throw new Error("Only a picture in the file's folder, or below it, is shown.");
  }
  const type = IMAGE_TYPES[extname(path).slice(1).toLowerCase()];
  if (!type) throw new Error("Not a picture.");
  const folder = await realpath(dirname(documentPath));
  const target = await realpath(join(folder, ...parts));
  if (target === folder || !isInside(folder, target)) {
    throw new Error("Only a picture in the file's folder, or below it, is shown.");
  }
  const info = await stat(target);
  if (!info.isFile() || info.size > MAX_IMAGE_BYTES) throw new Error("Not a picture to show.");
  return { ...(await openFile(target)), type };
}

export const foldVaultPath = (value: string): string =>
  value.normalize("NFC").toLocaleLowerCase("en-US");

export const isVaultImageExt = (target: string): boolean => {
  const ext = extname(target).slice(1).toLowerCase();
  return ext !== "" && ext in IMAGE_TYPES;
};

export interface ScannedVaultImage {
  relInVault: string;
  foldedRel: string;
  absPath: string;
  depth: number;
  isSymlink: boolean;
}

const depthOf = (rel: string): number => {
  let count = 0;
  for (const ch of rel) if (ch === "/") count++;
  return count;
};

export async function isInsideRealRoots(
  absPath: string,
  realVaultRoot: string,
  realLinkedRoot: string,
): Promise<boolean> {
  try {
    const resolved = await realpath(absPath);
    return (
      resolved !== realVaultRoot &&
      isInside(realVaultRoot, resolved) &&
      isInside(realLinkedRoot, resolved)
    );
  } catch {
    return false;
  }
}

export async function scanVaultImages(vaultAbsRoot: string): Promise<ScannedVaultImage[]> {
  const found: ScannedVaultImage[] = [];
  const walkDir = async (absDir: string, relDir: string): Promise<void> => {
    let entries: string[];
    try {
      entries = await readdir(absDir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith(".") || name === "node_modules") continue;
      const abs = join(absDir, name);
      const rel = relDir === "" ? name : `${relDir}/${name}`;
      let info: Awaited<ReturnType<typeof lstat>>;
      try {
        info = await lstat(abs);
      } catch {
        continue;
      }
      if (info.isDirectory()) {
        await walkDir(abs, rel);
      } else if ((info.isFile() || info.isSymbolicLink()) && isVaultImageExt(name)) {
        found.push({
          relInVault: rel,
          foldedRel: foldVaultPath(rel),
          absPath: abs,
          depth: depthOf(rel),
          isSymlink: info.isSymbolicLink(),
        });
      }
    }
  };
  await walkDir(vaultAbsRoot, "");
  return found;
}

export interface VaultLinkCacheEntry<T> {
  realLinkedRoot: string;
  realVaultRoot: string;
  docs: T;
  images: T | null;
}

/**
 * Keeps a vault's resolved Document and image indexes in memory across opens until a file in
 * that Linked folder is added, moved, removed or reconciled (#576).
 */
export interface VaultLinkCache<T = unknown> {
  get(linkedFolderId: string, vaultRoot: string): VaultLinkCacheEntry<T> | undefined;
  set(linkedFolderId: string, vaultRoot: string, entry: VaultLinkCacheEntry<T>): void;
  invalidateFolder(linkedFolderId: string): void;
  clear(): void;
}

export function createVaultLinkCache<T = unknown>(): VaultLinkCache<T> {
  const entries = new Map<string, VaultLinkCacheEntry<T>>();
  const keyOf = (linkedFolderId: string, vaultRoot: string) => `${linkedFolderId}\0${vaultRoot}`;
  return {
    get: (linkedFolderId, vaultRoot) => entries.get(keyOf(linkedFolderId, vaultRoot)),
    set: (linkedFolderId, vaultRoot, entry) => {
      entries.set(keyOf(linkedFolderId, vaultRoot), entry);
    },
    invalidateFolder(linkedFolderId) {
      const prefix = `${linkedFolderId}\0`;
      for (const key of entries.keys()) {
        if (key.startsWith(prefix)) entries.delete(key);
      }
    },
    clear() {
      entries.clear();
    },
  };
}

const VAULT_IMAGE_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const VAULT_IMAGE_SCHEME_RE =
  /^(?:[a-zA-Z][a-zA-Z\d+.-]*:(?:\/\/|\/|\\)|(?:file|mailto|data|javascript|vbscript):)/i;

/**
 * Opens an embedded image inside an Obsidian vault by its path relative to the vault root,
 * rejecting anything outside the vault or Linked folder, non-images, and files over MAX_IMAGE_BYTES.
 */
export async function openVaultImage(
  db: Database,
  row: { vault_root: string | null; linked_folder_id: string | null },
  vaultRelPath: string,
): Promise<{ stream: ReadableStream<Uint8Array>; size: number; type: string }> {
  if (row.vault_root === null || row.linked_folder_id === null) {
    throw new NotFoundError({ key: "error.document.noSuchPicture" });
  }
  const parts = vaultRelPath.split(/[\\/]/);
  if (
    vaultRelPath === "" ||
    vaultRelPath.includes("\0") ||
    vaultRelPath.startsWith("/") ||
    vaultRelPath.startsWith("\\") ||
    isAbsolute(vaultRelPath) ||
    VAULT_IMAGE_DRIVE_RE.test(vaultRelPath) ||
    VAULT_IMAGE_SCHEME_RE.test(vaultRelPath) ||
    parts.includes("..")
  ) {
    throw new NotFoundError({ key: "error.document.noSuchPicture" });
  }
  const type = IMAGE_TYPES[extname(vaultRelPath).slice(1).toLowerCase()];
  if (!type) throw new NotFoundError({ key: "error.document.noSuchPicture" });
  const linked = db.get<{ path: string }>(
    "SELECT path FROM linked_folders WHERE id = ? AND deleted_at IS NULL",
    [row.linked_folder_id],
  );
  if (!linked) throw new NotFoundError({ key: "error.document.noSuchPicture" });
  const vaultAbsRoot = row.vault_root === "" ? linked.path : pathIn(linked.path, row.vault_root);
  const [realLinkedRoot, realVaultRoot] = await Promise.all([
    realpath(linked.path),
    realpath(vaultAbsRoot),
  ]);
  const target = await realpath(join(realVaultRoot, ...parts));
  if (
    target === realVaultRoot ||
    !isInside(realVaultRoot, target) ||
    !isInside(realLinkedRoot, target)
  ) {
    throw new NotFoundError({ key: "error.document.noSuchPicture" });
  }
  const info = await stat(target);
  if (!info.isFile() || info.size > MAX_IMAGE_BYTES) {
    throw new NotFoundError({ key: "error.document.noSuchPicture" });
  }
  return { ...(await openFile(target)), type };
}

/** Opens either a `vault:` image or a beside-file image for a Markdown Document (#576). */
export async function openDocumentPicture(
  db: Database,
  row: { kind: string; path: string; vault_root: string | null; linked_folder_id: string | null },
  path: string,
): Promise<{ stream: ReadableStream<Uint8Array>; size: number; type: string }> {
  try {
    return row.kind === "markdown" && path.startsWith("vault:")
      ? await openVaultImage(db, row, path.slice(6))
      : await openImageBeside(row.path, path);
  } catch (error) {
    throw new NotFoundError({ key: "error.document.noSuchPicture" }, { cause: error });
  }
}

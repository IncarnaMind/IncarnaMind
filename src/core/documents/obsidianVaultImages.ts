import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join } from "node:path";
import { InvalidInputError, NotFoundError } from "../errors";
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
    throw new NotFoundError("There is no such picture in the vault.");
  }
  const parts = vaultRelPath.split(/[\\/]/);
  if (
    vaultRelPath === "" ||
    vaultRelPath.includes("\0") ||
    isAbsolute(vaultRelPath) ||
    parts.includes("..")
  ) {
    throw new InvalidInputError("Invalid vault image path.");
  }
  const type = IMAGE_TYPES[extname(vaultRelPath).slice(1).toLowerCase()];
  if (!type) throw new NotFoundError("Not an image.");
  const linked = db.get<{ path: string }>(
    "SELECT path FROM linked_folders WHERE id = ? AND deleted_at IS NULL",
    [row.linked_folder_id],
  );
  if (!linked) throw new NotFoundError("Linked folder not found.");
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
    throw new NotFoundError("Only pictures inside the vault are shown.");
  }
  const info = await stat(target);
  if (!info.isFile() || info.size > MAX_IMAGE_BYTES)
    throw new NotFoundError("Not a picture to show.");
  return { ...(await openFile(target)), type };
}

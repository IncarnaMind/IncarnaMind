/**
 * Opens pictures beside a Markdown file (`openImageBeside`) or inside an Obsidian vault
 * (`openVaultImage`), and locates embedded vault images by Obsidian's attachment rules
 * without walking the vault on disk (#576).
 */
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join } from "node:path";
import { NotFoundError } from "../errors";
import type { Database } from "../storage";
import { isInside, openFile, pathIn } from "./files";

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

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const UNSAFE_VAULT_TARGET_RE =
  /^(?:[a-zA-Z]:[\\/]|[a-zA-Z][a-zA-Z\d+.-]*:(?:\/\/|\/|\\)|(?:file|mailto|data|javascript|vbscript):)/i;

export const foldVaultPath = (value: string): string =>
  value.normalize("NFC").toLocaleLowerCase("en-US");

export const isVaultImageExt = (target: string): boolean => {
  const ext = extname(target).slice(1).toLowerCase();
  return ext !== "" && ext in IMAGE_TYPES;
};

export function normalizeInVault(baseDir: string, rawTarget: string): string | null {
  if (
    rawTarget === "" ||
    rawTarget.includes("\0") ||
    rawTarget.startsWith("/") ||
    rawTarget.startsWith("\\") ||
    UNSAFE_VAULT_TARGET_RE.test(rawTarget)
  ) {
    return null;
  }
  const stack = baseDir === "" ? [] : baseDir.split("/");
  for (const seg of rawTarget.replaceAll("\\", "/").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (stack.length === 0) return null;
      stack.pop();
    } else stack.push(seg);
  }
  return stack.length === 0 ? null : stack.join("/");
}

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

export async function readAttachmentFolder(vaultAbsRoot: string): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(vaultAbsRoot, ".obsidian", "app.json"), "utf8"),
    );
    const value =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>).attachmentFolderPath
        : null;
    return typeof value === "string" ? value.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Finds an embedded image by Obsidian's attachment placement rules without scanning the vault:
 * beside the note, then `.obsidian/app.json`'s `attachmentFolderPath` (`./`, `./sub`, or vault
 * folder), then the vault's top folder (and any explicit relative path in `target`).
 */
export async function findVaultImage(
  vaultAbsRoot: string,
  realVaultRoot: string,
  realLinkedRoot: string,
  sourceDir: string,
  rawTarget: string,
  attachmentFolder: string | null,
): Promise<string | null> {
  const normalized = rawTarget.replaceAll("\\", "/").replace(/\/+$/, "");
  const explicitRel = normalized.startsWith("./") || normalized.startsWith("../");
  const candidates: string[] = [];
  const push = (rel: string | null) => {
    if (rel && !candidates.includes(rel)) candidates.push(rel);
  };
  push(normalizeInVault(sourceDir, normalized));
  if (!explicitRel) {
    if (attachmentFolder && !normalized.includes("/")) {
      const folder = attachmentFolder.replaceAll("\\", "/").replace(/\/+$/, "");
      if (folder === "." || folder === "./") push(normalizeInVault(sourceDir, normalized));
      else if (folder.startsWith("./"))
        push(normalizeInVault(sourceDir, `${folder.slice(2)}/${normalized}`));
      else {
        const cleaned = folder.replace(/^\/+/, "");
        push(normalizeInVault("", cleaned ? `${cleaned}/${normalized}` : normalized));
      }
    }
    push(normalizeInVault("", normalized));
  }
  for (const rel of candidates) {
    const abs = pathIn(vaultAbsRoot, rel);
    if (!(await isInsideRealRoots(abs, realVaultRoot, realLinkedRoot))) continue;
    try {
      if ((await stat(abs)).isFile()) return rel;
    } catch {
      // absent at this candidate path
    }
  }
  return null;
}

export async function openImageBeside(
  documentPath: string,
  path: string,
): Promise<{ stream: ReadableStream<Uint8Array>; size: number; type: string }> {
  const parts = path.split(/[\\/]/);
  const type = IMAGE_TYPES[extname(path).slice(1).toLowerCase()];
  if (path === "" || isAbsolute(path) || parts.includes("..") || !type) {
    throw new Error("Not a picture to show.");
  }
  const folder = await realpath(dirname(documentPath));
  const target = await realpath(join(folder, ...parts));
  if (target === folder || !isInside(folder, target)) throw new Error("Outside folder.");
  const info = await stat(target);
  if (!info.isFile() || info.size > MAX_IMAGE_BYTES) throw new Error("Not a picture to show.");
  return { ...(await openFile(target)), type };
}

export async function openVaultImage(
  db: Database,
  row: { vault_root: string | null; linked_folder_id: string | null },
  vaultRelPath: string,
): Promise<{ stream: ReadableStream<Uint8Array>; size: number; type: string }> {
  const parts = vaultRelPath.split(/[\\/]/);
  const type = IMAGE_TYPES[extname(vaultRelPath).slice(1).toLowerCase()];
  if (
    row.vault_root === null ||
    row.linked_folder_id === null ||
    !type ||
    vaultRelPath === "" ||
    vaultRelPath.includes("\0") ||
    vaultRelPath.startsWith("/") ||
    vaultRelPath.startsWith("\\") ||
    isAbsolute(vaultRelPath) ||
    UNSAFE_VAULT_TARGET_RE.test(vaultRelPath) ||
    parts.includes("..")
  ) {
    throw new NotFoundError({ key: "error.document.noSuchPicture" });
  }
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
  if (!info.isFile() || info.size > MAX_IMAGE_BYTES)
    throw new NotFoundError({ key: "error.document.noSuchPicture" });
  return { ...(await openFile(target)), type };
}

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

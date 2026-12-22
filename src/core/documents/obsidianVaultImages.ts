/**
 * The pictures a Markdown file shows: those beside it, and those a note in an Obsidian vault
 * embeds (#576), found where Obsidian puts attachments rather than by walking the vault.
 */
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join } from "node:path";
import { EMBEDDED_PICTURE } from "../../shared/documentViewer";
import { NotFoundError } from "../errors";
import type { Database } from "../storage";
import { isInside, openFile, parentOf, pathIn } from "./files";

/** The pictures a Markdown file may show, by extension, with their media types. */
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

/** The largest picture shown in a Markdown file, in bytes. */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** Obsidian's own app.json is about 1 KB. */
const MAX_SETTINGS_BYTES = 64 * 1024;
const OUTSIDE_TARGET =
  /^(?:[\\/]|[a-zA-Z]:[\\/]|[a-zA-Z][a-zA-Z\d+.-]*:(?:\/\/|\/|\\)|(?:file|mailto|data|javascript|vbscript):)/i;

export interface OpenedPicture {
  stream: ReadableStream<Uint8Array>;
  size: number;
  type: string;
}

export interface VaultPlace {
  linkedFolderId: string;
  vaultRoot: string;
  /** The vault's folder with links followed, inside the Linked folder's. */
  realRoot: string;
  /** The note's folder in the vault, "" for its top. */
  noteFolder: string;
}

const imageType = (path: string): string | undefined =>
  IMAGE_TYPES[extname(path).slice(1).toLowerCase()];

export const isVaultImage = (target: string): boolean => imageType(target) !== undefined;

/** A path in the Linked folder as one in the vault at `vaultRoot`, or null outside it. */
export const pathInVault = (vaultRoot: string, relative: string): string | null =>
  vaultRoot === ""
    ? relative
    : relative.startsWith(`${vaultRoot}/`)
      ? relative.slice(vaultRoot.length + 1)
      : null;

/** The vault a note is in, on this computer now; null when it isn't in one, or that can't be reached. */
export async function vaultPlaceOf(db: Database, documentId: string): Promise<VaultPlace | null> {
  const note = db.get<{ folder: string; folderPath: string; path: string; vaultRoot: string }>(
    `SELECT f.id AS folder, f.path AS folderPath, d.relative_path AS path, d.vault_root AS vaultRoot
     FROM documents d JOIN linked_folders f ON f.id = d.linked_folder_id AND f.deleted_at IS NULL
     WHERE d.id = ? AND d.deleted_at IS NULL AND d.vault_root IS NOT NULL
       AND d.relative_path IS NOT NULL`,
    [documentId],
  );
  const path = note ? pathInVault(note.vaultRoot, note.path) : null;
  if (!note || path === null) return null;
  try {
    const realFolder = await realpath(note.folderPath);
    const realRoot = await realpath(pathIn(note.folderPath, note.vaultRoot));
    if (!isInside(realFolder, realRoot)) return null;
    return {
      linkedFolderId: note.folder,
      vaultRoot: note.vaultRoot,
      realRoot,
      noteFolder: parentOf(path),
    };
  } catch {
    return null;
  }
}

/** `target` from the folder `from` of a vault, or null where it names nothing inside the vault. */
export function targetInVault(from: string, target: string): string | null {
  if (target === "" || target.includes("\0") || OUTSIDE_TARGET.test(target)) return null;
  const parts = from === "" ? [] : from.split("/");
  for (const part of target.replaceAll("\\", "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (parts.pop() === undefined) return null;
  }
  return parts.length === 0 ? null : parts.join("/");
}

/** A path with links followed, when it is still inside the vault; else null. */
export async function realInVault(vault: VaultPlace, path: string): Promise<string | null> {
  const real = await realpath(path).catch(() => null);
  return real !== null && real !== vault.realRoot && isInside(vault.realRoot, real) ? real : null;
}

async function attachmentFolder(vault: VaultPlace): Promise<string> {
  const path = await realInVault(vault, join(vault.realRoot, ".obsidian", "app.json"));
  if (path === null) return "";
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_SETTINGS_BYTES) return "";
    const settings: unknown = JSON.parse(await readFile(path, "utf8"));
    const folder =
      settings !== null && typeof settings === "object" && "attachmentFolderPath" in settings
        ? settings.attachmentFolderPath
        : "";
    return typeof folder === "string" ? folder.trim().replaceAll("\\", "/") : "";
  } catch {
    return ""; // Obsidian's own default: the vault's top folder
  }
}

/**
 * The picture a note embeds as `target`: beside the note, then in the vault's attachment folder
 * ("./" is the note's own), then from the vault's top. Null when there is none.
 */
export async function findVaultImage(vault: VaultPlace, target: string): Promise<string | null> {
  const named = target.replaceAll("\\", "/");
  const places = [targetInVault(vault.noteFolder, named)];
  if (!/^\.\.?\//.test(named)) {
    if (!named.includes("/")) {
      const folder = await attachmentFolder(vault);
      const from = /^\.(?:\/|$)/.test(folder) ? vault.noteFolder : "";
      places.push(
        targetInVault(from, `${folder.replace(/^\/+/, "")}/${named}`.replace(/^\/+/, "")),
      );
    }
    places.push(targetInVault("", named));
  }
  for (const place of places) {
    const real = place === null ? null : await realInVault(vault, pathIn(vault.realRoot, place));
    if (real !== null && (await stat(real).catch(() => null))?.isFile()) return real;
  }
  return null;
}

async function openPicture(path: string, type: string | undefined): Promise<OpenedPicture> {
  const info = await stat(path);
  if (!type || !info.isFile() || info.size > MAX_IMAGE_BYTES) {
    throw new Error("Not a picture to show.");
  }
  return { ...(await openFile(path)), type };
}

/**
 * Opens a picture a Markdown file shows (`![…](figures/map.png)`): `path`, as
 * written in the file, from the file's own folder or below it, links
 * followed and still inside it. Only images; nothing above the folder.
 * Rejects if it isn't one.
 */
export async function openImageBeside(documentPath: string, path: string): Promise<OpenedPicture> {
  const parts = path.split(/[\\/]/);
  if (path === "" || isAbsolute(path) || parts.includes("..")) {
    throw new Error("Only a picture in the file's folder, or below it, is shown.");
  }
  const folder = await realpath(dirname(documentPath));
  const target = await realpath(join(folder, ...parts));
  if (target === folder || !isInside(folder, target)) {
    throw new Error("Only a picture in the file's folder, or below it, is shown.");
  }
  return openPicture(target, imageType(path));
}

/** What a resolved embed is opened by: its target, and the vault it was looked up in. */
export const embeddedPicture = (vault: VaultPlace, target: string): string =>
  `${EMBEDDED_PICTURE}${JSON.stringify([vault.linkedFolderId, vault.vaultRoot, target])}`;

/** Looked up again rather than taken from the request: the note may be in another vault by now. */
async function openEmbedded(db: Database, documentId: string, picture: string) {
  const vault = await vaultPlaceOf(db, documentId);
  const [linkedFolderId, vaultRoot, target] = JSON.parse(
    picture.slice(EMBEDDED_PICTURE.length),
  ) as unknown[];
  if (
    vault === null ||
    vault.linkedFolderId !== linkedFolderId ||
    vault.vaultRoot !== vaultRoot ||
    typeof target !== "string"
  ) {
    throw new Error("Not a picture of the vault the note is in.");
  }
  const path = await findVaultImage(vault, target);
  if (path === null) throw new Error("No such picture in the vault.");
  return openPicture(path, imageType(target));
}

export async function openDocumentPicture(
  db: Database,
  note: { id: string; path: string; vault_root: string | null },
  picture: string,
): Promise<OpenedPicture> {
  try {
    return note.vault_root !== null && picture.startsWith(EMBEDDED_PICTURE)
      ? await openEmbedded(db, note.id, picture)
      : await openImageBeside(note.path, picture);
  } catch (error) {
    throw new NotFoundError({ key: "error.document.noSuchPicture" }, { cause: error });
  }
}

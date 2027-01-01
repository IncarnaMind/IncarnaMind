/**
 * The User's files, read where they are (ADR-0010). This module only ever
 * reads them; writing a deck the User edits by hand or confirms an AI change on
 * goes through `src/core/decks/places.ts`.
 */
import { createHash } from "node:crypto";
import { once } from "node:events";
import { type BigIntStats, createReadStream, type Stats } from "node:fs";
import { opendir, stat } from "node:fs/promises";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import { nameOnOneLine } from "../../shared/documentNames";
import type { DocumentKind } from "../api";

/**
 * The file extensions of each kind of Document, lower case, without the dot.
 * A new kind is added here, with its extractor (./extract).
 */
export const DOCUMENT_EXTENSIONS: Readonly<Record<DocumentKind, readonly string[]>> = {
  pdf: ["pdf"],
  text: ["txt"],
  markdown: ["md", "markdown"],
  docx: ["docx"],
  pptx: ["pptx"],
  xlsx: ["xlsx"],
  csv: ["csv"],
  // A picture is read as a scanned page is, with the text recognition model (#762).
  image: ["jpg", "jpeg", "png", "webp", "heic", "heif"],
  rtf: ["rtf"],
  // A saved .html file; a page saved by its address is a web page Document (#261).
  html: ["html", "htm", "xhtml"],
  // Saved by their address, never added as files: a .html file isn't a web page Document.
  web: [],
  transcript: ["vtt"],
};

/**
 * Document formats IncarnaMind doesn't read yet, by extension: a file with one
 * is left out of a search, and says so (#740), saved mail (#5038) and web archives too (#5152). Other kinds
 * of file (programs, videos) aren't Documents, and aren't named.
 */
export const UNREAD_FORMATS: ReadonlySet<string> = new Set([
  ".doc",
  ".dot",
  ".docm",
  ".xls",
  ".xlt",
  ".xlsm",
  ".xlsb",
  ".ppt",
  ".pot",
  ".pps",
  ".pptm",
  ".wps",
  ".et",
  ".dps",
  ".caj",
  ".odt",
  ".ods",
  ".odp",
  ".pages",
  ".numbers",
  ".key",
  ".wpd",
  ".eml",
  ".msg",
  ".mhtml",
  ".mht",
  ".webarchive",
]);

const KINDS: ReadonlyMap<string, DocumentKind> = new Map(
  Object.entries(DOCUMENT_EXTENSIONS).flatMap(([kind, extensions]) =>
    extensions.map((extension) => [`.${extension}`, kind as DocumentKind] as const),
  ),
);

/** The kind of Document a file would be, from its extension; undefined if it isn't supported. */
export const kindOf = (path: string): DocumentKind | undefined =>
  KINDS.get(extname(path).toLowerCase());

/**
 * Why a file no kind IncarnaMind reads is named for is skipped (#4032): its name has no
 * extension, or spaces after one IncarnaMind reads, or it is another kind.
 */
export function unknownKindReason(
  path: string,
): "no-extension" | "extension-spaces" | "unsupported-type" {
  const name = basename(path);
  const trimmed = name.trimEnd();
  if (trimmed !== name && KINDS.has(extname(trimmed).toLowerCase())) return "extension-spaces";
  return extname(trimmed) === "" ? "no-extension" : "unsupported-type";
}

/** The file name without its extension, or the whole name if that leaves nothing. */
export const nameFromPath = (path: string) =>
  nameOnOneLine(basename(path, extname(path))).trim() || nameOnOneLine(basename(path));

/** Whether `path` is `folder` itself or somewhere inside it. Both absolute. */
export function isInside(folder: string, path: string): boolean {
  if (path === folder) return true;
  return path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

/** `path` relative to `folder`, with "/" between names whatever the OS: "" for the folder itself. */
export const relativePath = (folder: string, path: string): string =>
  relative(folder, path).split(sep).join("/");

/** The file at `relative` ("/" between names) inside `folder`, on this computer. */
export const pathIn = (folder: string, relative: string) => join(folder, ...relative.split("/"));

// The old layout, before ADR-0010, copied each Document's file into the data folder's "documents",
// named by its content hash: a file of the User's in there, such as a Linked folder's, is not one.
export const isLegacyCopy = (dataDir: string, path: string): boolean =>
  dirname(path) === join(dataDir, "documents") &&
  /^[0-9a-f]{64}(\.[a-z0-9]+)?$/.test(basename(path));

/** The relative path of the folder a relative file path is in: "" at the top. */
export const parentOf = (relative: string): string => {
  const at = relative.lastIndexOf("/");
  return at === -1 ? "" : relative.slice(0, at);
};

/** The Node errno code on `error`, or `"UNKNOWN"` when absent. */
export const errorCodeOf = (error: unknown): string =>
  (error as NodeJS.ErrnoException | undefined)?.code ?? "UNKNOWN";

/** The error means there is nothing at the path (or a file where a folder should be). */
export const isGone = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/**
 * Cloud placeholders: files a sync service lists without having downloaded
 * them. Reading one makes the service download it, so IncarnaMind never
 * reads them unless the User asks.
 *
 * - iCloud Drive before macOS 14 leaves a hidden stub, ".Paper.pdf.icloud",
 *   in place of "Paper.pdf".
 * - Since then, iCloud Drive, Dropbox, Google Drive and OneDrive on macOS
 *   leave "dataless" files: the file's size is set, but no block of it is
 *   stored on disk (`stat` reports zero blocks). Only trusted on macOS, where
 *   APFS reports blocks reliably; Linux file systems mounted from the network
 *   often report none.
 * - On Windows (OneDrive's Files On-Demand) so do they, but so does a small
 *   file NTFS keeps in its own table, so the file's attributes decide.
 */
export function iCloudStubTarget(name: string): string | null {
  const match = /^\.(.+)\.icloud$/.exec(name);
  return match?.[1] ?? null;
}

export const isDataless = (stats: { size: number | bigint; blocks: number | bigint }): boolean =>
  Number(stats.size) > 0 && Number(stats.blocks) === 0;

/** How this computer's cloud placeholders are told. */
export interface OnlineOnlyCheck {
  /** Zero blocks is enough (macOS). */
  detectDataless: boolean;
  /** Asked of a file with zero blocks (Windows): see `LinkedFolderOptions.isCloudPlaceholder`. */
  isCloudPlaceholder?: ((path: string, size: number) => Promise<boolean>) | undefined;
}

/** Whether the file at `path` is a cloud placeholder, told without reading it. */
export async function isOnlineOnly(
  check: OnlineOnlyCheck,
  path: string,
  stats: { size: number | bigint; blocks: number | bigint },
): Promise<boolean> {
  if (!isDataless(stats)) return false;
  return (
    check.detectDataless || ((await check.isCloudPlaceholder?.(path, Number(stats.size))) ?? false)
  );
}

/** Names never indexed in a Linked folder, wherever they are. Hidden names (".git") are left out too. */
const ALWAYS_IGNORED = new Set(["node_modules"]);

/** A glob over names: "*" matches within a name, "**" across "/", "?" one character. */
function globPattern(pattern: string): RegExp {
  let source = "";
  for (let at = 0; at < pattern.length; at++) {
    const char = pattern[at] as string;
    if (char === "*" && pattern[at + 1] === "*") {
      source += ".*";
      at++;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, "u");
}

/**
 * Whether a file or folder in a Linked folder is left out, given its path
 * relative to the Linked folder. Hidden files and folders (".git",
 * ".DS_Store"), Office's lock files ("~$Report.docx"), node_modules, and
 * anything matching one of the Linked folder's extra patterns: a pattern with
 * a "/" is matched against the whole relative path, one without against each
 * name in it.
 */
export function createIgnore(patterns: readonly string[] = []): (relative: string) => boolean {
  const whole = patterns.filter((pattern) => pattern.includes("/")).map(globPattern);
  const names = patterns.filter((pattern) => !pattern.includes("/")).map(globPattern);
  return (relative) => {
    if (relative === "") return false;
    for (const name of relative.split("/")) {
      // "~$Report.docx": the lock file Office keeps beside a file it has open.
      if (name.startsWith(".") || name.startsWith("~$") || ALWAYS_IGNORED.has(name)) return true;
      if (names.some((pattern) => pattern.test(name))) return true;
    }
    return whole.some((pattern) => pattern.test(relative));
  };
}

/** A supported file found in a folder, from its metadata only: nothing of it is read. */
export interface FoundFile {
  /** Absolute. For an iCloud stub, the path of the file it stands for. */
  path: string;
  kind: DocumentKind;
  size: number;
  mtimeMs: number;
  /** A cloud placeholder, not downloaded: never read unless the User asks. */
  onlineOnly: boolean;
  /** A macOS `.Name.ext.icloud` stub, whose size and time are the stub's own, not the file's. */
  stub?: true;
  /** File identity read from the same stat/lstat that found the file, when available. */
  identity?: FileIdentity | null;
  /** Relative POSIX path of the enclosing Obsidian vault root inside the Linked folder, or null (#576). */
  vaultRoot?: string | null;
  /** A picture or frame a browser saved beside a page, in its "page_files" folder: no new Document (#5152). */
  besidePage?: true;
}

/**
 * Whether a stored path is one of this system's. A data folder brought from another computer can
 * hold a Mac's on Windows, or the reverse: Node reads the first from the root of the drive, and the
 * second as relative to where the app runs.
 */
export const isPathHere = (path: string): boolean =>
  sep === "\\" ? /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path) : path.startsWith("/");

/** The name of the file or folder at a stored path, also one of another system's. */
export const nameAt = (path: string): string =>
  (isPathHere(path) ? basename(path) : path.split(/[\\/]/).findLast((part) => part !== "")) || path;

/** A file's size and modified time, or undefined if there is no file at the path. */
export async function statFile(path: string): Promise<Stats | undefined> {
  if (!isPathHere(path)) return undefined;
  try {
    const info = await stat(path);
    return info.isFile() ? info : undefined;
  } catch (error) {
    if (isGone(error)) return undefined;
    throw error;
  }
}

/** Exact `Stats.mtimeMs` from a `BigIntStats` (whose own `.mtimeMs` truncates sub-millisecond precision). */
export const mtimeMsOf = (info: Pick<BigIntStats, "mtimeNs">): number =>
  Number(info.mtimeNs / 1_000_000_000n) * 1_000 + Number(info.mtimeNs % 1_000_000_000n) / 1e6;

/** Metadata signature of a file shared by `watchSweep` and `settle` so both agree when nothing changed. */
export const fileSignatureOf = (info: Pick<BigIntStats, "size" | "mtimeNs" | "ino">): string =>
  `f:${info.size}:${mtimeMsOf(info)}:${info.ino > 0n ? info.ino : ""}`;

/** A file's metadata and disk identity in one syscall, or undefined if there is no file at the path. */
export async function statFileBig(path: string): Promise<BigIntStats | undefined> {
  if (!isPathHere(path)) return undefined;
  try {
    const info = await stat(path, { bigint: true });
    return info.isFile() ? info : undefined;
  } catch (error) {
    if (isGone(error)) return undefined;
    throw error;
  }
}

/** Reads what a file's identity on its disk is made of: Node's `stat`, with exact numbers. */
export type StatIdentity = (
  path: string,
) => Promise<Pick<BigIntStats, "dev" | "ino" | "birthtimeNs">>;

export const statIdentity: StatIdentity = (path) => stat(path, { bigint: true });

/**
 * Which file this is on this computer's disks (#389): its device, and its file
 * number with its creation time, which stay the same while it is moved or
 * edited in place on that disk. A file number can be given to a new file once
 * its own is deleted; the creation time tells them apart. Decimal text, since
 * file numbers can be too big for a JavaScript number (Windows' are 64-bit).
 * `number` and `createdNs` are null where the file system gives none.
 */
export interface FileIdentity {
  device: string;
  number: string | null;
  createdNs: string | null;
}

export const fileIdentity = (
  stats: Pick<BigIntStats, "dev" | "ino" | "birthtimeNs">,
): FileIdentity => ({
  device: String(stats.dev),
  number: stats.ino > 0n ? String(stats.ino) : null,
  createdNs: stats.birthtimeNs > 0n ? String(stats.birthtimeNs) : null,
});

/** Whether there is a folder at the path. Any failure counts as no. */
export async function isFolder(path: string): Promise<boolean> {
  if (!isPathHere(path)) return false;
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Checks whether `path` is a reachable directory, absent (`gone`), or refused (`unreadable`). */
export async function probeFolder(path: string): Promise<"ok" | "gone" | { unreadable: string }> {
  if (!isPathHere(path)) return "gone";
  try {
    if (!(await stat(path)).isDirectory()) return "gone";
    // A folder there that it may not list is refused here, not found so by the walk after.
    await (await opendir(path)).close();
    return "ok";
  } catch (error) {
    return isGone(error) ? "gone" : { unreadable: errorCodeOf(error) };
  }
}

export interface HashedFile {
  /** SHA-256 of the bytes read, hex. */
  contentHash: string;
  size: number;
}

/** Reads a file through once, hashing it. Rejects if it can't be read (e.g. ENOENT). */
export async function hashFile(path: string): Promise<HashedFile> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { contentHash: hash.digest("hex"), size };
}

export const hashBytes = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/**
 * Opens a file for reading, as a Web stream of its bytes, with its size now.
 * Rejects (e.g. with ENOENT) if it can't be opened, before any byte is read.
 */
export async function openFile(
  path: string,
): Promise<{ stream: ReadableStream<Uint8Array>; size: number }> {
  const stream = createReadStream(path);
  try {
    await once(stream, "open");
  } catch (error) {
    stream.destroy();
    throw error;
  }
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch (error) {
    stream.destroy();
    throw error;
  }
  return { stream: Readable.toWeb(stream) as ReadableStream<Uint8Array>, size };
}

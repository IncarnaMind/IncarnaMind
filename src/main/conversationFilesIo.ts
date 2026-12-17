import { constants as fsConstants } from "node:fs";
import { chmod, lstat, mkdir, open, rm, unlink } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import type { ConversationFilePathBinding } from "../core/agents/conversationFilesAdapter";
import {
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../core/agents/conversationFilesFormat";
import {
  resolveSerializedBindings,
  splitManifestBindings,
} from "../core/agents/conversationFilesPaths";
import { UNSAFE_OBJECT_KEYS, unknownFieldsOf } from "./conversationFilesStateFormat";
import { writeText } from "./conversationFilesWritePieces";

export {
  chooseLibraryDir,
  claimNewLibraryDir,
  runBatched,
  runBatchedAll,
} from "./conversationFilesDirs";
export { pruneUnexpected } from "./conversationFilesPrune";
export { toSafeSegments } from "./conversationFilesStateFormat";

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
  sha256?: string;
  [key: string]: unknown;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;
const KNOWN_ENTRY_KEYS = new Set(["contentKey", "size", "mtimeNs", "ctimeNs", "ino", "sha256"]);
const KNOWN_MANIFEST_KEYS = new Set([
  "version",
  "libraryDir",
  "conversationKey",
  "index",
  "files",
  "bindings",
  "unrecognizedBindings",
]);

export interface ManifestData {
  version: 1;
  libraryDir: string;
  conversationKey?: string;
  index?: ManifestEntry;
  files: Record<string, ManifestEntry>;
  bindings?: Record<string, ConversationFilePathBinding>;
  unrecognizedBindings?: unknown;
  [key: string]: unknown;
}

/** Preserves unknown top-level fields and unrecognized `bindings` from `prev` when rewriting a manifest. */
export function mergeManifest(
  prev: ManifestData | null | undefined,
  next: ManifestData,
): ManifestData {
  const { unrecognizedBindings: _drop, bindings: nextBindings, ...restNext } = next;
  const serializedBindings = resolveSerializedBindings(prev, nextBindings);
  return {
    ...(prev ? unknownFieldsOf(prev, KNOWN_MANIFEST_KEYS) : undefined),
    ...restNext,
    ...(serializedBindings !== undefined && {
      bindings: serializedBindings as Record<string, ConversationFilePathBinding>,
    }),
  };
}

export const isSafeSingleSegment = (value: string): boolean =>
  value !== "" &&
  value !== "." &&
  value !== ".." &&
  !value.includes("/") &&
  !value.includes("\\") &&
  !value.includes("\0");

const FALLBACK_DIR_PATTERN = new RegExp(`^${CONVERSATION_LIBRARY_FALLBACK_DIR}-\\d+$`);

export const isCandidateMirroredDir = (name: string): boolean =>
  name === CONVERSATION_LIBRARY_DIR ||
  name === CONVERSATION_LIBRARY_FALLBACK_DIR ||
  FALLBACK_DIR_PATTERN.test(name);

export function isStrictlyInside(realParent: string, realChild: string): boolean {
  const rel = relative(realParent, realChild);
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith("../") &&
    !rel.startsWith("..\\") &&
    !isAbsolute(rel)
  );
}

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
  const sha256 = typeof r.sha256 === "string" && SHA256_HEX.test(r.sha256) ? r.sha256 : undefined;
  return {
    ...unknownFieldsOf(r, KNOWN_ENTRY_KEYS),
    contentKey: r.contentKey,
    size: r.size,
    mtimeNs: r.mtimeNs,
    ctimeNs: r.ctimeNs,
    ino: r.ino,
    ...(sha256 && { sha256 }),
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
        : typeof rawDir === "string" && isCandidateMirroredDir(rawDir)
          ? rawDir
          : null;
    if (libraryDir === null) return null;
    const files: Record<string, ManifestEntry> = {};
    for (const [key, val] of Object.entries(obj.files as Record<string, unknown>)) {
      if (UNSAFE_OBJECT_KEYS.has(key)) continue;
      const entry = parseEntry(val);
      if (entry) files[key] = entry;
    }
    const index = parseEntry(obj.index);
    const split = splitManifestBindings(obj.bindings);
    const conversationKey =
      typeof obj.conversationKey === "string" && obj.conversationKey !== ""
        ? obj.conversationKey
        : undefined;
    return {
      ...unknownFieldsOf(obj, KNOWN_MANIFEST_KEYS),
      version: 1,
      libraryDir,
      ...(conversationKey && { conversationKey }),
      ...(index && { index }),
      files,
      ...split,
    };
  } catch {
    return null;
  }
}

export async function ensureOwnerDir(dir: string, ensured: Set<string>): Promise<void> {
  if (ensured.has(dir)) return;
  try {
    const info = await lstat(dir);
    if (info.isSymbolicLink()) {
      await unlink(dir);
      await mkdir(dir, { recursive: true, mode: 0o700 });
    } else if (!info.isDirectory()) {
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

export type OwnerFileRead =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" }
  | { readonly kind: "error"; readonly error: Error };

const toError = (value: unknown): Error =>
  value instanceof Error ? value : new Error(String(value));

/**
 * Reads a regular non-symlink file safely up to `maxBytes` without blocking on FIFOs (#4392),
 * distinguishing absent (`missing`), non-regular/oversized (`invalid`), and OS open/read errors.
 */
export async function readOwnerFileStatus(
  absPath: string,
  maxBytes: number,
): Promise<OwnerFileRead> {
  try {
    const info = await lstat(absPath);
    if (info.isSymbolicLink() || !info.isFile() || info.size > maxBytes) {
      return { kind: "invalid" };
    }
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing" };
    return { kind: "error", error: toError(error) };
  }
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(absPath, READ_FLAGS);
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing" };
    if (code === "ELOOP") return { kind: "invalid" };
    return { kind: "error", error: toError(error) };
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes) return { kind: "invalid" };
    const chunks: Buffer[] = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1));
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) return { kind: "invalid" };
      chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
    }
    return { kind: "ok", text: Buffer.concat(chunks, total).toString("utf8") };
  } catch (error: unknown) {
    return { kind: "error", error: toError(error) };
  } finally {
    await handle.close();
  }
}

/** Reads a regular non-symlink file safely up to `maxBytes`, returning null if absent or unreadable. */
export async function readOwnerFile(absPath: string, maxBytes: number): Promise<string | null> {
  const res = await readOwnerFileStatus(absPath, maxBytes);
  return res.kind === "ok" ? res.text : null;
}

/** Writes a copy we own; given `between`, a large one is written a piece at a time (#4392). */
export async function writeOwnerFile(
  absPath: string,
  text: string,
  contentKey: string,
  between?: () => Promise<void>,
): Promise<ManifestEntry> {
  try {
    const existing = await lstat(absPath);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      await rm(absPath, { recursive: true, force: true });
    }
  } catch (error: unknown) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  const handle = await open(absPath, OPEN_FLAGS, 0o600);
  try {
    const sha256 = await writeText(handle, text, between);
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
      sha256,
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

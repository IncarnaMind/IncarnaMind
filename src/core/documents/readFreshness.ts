import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { DocumentKind } from "../api";
import { readReference } from "../referenceRecords/read";
import { type ExtractionError, tooLargeToOpen } from "./formats/errors";
import { MAX_HTML_BYTES } from "./formats/html";
import { isPackageKind, MAX_PACKAGE_BYTES } from "./formats/zip";
import type { ProcessingResult } from "./processing";

export interface ReadStamp {
  readonly mtimeMs: number;
  readonly size: number;
}

/** Captures a file's mtime and size right before reading so concurrent writes are detected (#462). */
export async function startReadStamp(file: string): Promise<ReadStamp | null> {
  try {
    const info = await stat(file);
    return { mtimeMs: info.mtimeMs, size: info.size };
  } catch {
    return null;
  }
}

/**
 * Checks whether `file` changed between `before` and the end of reading/extracting it (#462).
 * Uses two cheap `stat()` calls and zero extra file reads when nothing changed.
 */
export async function finishReadStamp(
  file: string,
  before: ReadStamp | null,
  readBytesLength: number,
): Promise<{ readonly changedWhileReading?: true }> {
  const after = await startReadStamp(file);
  if (
    before !== null &&
    (after === null ||
      before.mtimeMs !== after.mtimeMs ||
      before.size !== after.size ||
      readBytesLength !== after.size)
  ) {
    return { changedWhileReading: true };
  }
  return {};
}

const MB = 1024 * 1024;

/**
 * The largest text, Markdown or subtitle file read, in megabytes. The app's own thread holds its
 * text whole once it is read: 150 MB took 1.3 GB of that thread's memory, and 250 MB went past
 * what the thread may take, which closes the app.
 */
export const MAX_TEXT_MB = 150;

const TEXT_KINDS: ReadonlySet<DocumentKind> = new Set(["text", "markdown", "transcript"]);

/** The largest file of `kind` read, in megabytes; null for a kind with no limit of its own size. */
export function fileSizeLimit(kind: DocumentKind): number | null {
  if (isPackageKind(kind)) return MAX_PACKAGE_BYTES / MB;
  if (kind === "html") return MAX_HTML_BYTES / MB;
  return TEXT_KINDS.has(kind) ? MAX_TEXT_MB : null;
}

/** Why a file of `kind` and `size` bytes isn't read at all, or null if it can be. */
function sizeError(kind: DocumentKind, size: number): ExtractionError | null {
  const limit = fileSizeLimit(kind);
  return limit !== null && size > limit * MB ? tooLargeToOpen(limit) : null;
}

/**
 * A file too large to read (see `sizeError`), refused before it is read: its bytes are only
 * hashed as they stream past, for the version it is, so it is read again only once it changes.
 * Null for a file that isn't.
 */
export async function refuseTooLarge(
  file: string,
  kind: DocumentKind,
  onError: (error: unknown) => ProcessingResult,
): Promise<ProcessingResult | null> {
  try {
    const { size } = await stat(file);
    const refused = sizeError(kind, size);
    if (!refused) return null;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    return {
      outcome: "failed",
      reason: refused.reason,
      message: refused.message,
      contentHash: hash.digest("hex"),
      size,
      creationDate: null,
      title: null,
      reference: readReference({ kind, firstPages: [] }),
      properties: null,
    };
  } catch (error) {
    return onError(error);
  }
}

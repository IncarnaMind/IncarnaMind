import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { DocumentKind } from "../api";
import { readReference } from "../referenceRecords/read";
import { packageSizeError } from "./formats/zip";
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

/**
 * A Word, PowerPoint or Excel file too large to open (see `packageSizeError`), refused before it is
 * read: its bytes are only hashed as they stream past, for the version it is. Null for a file that isn't.
 */
export async function refuseTooLargePackage(
  file: string,
  kind: DocumentKind,
  onError: (error: unknown) => ProcessingResult,
): Promise<ProcessingResult | null> {
  try {
    const { size } = await stat(file);
    const refused = packageSizeError(size);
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

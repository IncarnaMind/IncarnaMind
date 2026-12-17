import { createHash, type Hash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** About 1 MB of text: encoded and hashed in a few ms on each system CI runs. */
export const WRITE_PIECE_CHARS = 1 << 20;

const COPY_TEMP = /^\..+\.\d+\.\d+\.incarnamind-part$/;
let tempSeq = 0;

/**
 * Where a copy of more than one piece is written until it is whole (#4392): beside it, so it is
 * put in place in one rename, and hidden, as a program listing the folder skips dot files.
 */
export function copyTempPath(absPath: string): string {
  tempSeq += 1;
  return join(dirname(absPath), `.${basename(absPath)}.${process.pid}.${tempSeq}.incarnamind-part`);
}

/** A copy being written, or left by a run that ended while writing one: ours, whatever it holds. */
export const isCopyTemp = (name: string): boolean => COPY_TEMP.test(name);

/** A write stopped between two pieces, by a Stop, a removal or the store closing. */
export class WriteStopped extends Error {
  constructor() {
    super("The write was stopped between two pieces.");
    this.name = "WriteStopped";
  }
}

/** A turn after each piece, and whether the write is to stop there. */
export interface WritePace {
  readonly between: () => Promise<void>;
  readonly stopped: () => boolean;
}

/**
 * Writes `text` a piece at a time, with a turn after each, so encoding and hashing a large copy
 * never holds the main process at once (#4392). A piece never ends inside a surrogate pair. Stopped
 * between two pieces, it throws `WriteStopped`, the file partly written.
 */
export async function writeInPieces(
  handle: FileHandle,
  text: string,
  hash: Hash,
  pace: WritePace,
  pieceChars = WRITE_PIECE_CHARS,
): Promise<void> {
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + pieceChars);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && end - at > 1 && last >= 0xd800 && last <= 0xdbff) end -= 1;
    const bytes = Buffer.from(text.slice(at, end), "utf8");
    hash.update(bytes);
    await handle.writeFile(bytes);
    at = end;
    await pace.between();
    if (at < text.length && pace.stopped()) throw new WriteStopped();
  }
}

/** Writes `text` at the handle and gives its SHA-256; a large one a piece at a time, given `pace`. */
export async function writeText(
  handle: FileHandle,
  text: string,
  pace?: WritePace,
): Promise<string> {
  const hash = createHash("sha256");
  if (pace && text.length > WRITE_PIECE_CHARS) {
    await writeInPieces(handle, text, hash, pace);
  } else {
    const bytes = Buffer.from(text, "utf8");
    hash.update(bytes);
    await handle.writeFile(bytes);
  }
  return hash.digest("hex");
}

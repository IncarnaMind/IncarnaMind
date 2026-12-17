import { createHash, type Hash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";

/** About 1 MB of text: encoded and hashed in a few ms on each system CI runs. */
export const WRITE_PIECE_CHARS = 1 << 20;

/**
 * Writes `text` a piece at a time, with `between` after each, so encoding and hashing a large copy
 * never holds the main process at once (#4392). A piece never ends inside a surrogate pair.
 */
export async function writeInPieces(
  handle: FileHandle,
  text: string,
  hash: Hash,
  between: () => Promise<void>,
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
    await between();
  }
}

/** Writes `text` at the handle and gives its SHA-256; a large one a piece at a time, given `between`. */
export async function writeText(
  handle: FileHandle,
  text: string,
  between?: () => Promise<void>,
): Promise<string> {
  const hash = createHash("sha256");
  if (between && text.length > WRITE_PIECE_CHARS) {
    await writeInPieces(handle, text, hash, between);
  } else {
    const bytes = Buffer.from(text, "utf8");
    hash.update(bytes);
    await handle.writeFile(bytes);
  }
  return hash.digest("hex");
}

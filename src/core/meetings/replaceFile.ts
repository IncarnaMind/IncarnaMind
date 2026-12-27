import { randomUUID } from "node:crypto";
import {
  closeSync,
  ftruncateSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { isHeldToReplace } from "../heldFile";

/**
 * Writes a file whole or not at all, by a rename over it. Windows refuses that while the file is
 * being read, as the window does after each Transcript line: it is then written in place.
 */
export function replaceFile(path: string, bytes: Uint8Array, rename = renameSync): void {
  const partial = `${path}.${randomUUID()}.part`;
  try {
    writeFileSync(partial, bytes);
    rename(partial, path);
  } catch (error) {
    if (!isHeldToReplace(error)) throw error;
    writeOver(path, bytes);
  } finally {
    rmSync(partial, { force: true });
  }
}

/** Never empties the file first, so a reader, or a quit halfway, still has the lines before. */
function writeOver(path: string, bytes: Uint8Array): void {
  const previous = readFileSync(path);
  const file = openSync(path, "r+");
  try {
    try {
      writeFileSync(file, bytes);
      ftruncateSync(file, bytes.byteLength);
    } catch (error) {
      try {
        let at = 0;
        while (at < previous.length) {
          const written = writeSync(file, previous, at, previous.length - at, at);
          if (written === 0) throw new Error("The Transcript could not be restored.");
          at += written;
        }
        ftruncateSync(file, previous.length);
      } catch (restoreError) {
        console.error("Restoring the Transcript after a failed write failed.", restoreError);
      }
      throw error;
    }
  } finally {
    closeSync(file);
  }
}

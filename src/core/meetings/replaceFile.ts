import { randomUUID } from "node:crypto";
import { closeSync, ftruncateSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { errorCodeOf } from "../errors";

/** What Windows answers when the file to replace is open in any program, this one too. */
const HELD = new Set(["EPERM", "EACCES", "EBUSY"]);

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
    if (!HELD.has(errorCodeOf(error) ?? "")) throw error;
    writeOver(path, bytes);
  } finally {
    rmSync(partial, { force: true });
  }
}

/** Never empties the file first, so a reader, or a quit halfway, still has the lines before. */
function writeOver(path: string, bytes: Uint8Array): void {
  const file = openSync(path, "r+");
  try {
    writeFileSync(file, bytes);
    ftruncateSync(file, bytes.byteLength);
  } finally {
    closeSync(file);
  }
}

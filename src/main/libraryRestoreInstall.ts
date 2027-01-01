import {
  closeSync,
  copyFileSync,
  existsSync,
  linkSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { DATABASE_FILE } from "../core/core/types";
import { flush, flushFolder } from "./libraryCopyFiles";

/** A copy already installed while its restore marker still waits to be removed. */
export function installedCopy(dataDir: string, aside: string, noOriginal = false): boolean {
  const file = join(dataDir, DATABASE_FILE);
  const marker = join(aside, `${DATABASE_FILE}.restored`);
  if (!existsSync(file) || !existsSync(marker)) return false;
  if (
    ["-wal", "-journal"].some(
      (ending) => (statSync(`${file}${ending}`, { throwIfNoEntry: false })?.size ?? 0) > 0,
    )
  )
    return false;
  const current = statSync(file);
  const prepared = statSync(marker);
  if (current.ino !== 0 && current.dev === prepared.dev && current.ino === prepared.ino)
    return true;
  if ((!noOriginal && !existsSync(join(aside, DATABASE_FILE))) || current.size !== prepared.size)
    return false;
  const left = openSync(file, "r");
  try {
    const right = openSync(marker, "r");
    try {
      const a = Buffer.alloc(64 * 1024);
      const b = Buffer.alloc(a.length);
      for (;;) {
        const read = readSync(left, a, 0, a.length, null);
        if (read !== readSync(right, b, 0, b.length, null)) return false;
        if (read === 0) return true;
        if (!a.subarray(0, read).equals(b.subarray(0, read))) return false;
      }
    } finally {
      closeSync(right);
    }
  } finally {
    closeSync(left);
  }
}

export function installRestored(dataDir: string, aside: string): void {
  const marker = join(aside, `${DATABASE_FILE}.restored`);
  const file = join(dataDir, DATABASE_FILE);
  const temporary = `${file}.installing`;
  rmSync(temporary, { force: true });
  try {
    try {
      linkSync(marker, temporary);
    } catch (error) {
      if (
        !["EXDEV", "EPERM", "ENOTSUP", "EOPNOTSUPP"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
      copyFileSync(marker, temporary);
      flush(temporary);
    }
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
  completeInstalled(dataDir, aside);
}

export function completeInstalled(dataDir: string, aside: string): void {
  rmSync(join(dataDir, `${DATABASE_FILE}.installing`), { force: true });
  flushFolder(dataDir);
  flushFolder(aside);
  rmSync(join(aside, `${DATABASE_FILE}.restored`));
  try {
    flushFolder(aside);
  } catch (error) {
    console.warn(
      "libraryRestore.markerRemovalNotFlushed",
      error instanceof Error ? error.message : String(error),
    );
  }
}

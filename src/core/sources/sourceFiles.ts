import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { safeFileName, writeNewFile } from "../fileNames";
import type { Database } from "../storage";

/** Writes a downloaded file into `folder` under a name free there; returns its path. */
export async function writeSourceFile(
  folder: string,
  title: string,
  extension: ".pdf" | ".md",
  data: Uint8Array,
): Promise<string> {
  await mkdir(folder, { recursive: true });
  return join(
    folder,
    await writeNewFile(folder, `${safeFileName(title, "Untitled")}${extension}`, data),
  );
}

/** Adds a downloaded copy; when that fails, removes it unless a Document, deleted or not, has it. */
export async function addSourceFile<T>(
  db: Database,
  path: string,
  folderId: string | null,
  add: (path: string, folderId: string | null, stored: (id: string) => void) => Promise<T | null>,
  onStored: (id: string) => void,
): Promise<T | null> {
  let result: T | null = null;
  try {
    result = await add(path, folderId, onStored);
    return result;
  } finally {
    if (result === null) {
      await removeUnclaimed(db, path).catch((error: unknown) => {
        console.error("Could not remove the downloaded copy after adding failed.", error);
      });
    }
  }
}

async function removeUnclaimed(db: Database, path: string): Promise<void> {
  const claimed = db.get("SELECT 1 FROM documents WHERE path IN (?, ?)", [
    path,
    await realpath(path),
  ]);
  if (!claimed) await rm(path, { force: true });
}

import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { safeFileName, writeNewFile } from "../fileNames";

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

/** Removes a copy when adding failed before a Document took ownership of it. */
export async function addSourceFile<T>(
  path: string,
  folderId: string | null,
  add: (path: string, folderId: string | null, stored: (id: string) => void) => Promise<T | null>,
  onStored: (id: string) => void,
): Promise<T | null> {
  let stored = false;
  let result: T | null;
  try {
    result = await add(path, folderId, (id) => {
      stored = true;
      onStored(id);
    });
  } catch (error) {
    if (!stored) {
      await rm(path, { force: true }).catch((cleanup: unknown) => {
        console.error("Could not remove the downloaded copy after adding failed.", cleanup);
      });
    }
    throw error;
  }
  if (!stored && result === null) await rm(path, { force: true });
  return result;
}

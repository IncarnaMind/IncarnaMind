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
  add: (stored: () => void) => Promise<T | null>,
): Promise<T | null> {
  let stored = false;
  let result: T | null;
  try {
    result = await add(() => {
      stored = true;
    });
  } catch (error) {
    if (!stored) {
      await rm(path, { force: true }).catch((cleanup: unknown) => {
        console.error("Removing a downloaded copy after adding failed failed.", cleanup);
      });
    }
    throw error;
  }
  if (!stored && result === null) await rm(path, { force: true });
  return result;
}

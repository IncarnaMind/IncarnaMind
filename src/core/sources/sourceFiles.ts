import { mkdir } from "node:fs/promises";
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

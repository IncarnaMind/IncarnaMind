import { NotFoundError } from "../errors";
import { isOnlineOnly, type OnlineOnlyCheck, statFile } from "./files";
import { ExtractionError } from "./formats/errors";

/** Largest file a card preview may read (40 MB); opening by hand has no such cap. */
export const MAX_PREVIEW_FILE_BYTES = 40 * 1024 * 1024;

export interface PreviewCheckOptions extends OnlineOnlyCheck {
  statFile?: (
    path: string,
  ) => Promise<{ size: number | bigint; blocks: number | bigint; isFile?: () => boolean }>;
}

/**
 * Checks a file before opening it for a card preview: refuses cloud placeholders (without
 * hydrating them), missing or non-regular files, and files over 40 MB.
 */
export async function assertPreviewableFile(
  path: string,
  options: PreviewCheckOptions,
): Promise<void> {
  const info = await (options.statFile ? options.statFile(path) : statFile(path)).catch(() => null);
  if (!info || (info.isFile && !info.isFile())) {
    throw new NotFoundError({ key: "error.document.fileMissing" });
  }
  if (await isOnlineOnly(options, path, info)) {
    throw new NotFoundError({ key: "error.document.fileUnavailable" });
  }
  if (Number(info.size) > MAX_PREVIEW_FILE_BYTES) {
    throw new ExtractionError("too-large", "Document exceeds the card preview size limit.");
  }
}

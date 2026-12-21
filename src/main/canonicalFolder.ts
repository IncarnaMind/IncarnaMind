import { realpath } from "node:fs/promises";
import nodePath from "node:path";

/** Resolves a conversation folder through symlinks, made or not, so every program gets one real path (#4253). */
export async function canonicalFolder(folder: string): Promise<string> {
  if (folder === "") return folder;
  for (const [target, rest] of [
    [folder, ""],
    [nodePath.dirname(folder), nodePath.basename(folder)],
  ] as const) {
    try {
      const real = await realpath(target);
      return rest === "" ? real : nodePath.join(real, rest);
    } catch {
      // Fall through to parent when the leaf conversation folder has not been created yet.
    }
  }
  return folder;
}

import type { LinkedFolder, LinkedFolderNoAccess } from "../api";
import { isInside, relativePath } from "./files";

/** The codes the system answers with when it won't let IncarnaMind read a folder that is there. */
const NO_ACCESS: Readonly<Record<string, LinkedFolderNoAccess>> = {
  EPERM: "system",
  EACCES: "permissions",
};

/**
 * What the last look at each Linked folder found it isn't allowed to read: its root, and folders
 * inside it. Kept in memory: each look replaces what it covered.
 */
export function createFolderAccess() {
  const roots = new Map<string, LinkedFolderNoAccess>();
  const inside = new Map<string, Set<string>>();
  return {
    /** The root was looked at: refused with `code`, or null when it could be read or is gone. */
    root(folderId: string, code: string | null): void {
      const refused = code === null ? undefined : NO_ACCESS[code];
      if (refused) roots.set(folderId, refused);
      else roots.delete(folderId);
    },
    /** `part` was walked: of the folders in it, those in `unreadable` couldn't be listed. */
    walked(folderId: string, part: string, unreadable: readonly string[]): void {
      const dirs = inside.get(folderId) ?? new Set<string>();
      for (const dir of dirs) if (isInside(part, dir)) dirs.delete(dir);
      for (const dir of unreadable) dirs.add(dir);
      if (dirs.size > 0) inside.set(folderId, dirs);
      else inside.delete(folderId);
    },
    forget(folderId: string): void {
      roots.delete(folderId);
      inside.delete(folderId);
    },
    of(folderId: string, root: string): Pick<LinkedFolder, "noAccess" | "unreadableFolders"> {
      const noAccess = roots.get(folderId);
      const dirs = [...(inside.get(folderId) ?? [])]
        .map((dir) => relativePath(root, dir))
        .sort((a, b) => a.localeCompare(b));
      const [first] = dirs;
      return {
        ...(noAccess && { noAccess }),
        ...(first !== undefined && { unreadableFolders: { first, count: dirs.length } }),
      };
    },
  };
}

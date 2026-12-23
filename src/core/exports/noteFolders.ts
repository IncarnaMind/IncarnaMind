import { safeFileName } from "../fileNames";

interface FolderOf {
  id: string;
  name: string;
  parentId: string | null;
}

/** As macOS and Windows tell two names apart. */
const key = (name: string) => name.normalize("NFC").toLowerCase();

/**
 * The folders each Note's file goes in, below the export's own folder: its Folders by name, from
 * the top or from inside `within`. Two Folders that would share a name in the same place get one each.
 */
export function noteFolders(
  folders: readonly FolderOf[],
  within: string | null,
): (folderId: string | null) => string[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const names = new Map<string, string>();
  const taken = new Set<string>();
  for (const { id, name, parentId } of folders) {
    const safe = safeFileName(name, "Folder");
    let free = safe;
    for (let n = 2; taken.has(`${parentId}/${key(free)}`); n++) free = `${safe} ${n}`;
    taken.add(`${parentId}/${key(free)}`);
    names.set(id, free);
  }
  return (folderId) => {
    const path: string[] = [];
    const seen = new Set<string>();
    let at = folderId;
    while (at !== null && at !== within && !seen.has(at)) {
      seen.add(at);
      const folder = byId.get(at);
      if (!folder) break;
      path.unshift(names.get(at) ?? folder.name);
      at = folder.parentId;
    }
    return path;
  };
}

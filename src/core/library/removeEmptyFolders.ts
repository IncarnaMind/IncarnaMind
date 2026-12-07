/**
 * Removes empty unbound Folders bottom-up so a parent Folder that held only unbound child Folders
 * is removed once its empty children go.
 */
export function removeEmptyFolders(
  ids: readonly string[],
  isEmpty: (id: string) => boolean,
  remove: (id: string) => void,
): void {
  const remaining = new Set(ids);
  let removedAny = true;
  while (removedAny) {
    removedAny = false;
    for (const id of remaining) {
      if (!isEmpty(id)) continue;
      remove(id);
      remaining.delete(id);
      removedAny = true;
    }
  }
}

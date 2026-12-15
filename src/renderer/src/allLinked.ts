import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { LibraryGroup, LinkedFolder } from "../../core/api";
import { showAllOf } from "./allView";
import { exampleLinkedIds, unboundLinkedFolders } from "./boundFolders";
import { sidebarHandle } from "./commands/handles";
import { core } from "./core";
import { folderName } from "./linkedFolders";
import { useAppStore } from "./store";

/**
 * Reveals a folder just linked: opens the sidebar, filters All to its Folder (or to the Linked
 * folder itself when it is filed as none), and opens All (#763, #3613).
 */
export async function showJustLinked(linkedId: string): Promise<void> {
  const isIt = (each: LinkedFolder) => each.id === linkedId;
  // Asked as the link lands, before the store has heard of it.
  let linked = useAppStore.getState().linkedFolders.find(isIt);
  if (!linked) {
    const linkedFolders = await core.listLinkedFolders();
    linked = linkedFolders.find(isIt);
    if (linked) useAppStore.setState({ linkedFolders });
  }
  if (linked) {
    const isBound = (each: LibraryGroup) => each.boundFolderId === linked.folderId;
    // The core has its Folder before the store does.
    let bound = useAppStore.getState().library?.groups.find(isBound);
    if (!bound) {
      const library = await core.getLibrary();
      bound = library.groups.find(isBound);
      if (bound) useAppStore.setState({ library });
    }
    showAllOf(bound?.id ?? linked.id);
  }
  if (sidebarHandle.current) sidebarHandle.current.show();
  else void useAppStore.getState().setSidebar({ hidden: false });
  useAppStore.getState().openLibrary();
}

/** A Linked folder the User filed as no Folder, named as its folder on disk is. */
export interface UnboundLinked {
  linked: LinkedFolder;
  name: string;
}

/**
 * The User's Linked folders filed as no Folder (#3613): All's filter offers each beside the
 * Folders, so its Documents and its menu (Pause, Unlink…, File as a Folder) stay a press away.
 */
export function useUnboundLinked(): readonly UnboundLinked[] {
  const exampleIds = useAppStore(exampleLinkedIds);
  const linked = useAppStore(
    useShallow((state) => unboundLinkedFolders(state, new Set(exampleIds.split(" ")))),
  );
  const folders = useAppStore((state) => state.folders);
  return useMemo(
    () =>
      linked.map((each) => ({
        linked: each,
        name: folders.find((folder) => folder.id === each.folderId)?.name ?? folderName(each.path),
      })),
    [linked, folders],
  );
}

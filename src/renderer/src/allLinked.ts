import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { LinkedFolder } from "../../core/api";
import { exampleLinkedIds, unboundLinkedFolders } from "./boundFolders";
import { folderName } from "./linkedFolders";
import { useAppStore } from "./store";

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

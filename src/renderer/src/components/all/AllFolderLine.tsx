import { useEffect, useRef, useState } from "react";
import type { LibraryGroup } from "../../../../core/api";
import { useAllView } from "../../allView";
import { useT } from "../../i18n";
import { useRequests } from "../../requests";
import { useSidebarMove } from "../../sidebarMoves";
import { useAppStore } from "../../store";
import { useRename } from "../../useRename";
import { InlineName } from "../InlineName";
import { CloseLineIcon, FolderLineIcon } from "../icons";
import { ObjectMenu, useObjectMenu } from "../ObjectMenu";
import { FolderForm } from "./FolderForm";

/**
 * Shown while All is filtered to one Folder: its name, a Linked folder's marked, and its ⋯ with
 * everything a Folder's row had (rename, move, ask about it, Unlink…), and × to show every Folder.
 * A Folder just made opens here with its name to type; Edit Description… opens its form below.
 */
export function AllFolderLine({ folder }: { folder: LibraryGroup }) {
  const t = useT();
  const line = useRef<HTMLDivElement>(null);
  const object = { kind: "folder", id: folder.id } as const;
  const objectMenu = useObjectMenu(object);
  const rename = useRename<HTMLSpanElement>(`all-folder:${folder.id}`);
  const name = folder.boundFolderId ? t("all.linked", { folder: folder.name }) : folder.name;
  const [first, setFirst] = useState(false);
  const toName = useRequests((state) => state.nameFolder === folder.id);
  const toEdit = useRequests((state) => state.editFolder === folder.id);
  const [editing, setEditing] = useState(false);
  const { start } = rename;
  useEffect(() => {
    if (!toName) return;
    useRequests.getState().clear("nameFolder");
    setFirst(true);
    start();
  }, [toName, start]);
  useEffect(() => {
    if (!toEdit) return;
    useRequests.getState().clear("editFolder");
    setEditing(true);
  }, [toEdit]);
  const commit = (next: string) => {
    const { nameNewFolder, renameFolder } = useAppStore.getState();
    setFirst(false);
    return first ? nameNewFolder(folder.id, next) : renameFolder(folder.id, next);
  };
  return (
    <>
      <div
        ref={line}
        data-testid="all-folder-line"
        data-folder-id={folder.id}
        {...objectMenu.rowProps}
        className="mb-3 flex h-8 items-center gap-2 text-ui text-ink"
      >
        <FolderLineIcon aria-hidden="true" className="shrink-0 text-ink-meta" />
        {rename.renaming ? (
          <InlineName
            value={folder.name}
            label={t("folder.renameLabel", { name: folder.name })}
            {...rename.field(commit)}
          />
        ) : (
          <span ref={rename.nameProps.ref} className="min-w-0 truncate">
            {name}
          </span>
        )}
        <ObjectMenu
          target={object}
          label={t("folder.more", { name: folder.name })}
          here={{
            "folder.rename": rename.start,
            "folder.moveTo": () =>
              useSidebarMove
                .getState()
                .show(
                  line.current?.querySelector<HTMLElement>("[data-object-menu]") ?? null,
                  object,
                ),
          }}
        />
        <button
          type="button"
          data-testid="all-folder-clear"
          aria-label={t("all.filterSort.clear")}
          title={t("all.filterSort.clear")}
          onClick={() => useAllView.getState().clearFilters()}
          className="flex size-6 items-center justify-center rounded-sm text-ink-meta hover:bg-hover hover:text-ink"
        >
          <CloseLineIcon />
        </button>
      </div>
      {editing && <FolderForm group={folder} close={() => setEditing(false)} className="mb-4" />}
    </>
  );
}

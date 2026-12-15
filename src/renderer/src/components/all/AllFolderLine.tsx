import { useEffect, useRef, useState } from "react";
import type { LibraryGroup } from "../../../../core/api";
import { useAllView } from "../../allView";
import { useDropTarget } from "../../dragDrop";
import { folderTarget } from "../../folderDrag";
import { useT } from "../../i18n";
import { useRequests } from "../../requests";
import { useSidebarMove } from "../../sidebarMoves";
import { useAppStore } from "../../store";
import { isMoveToKey } from "../../treeKeys";
import { typesText } from "../../undo";
import { useRename } from "../../useRename";
import { InlineName } from "../InlineName";
import { CloseLineIcon, FolderLineIcon, LockLineIcon } from "../icons";
import { ObjectMenu, useObjectMenu } from "../ObjectMenu";
import { dropIntoClass } from "../sidebarRows";
import { FolderForm } from "./FolderForm";
import { AllFolderNewNote, LinkedFolderState } from "./LinkedFolderState";

/**
 * Shown while All is filtered to one Folder: its name, a Linked folder's marked with its state, and its ⋯ with
 * everything a Folder's row had (rename, move, ask about it, Unlink…), its wall's lock when it
 * keeps its work inside, and × to show every Folder. A link or an item dropped on it goes in.
 * A Folder just made opens here with its name to type; Edit Description… opens its form below.
 */
export function AllFolderLine({ folder }: { folder: LibraryGroup }) {
  const t = useT();
  const line = useRef<HTMLDivElement>(null);
  const object = { kind: "folder", id: folder.id } as const;
  const objectMenu = useObjectMenu(object);
  const rename = useRename<HTMLButtonElement>(`all-folder:${folder.id}`);
  const drop = useDropTarget(`all-folder:${folder.id}`, folderTarget(folder.id));
  const name = folder.boundFolderId ? t("all.linked", { folder: folder.name }) : folder.name;
  const [first, setFirst] = useState(false);
  const linked = useAppStore((state) =>
    folder.boundFolderId
      ? state.linkedFolders.find((each) => each.folderId === folder.boundFolderId)
      : undefined,
  );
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
  const openMoveTo = () =>
    useSidebarMove
      .getState()
      .show(line.current?.querySelector<HTMLElement>("[data-object-menu]") ?? null, object);
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: ⇧⌘M moves this Folder from its line. */}
      <div
        ref={line}
        data-testid="all-folder-line"
        data-folder-id={folder.id}
        data-status={linked?.status}
        data-drop-target={drop.over ? "true" : undefined}
        {...objectMenu.rowProps}
        {...drop.props}
        onKeyDown={(event) => {
          objectMenu.rowProps.onKeyDown(event);
          if (event.defaultPrevented || typesText(event.target) || !isMoveToKey(event)) return;
          event.preventDefault();
          openMoveTo();
        }}
        className={`mb-3 flex h-8 items-center gap-2 rounded-sm text-ui text-ink ${drop.over ? dropIntoClass : ""}`}
      >
        <FolderLineIcon aria-hidden="true" className="shrink-0 text-ink-meta" />
        {rename.renaming ? (
          <InlineName
            value={folder.name}
            label={t("folder.renameLabel", { name: folder.name })}
            testId="folder-rename-field"
            {...rename.field(commit)}
          />
        ) : (
          <button
            type="button"
            {...rename.nameProps}
            data-row-main
            data-testid="all-folder-name"
            className="min-w-0 truncate rounded-sm text-left"
          >
            {name}
          </button>
        )}
        {linked && <LinkedFolderState linked={linked} />}
        {folder.keepInside === true && (
          <span
            data-testid="folder-wall"
            role="img"
            aria-label={t("folder.wall.title")}
            title={t("folder.wall.title")}
            className="flex shrink-0"
          >
            <LockLineIcon className="text-ink-meta" />
          </span>
        )}
        <AllFolderNewNote scopeFolderId={folder.id} />
        <ObjectMenu
          target={object}
          label={t("folder.more", { name: folder.name })}
          here={{
            "folder.rename": rename.start,
            "folder.moveTo": openMoveTo,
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

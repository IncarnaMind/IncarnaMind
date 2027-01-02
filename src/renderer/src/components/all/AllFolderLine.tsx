import { useEffect, useRef, useState } from "react";
import type { LibraryGroup } from "../../../../core/api";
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
import { LockLineIcon } from "../icons";
import { ObjectMenu, useObjectMenu } from "../ObjectMenu";
import { dropIntoClass } from "../sidebarRows";
import { AllCrumb } from "./AllCrumb";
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
        className={`mb-2.5 flex min-h-[30px] items-center gap-2 rounded-sm text-ui text-ink ${drop.over ? dropIntoClass : ""}`}
      >
        <AllCrumb />
        {rename.renaming ? (
          <InlineName
            value={folder.name}
            label={t("folder.renameLabel", { name: folder.name })}
            testId="folder-rename-field"
            className="min-w-0 flex-1 rounded-sm border border-accent bg-sheet px-1 font-sans text-heading font-semibold text-ink outline-none"
            {...rename.field(commit)}
          />
        ) : (
          <h1 className="flex min-w-0 items-center">
            <button
              type="button"
              {...rename.nameProps}
              data-row-main
              data-testid="all-folder-name"
              className="min-w-0 truncate rounded-sm text-left font-sans text-heading font-semibold"
            >
              {name}
            </button>
          </h1>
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
        <ObjectMenu
          target={object}
          label={t("folder.more", { name: folder.name })}
          here={{
            "folder.rename": rename.start,
            "folder.moveTo": openMoveTo,
          }}
        />
        <span className="ml-auto flex shrink-0">
          <AllFolderNewNote scopeFolderId={folder.id} />
        </span>
      </div>
      {editing && <FolderForm group={folder} close={() => setEditing(false)} className="mb-4" />}
    </>
  );
}

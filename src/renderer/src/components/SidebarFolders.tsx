import { useMemo, useRef } from "react";
import type { LibraryGroup } from "../../../core/api";
import { useUnboundLinked } from "../allLinked";
import { onlyFolderOf, showAllOf, useAllView } from "../allView";
import { useCanvases } from "../canvases";
import { useDropTarget } from "../dragDrop";
import { folderTarget } from "../folderDrag";
import { useT } from "../i18n";
import { currentTabOf } from "../layoutSlice";
import { useOpened } from "../openedItems";
import { type SidebarFolder, type Sources, sidebarFolders } from "../sidebarFolders";
import { useAppStore } from "../store";
import { TREE_ROW } from "../treeKeys";
import { useRename } from "../useRename";
import { BoundMark } from "./BoundMark";
import { InlineName } from "./InlineName";
import { FolderLineIcon, FolderPlusLineIcon } from "./icons";
import { ObjectMenu, useObjectMenu } from "./ObjectMenu";
import {
  clearsActions,
  dropIntoClass,
  rowActionsClass,
  rowButtonClass,
  rowClass,
  rowIconClass,
} from "./sidebarRows";
import { useScrollFade } from "./useScrollFade";

const FOLDER_MENU = [
  "folder.rename",
  "linkedFolder.reveal",
  "folder.delete",
  "linkedFolder.unlink",
] as const;
const LINKED_MENU = ["linkedFolder.reveal", "linkedFolder.unlink"] as const;
/** The way back for a Linked folder that moved. */
const LOCATE = "linkedFolder.locate";

const NO_GROUPS: readonly LibraryGroup[] = [];
const NO_ASSIGNMENTS: Sources["assignments"] = [];

export function useSidebarFolders(): SidebarFolder[] {
  const groups = useAppStore((state) => state.library?.groups) ?? NO_GROUPS;
  const assignments = useAppStore((state) => state.library?.assignments) ?? NO_ASSIGNMENTS;
  const minds = useAppStore((state) => state.minds);
  const canvases = useCanvases((state) => state.canvases);
  const documents = useAppStore((state) => state.documents);
  const linkedFolders = useAppStore((state) => state.linkedFolders);
  const opened = useOpened((state) => state.opened);
  const unbound = useUnboundLinked();
  return useMemo(
    () =>
      sidebarFolders({
        groups,
        unbound,
        linkedFolders,
        minds,
        canvases,
        documents,
        assignments,
        opened,
      }),
    [groups, unbound, linkedFolders, minds, canvases, documents, assignments, opened],
  );
}

/** The Folder All shows now, when All is in front filtered to exactly one. */
export function useFolderShown(): string | null {
  const inFront = useAppStore((state) => currentTabOf(state.layout)?.item.kind === "library");
  const only = useAllView(onlyFolderOf);
  return inFront ? only : null;
}

function FolderRow({ folder, shown }: { folder: SidebarFolder; shown: boolean }) {
  const t = useT();
  const object = { kind: folder.kind, id: folder.id } as const;
  const objectMenu = useObjectMenu(object);
  const rename = useRename<HTMLButtonElement>(`sidebar-folder:${folder.id}`);
  const drop = useDropTarget(
    `sidebar-folder:${folder.id}`,
    folderTarget(folder.kind === "folder" ? folder.id : null),
  );
  const droppable = folder.kind === "folder";
  const lost = useAppStore((state) =>
    state.linkedFolders.some(
      (each) => each.path === folder.path && each.status === "unavailable" && !each.noAccess,
    ),
  );
  const menu = folder.kind === "folder" ? FOLDER_MENU : LINKED_MENU;
  return (
    <div
      data-testid="sidebar-folder"
      data-folder-id={folder.id}
      data-drop-target={drop.over ? "true" : undefined}
      {...(rename.renaming ? {} : objectMenu.rowProps)}
      {...(droppable ? drop.props : {})}
      className={`${rowClass(shown)} ${drop.over ? dropIntoClass : ""}`}
    >
      {rename.renaming ? (
        <div className="flex h-full w-full min-w-0 items-center gap-2 pl-2">
          <FolderLineIcon className={rowIconClass} />
          <InlineName
            value={folder.name}
            label={t("folder.renameLabel", { name: folder.name })}
            {...rename.field((next) => useAppStore.getState().renameFolder(folder.id, next))}
          />
        </div>
      ) : (
        <button
          type="button"
          {...TREE_ROW}
          ref={rename.nameProps.ref}
          data-testid="sidebar-folder-open"
          aria-current={shown ? "page" : undefined}
          title={folder.path ?? folder.name}
          onClick={(event) => {
            showAllOf(folder.id);
            useAppStore.getState().openLibrary(undefined, { side: event.metaKey || event.ctrlKey });
          }}
          onKeyDown={folder.kind === "folder" ? rename.nameProps.onKeyDown : undefined}
          className={`${rowButtonClass} ${clearsActions.menu}`}
        >
          <FolderLineIcon className={rowIconClass} />
          <span className="min-w-0 truncate">{folder.name}</span>
          {folder.path !== null && <BoundMark path={folder.path} />}
        </button>
      )}
      {!rename.renaming && (
        <div className={rowActionsClass}>
          <ObjectMenu
            target={object}
            label={
              folder.kind === "folder"
                ? t("folder.more", { name: folder.name })
                : t("linkedFolders.more", { name: folder.name })
            }
            tabIndex={-1}
            only={lost ? [...menu, LOCATE] : menu}
            here={{ "folder.rename": rename.start }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Folders (#4169): one flat level, the User's own Folders and their Linked folders, the one used
 * last first. Pressing one shows All filtered to it; a Linked folder's subfolders aren't listed,
 * All shows them as each item's place. New Folder is the last row.
 */
export function SidebarFolders() {
  const t = useT();
  const folders = useSidebarFolders();
  const shown = useFolderShown();
  const list = useRef<HTMLDivElement>(null);
  useScrollFade(list);
  return (
    <section
      data-testid="sidebar-folders"
      aria-label={t("sidebar.folders")}
      className="flex max-h-[40%] min-h-0 shrink-0 flex-col"
    >
      <h2 className="mt-3.5 mb-1 px-2 text-small text-ink-meta">{t("sidebar.folders")}</h2>
      <div
        ref={list}
        className="scroll-fade thin-scrollbar flex min-h-0 flex-col overflow-y-auto [--fade-over:var(--color-frame)]"
      >
        {folders.map((folder) => (
          <FolderRow key={folder.id} folder={folder} shown={shown === folder.id} />
        ))}
        <div className={rowClass(false)}>
          <button
            type="button"
            {...TREE_ROW}
            data-testid="sidebar-folder-new"
            onClick={() => {
              const { createFolder, reportError } = useAppStore.getState();
              createFolder().catch(reportError);
            }}
            className={rowButtonClass}
          >
            <FolderPlusLineIcon className={rowIconClass} />
            <span className="min-w-0 flex-1 truncate">{t("menu.newFolder")}</span>
          </button>
        </div>
      </div>
    </section>
  );
}

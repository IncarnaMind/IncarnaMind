import { useRef } from "react";
import type { LibraryGroup } from "../../../../core/api";
import { useAllView } from "../../allView";
import { useT } from "../../i18n";
import { useSidebarMove } from "../../sidebarMoves";
import { useAppStore } from "../../store";
import { useRename } from "../../useRename";
import { InlineName } from "../InlineName";
import { CloseLineIcon, FolderLineIcon } from "../icons";
import { ObjectMenu, useObjectMenu } from "../ObjectMenu";

/**
 * Shown while All is filtered to one Folder: its name, a Linked folder's marked, and its ⋯ with
 * everything a Folder's row had (rename, move, ask about it, Unlink…), and × to show every Folder.
 */
export function AllFolderLine({
  folder,
}: {
  folder: Pick<LibraryGroup, "id" | "name" | "boundFolderId">;
}) {
  const t = useT();
  const line = useRef<HTMLDivElement>(null);
  const object = { kind: "folder", id: folder.id } as const;
  const objectMenu = useObjectMenu(object);
  const rename = useRename<HTMLSpanElement>(`all-folder:${folder.id}`);
  const name = folder.boundFolderId ? t("all.linked", { folder: folder.name }) : folder.name;
  return (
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
          {...rename.field((next) => useAppStore.getState().renameFolder(folder.id, next))}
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
              .show(line.current?.querySelector<HTMLElement>("[data-object-menu]") ?? null, object),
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
  );
}

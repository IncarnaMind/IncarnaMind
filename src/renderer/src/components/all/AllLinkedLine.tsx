import type { UnboundLinked } from "../../allLinked";
import { useAllView } from "../../allView";
import { useT } from "../../i18n";
import { CloseLineIcon, LinkLineIcon } from "../icons";
import { ObjectMenu, useObjectMenu } from "../ObjectMenu";
import { AllFolderNewNote, LinkedFolderState } from "./LinkedFolderState";

/**
 * Shown while All is filtered to a Linked folder filed as no Folder (#3613): its name, its state
 * while it is read or paused, its ⋯ (Pause, File as a Folder, Show in Finder, Unlink…) and × to show
 * every Folder.
 */
export function AllLinkedLine({ linked: { linked, name } }: { linked: UnboundLinked }) {
  const t = useT();
  const object = { kind: "linkedFolder", id: linked.id } as const;
  const objectMenu = useObjectMenu(object);
  return (
    <div
      data-testid="all-linked-line"
      data-linked-folder-id={linked.id}
      data-status={linked.status}
      {...objectMenu.rowProps}
      className="mb-3 flex h-8 items-center gap-2 rounded-sm text-ui text-ink"
    >
      <LinkLineIcon aria-hidden="true" className="shrink-0 text-ink-meta" />
      <span data-testid="all-folder-name" title={linked.path} className="min-w-0 truncate">
        {t("all.linked", { folder: name })}
      </span>
      <LinkedFolderState linked={linked} />
      <AllFolderNewNote scopeFolderId={linked.folderId} />
      <ObjectMenu target={object} label={t("linkedFolders.more", { name })} />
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

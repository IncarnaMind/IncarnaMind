import type { ReactNode } from "react";
import { ALL_SORTS, type AllKind, type AllSort, NO_FOLDER_FILTER } from "../../allItems";
import type { FilterFolder } from "../../allPlaces";
import { useAllView } from "../../allView";
import { LIBRARY_DELETED } from "../../deletedItems";
import { useLanguage, useT } from "../../i18n";
import { formatCount } from "../../linkedFolders";
import { useDeleted } from "../../recentlyDeleted";
import { useAppStore } from "../../store";
import { CheckLineIcon, FilterLineIcon } from "../icons";
import { iconButtonClass, menuClass, menuItemClass, menuRuleClass, menuTitleClass } from "../ui";
import { usePopoverMenu } from "../usePopoverMenu";
import { kindWords } from "./itemWords";

const SORT_KEYS = {
  opened: "all.sort.opened",
  changed: "all.sort.changed",
  added: "all.sort.added",
  name: "all.sort.name",
} as const satisfies Record<AllSort, string>;

function Choice({
  checked,
  role,
  testId,
  value,
  depth = 0,
  onChoose,
  children,
}: {
  checked: boolean;
  role: "menuitemcheckbox" | "menuitemradio";
  testId: string;
  value: string;
  /** A Linked folder's subfolder, one step in for each level below it. */
  depth?: number;
  onChoose(): void;
  children: ReactNode;
}) {
  const shared = {
    type: "button",
    "data-testid": testId,
    "data-value": value,
    onClick: onChoose,
    style: { paddingLeft: 8 + depth * 16 },
    className: menuItemClass,
  } as const;
  const inside = (
    <>
      <CheckLineIcon className={`shrink-0 ${checked ? "text-ink" : "invisible"}`} />
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </>
  );
  return role === "menuitemradio" ? (
    <button role="menuitemradio" aria-checked={checked} {...shared}>
      {inside}
    </button>
  ) : (
    <button role="menuitemcheckbox" aria-checked={checked} {...shared}>
      {inside}
    </button>
  );
}

/**
 * Filter and sort: which Folders (the User's own and Linked folders, a Linked folder marked) and
 * which formats to show, and the order, by when each was last opened (the default), changed or
 * added, or by name; and the way to Recently deleted, far below a long list. It stays open as choices are made.
 */
export function AllFilterMenu({
  folders,
  hasUnfiled,
  kinds,
  folderTitle = false,
}: {
  folders: readonly FilterFolder[];
  hasUnfiled: boolean;
  kinds: readonly AllKind[];
  /** True when the page's title already names the single active Folder or Linked folder. */
  folderTitle?: boolean;
}) {
  const t = useT();
  const view = useAllView();
  const language = useLanguage();
  const deleted = useDeleted((state) => state.items?.length ?? 0);
  const menu = usePopoverMenu({ focus: "first", align: "end" });
  const active = (folderTitle ? 0 : view.folderIds.size) + view.kinds.size;
  const anyFilter = view.folderIds.size + view.kinds.size > 0;
  const label = active > 0 ? `${t("all.filterSort")} (${active})` : t("all.filterSort");
  return (
    <>
      <button
        {...menu.buttonProps}
        type="button"
        data-testid="all-filter-button"
        aria-label={label}
        title={t("all.filterSort")}
        className={`${iconButtonClass} relative text-ink-secondary`}
      >
        <FilterLineIcon />
        {active > 0 && (
          <span
            data-testid="all-filter-dot"
            aria-hidden="true"
            className="absolute top-1 right-1 size-1.5 rounded-full bg-accent"
          />
        )}
      </button>
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={t("all.filterSort")}
        data-testid="all-filter-menu"
        className={`${menuClass} w-64`}
      >
        {menu.open && (
          <>
            <p className={menuTitleClass}>{t("all.filterSort.sort")}</p>
            {ALL_SORTS.map((sort) => (
              <Choice
                key={sort}
                role="menuitemradio"
                testId="all-sort"
                value={sort}
                checked={view.sort === sort}
                onChoose={() => view.setSort(sort)}
              >
                {t(SORT_KEYS[sort])}
              </Choice>
            ))}
            {(folders.length > 0 || hasUnfiled || view.folderIds.has(NO_FOLDER_FILTER)) && (
              <>
                <div className={menuRuleClass} />
                <p className={menuTitleClass}>{t("all.filterSort.folder")}</p>
                <div
                  data-testid="all-filter-folders"
                  className="thin-scrollbar max-h-[min(200px,28vh)] overflow-y-auto"
                >
                  {folders.map((folder) => (
                    <Choice
                      key={folder.id}
                      role="menuitemcheckbox"
                      testId="all-filter-folder"
                      value={folder.id}
                      depth={folder.depth}
                      checked={view.folderIds.has(folder.id)}
                      onChoose={() => view.toggleFolder(folder.id)}
                    >
                      {folder.boundFolderId
                        ? t("all.linked", { folder: folder.name })
                        : folder.name}
                    </Choice>
                  ))}
                  {(hasUnfiled || view.folderIds.has(NO_FOLDER_FILTER)) && (
                    <Choice
                      role="menuitemcheckbox"
                      testId="all-filter-folder"
                      value={NO_FOLDER_FILTER}
                      checked={view.folderIds.has(NO_FOLDER_FILTER)}
                      onChoose={() => view.toggleFolder(NO_FOLDER_FILTER)}
                    >
                      {t("library.unsorted")}
                    </Choice>
                  )}
                </div>
              </>
            )}
            {kinds.length > 1 && (
              <>
                <div className={menuRuleClass} />
                <p className={menuTitleClass}>{t("all.filterSort.format")}</p>
                <div
                  data-testid="all-filter-kinds"
                  className="thin-scrollbar max-h-[min(180px,24vh)] overflow-y-auto"
                >
                  {kinds.map((kind) => (
                    <Choice
                      key={kind}
                      role="menuitemcheckbox"
                      testId="all-filter-kind"
                      value={kind}
                      checked={view.kinds.has(kind)}
                      onChoose={() => view.toggleKind(kind)}
                    >
                      {kindWords(kind, false, t)}
                    </Choice>
                  ))}
                </div>
              </>
            )}
            {deleted > 0 && (
              <>
                <div className={menuRuleClass} />
                <button
                  type="button"
                  role="menuitem"
                  data-testid="all-filter-deleted"
                  onClick={() => {
                    menu.close();
                    useAppStore.getState().openLibrary(LIBRARY_DELETED);
                  }}
                  className={`${menuItemClass} pl-2`}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {t("all.deleted", { count: formatCount(deleted, language) })}
                  </span>
                </button>
              </>
            )}
            {anyFilter && (
              <>
                <div className={menuRuleClass} />
                <button
                  type="button"
                  role="menuitem"
                  data-testid="all-filter-clear"
                  onClick={() => view.clearFilters()}
                  className={`${menuItemClass} pl-2 text-ink-secondary`}
                >
                  <span className="min-w-0 flex-1 truncate">{t("all.filterSort.clear")}</span>
                </button>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}

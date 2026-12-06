import { useT } from "../i18n";
import { currentTabOf } from "../layoutSlice";
import { useAppStore } from "../store";
import { TREE_ROW } from "../treeKeys";
import { GridLineIcon } from "./icons";
import { useFolderShown, useSidebarFolders } from "./SidebarFolders";
import { rowButtonClass, rowClass, rowIconClass } from "./sidebarRows";

/** All (#4169): every Document, Note, meeting and page, in one list. ⌘-click opens it to the side. */
export function SidebarAll() {
  const t = useT();
  const inFront = useAppStore((state) => currentTabOf(state.layout)?.item.kind === "library");
  const folder = useFolderShown();
  const folderRow = useSidebarFolders().some((each) => each.id === folder);
  // Filtered to a Folder of the sidebar's, that Folder's row is the one shown.
  const shown = inFront && !folderRow;
  return (
    <div className={rowClass(shown)}>
      <button
        type="button"
        {...TREE_ROW}
        data-testid="sidebar-all"
        aria-current={shown ? "page" : undefined}
        onClick={(event) =>
          useAppStore.getState().openLibrary(undefined, { side: event.metaKey || event.ctrlKey })
        }
        className={rowButtonClass}
      >
        <GridLineIcon className={rowIconClass} />
        <span className="min-w-0 flex-1 truncate">{t("sidebar.all")}</span>
      </button>
    </div>
  );
}

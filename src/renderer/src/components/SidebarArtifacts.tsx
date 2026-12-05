// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import { useT } from "../i18n";
import { currentTabOf } from "../layoutSlice";
import { useAppStore } from "../store";
import { TREE_ROW } from "../treeKeys";
import { ArtifactsLineIcon } from "./icons";
import { rowButtonClass, rowClass, rowIconClass } from "./sidebarRows";

export function SidebarArtifacts() {
  const t = useT();
  const shown = useAppStore((state) => currentTabOf(state.layout)?.item.kind === "artifacts");
  return (
    <div className={rowClass(shown)}>
      <button
        type="button"
        {...TREE_ROW}
        data-testid="sidebar-artifacts"
        aria-current={shown ? "page" : undefined}
        onClick={(event) =>
          useAppStore.getState().openArtifacts({ side: event.metaKey || event.ctrlKey })
        }
        className={rowButtonClass}
      >
        <ArtifactsLineIcon className={rowIconClass} />
        <span className="min-w-0 flex-1 truncate">{t("artifacts.title")}</span>
      </button>
    </div>
  );
}

import { keysHere } from "../commands/keymap";
import { commands } from "../commands/registry";
import { SearchLineIcon } from "../components/icons";
import { MenuItemParts } from "../components/MenuItemParts";
import { menuItemClass } from "../components/ui";
import { withKeys } from "../editor/withShortcut";
import { useT } from "../i18n";

/** ⌘F as this system writes it; none where the app's commands aren't loaded, as in a unit test. */
const findKeys = () => {
  const keys = commands.get("viewer.find")?.shortcut?.keys;
  return keys ? keysHere(keys) : null;
};

/** Find in Document in a viewer's toolbar (#1464); `ViewerFindMenuItem` stands for it when it folds. */
export function ViewerFindButton({ open, onToggle }: { open: boolean; onToggle(): void }) {
  const t = useT();
  return (
    <button
      type="button"
      data-testid="viewer-find"
      aria-label={t("viewer.find.label")}
      aria-pressed={open}
      title={withKeys(t, t("viewer.find.label"), findKeys())}
      onClick={onToggle}
      className="viewer-icon-button viewer-secondary-tool"
    >
      <SearchLineIcon />
    </button>
  );
}

/** Find in Document in the `⋯` menu, while the toolbar is too narrow for its button. */
export function ViewerFindMenuItem({ onFind, close }: { onFind(): void; close(): void }) {
  const t = useT();
  return (
    <button
      type="button"
      role="menuitem"
      data-testid="viewer-menu-find"
      onClick={() => {
        close();
        onFind();
      }}
      className={`${menuItemClass} pl-2`}
    >
      <MenuItemParts icon={SearchLineIcon} label={t("viewer.find.label")} />
    </button>
  );
}

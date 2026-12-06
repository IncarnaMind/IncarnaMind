import { MAX_TAB_GROUPS } from "../../../core/api";
import { shortcutLabel } from "../commands/keymap";
import { ConversationLineIcon, SplitLineIcon } from "../components/icons";
import { MenuItemParts } from "../components/MenuItemParts";
import { splitToTheRight } from "../components/tabs/tabActions";
import { menuItemClass } from "../components/ui";
import { VersionsMenuItem } from "../components/versions/VersionChip";
import { useT } from "../i18n";
import { focusNoteAsk, setColumnOpen, useColumnOpen, useNoteAskShown } from "../ownAiInNote";
import { useAppStore } from "../store";
import { useGroupsMerged } from "../useWindowWidth";

/**
 * Split view and conversation toggle rows inside the Note's ⋯ menu (#4189):
 * moved off the tab strip so the strip's right end holds Check, Version, Export, and ⋯.
 */
export function PageStripMenuItems({
  mindId,
  tabId,
  readOnly,
  close,
}: {
  mindId: string;
  tabId: string | undefined;
  readOnly: boolean;
  close(): void;
}) {
  const t = useT();
  const layout = useAppStore((state) => state.layout);
  const merged = useGroupsMerged();
  const noteAskShown = useNoteAskShown(mindId);
  const columnOpen = useColumnOpen();
  const splitDisabled = merged || (layout?.groups.length ?? 0) >= MAX_TAB_GROUPS;

  return (
    <>
      <VersionsMenuItem tabId={tabId} testId="page-versions" close={close} />
      {!readOnly && noteAskShown && (
        <button
          type="button"
          role="menuitem"
          data-testid="page-conversation"
          data-conversation-toggle=""
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const next = !columnOpen;
            close();
            setColumnOpen(next);
            if (next) requestAnimationFrame(() => focusNoteAsk(mindId));
          }}
          className={`${menuItemClass} pl-2`}
        >
          <MenuItemParts
            icon={ConversationLineIcon}
            label={t(columnOpen ? "noteAsk.hideConversation" : "noteAsk.showConversation")}
          />
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        data-testid="page-split"
        disabled={splitDisabled}
        onClick={() => {
          close();
          void splitToTheRight(tabId);
        }}
        className={`${menuItemClass} pl-2`}
      >
        <MenuItemParts
          icon={SplitLineIcon}
          label={t("tabs.menu.splitView")}
          keys={shortcutLabel("tab.split")}
        />
      </button>
    </>
  );
}

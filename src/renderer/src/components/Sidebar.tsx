import { type ChangeEvent, type ClipboardEvent, useRef } from "react";
import { ADDABLE_FILES_ACCEPT } from "../../../shared/addFilesAction";
import { useFirstOpen } from "../firstOpen";
import { useT } from "../i18n";
import { usePruneSelection } from "../selection";
import { useAppStore } from "../store";
import { moveThroughRows } from "../treeKeys";
import { linksIn, useWebPages } from "../webPages";
import { ActionProblemLine } from "./ActionProblemLine";
import { CopiedLine } from "./CopiedLine";
import { SettingsLineIcon } from "./icons";
import { NewMenu } from "./NewMenu";
import { NudgeSlot } from "./NudgeSlot";
import { SidebarAll } from "./SidebarAll";
import { type ConversationsNav, SidebarConversations } from "./SidebarConversations";
import { SidebarFolders } from "./SidebarFolders";
import { SidebarHeader } from "./SidebarHeader";
import { SidebarHome } from "./SidebarHome";
import { SidebarMoveTo } from "./SidebarMoveTo";
import { SidebarSearch } from "./SidebarSearch";
import { SidebarStatus } from "./SidebarStatus";
import { SidebarToggle } from "./SidebarToggle";
import { rowButtonClass, rowClass, rowIconClass } from "./sidebarRows";
import { UndoLine } from "./UndoLine";
import { sidebarFrameClass } from "./ui";

/**
 * The sidebar, on the frame: a 44px header like every pane's (the window's
 * title bar starts there, with the app's mark or macOS's traffic lights) with
 * the one "+" menu, then three 28px rows, Home, Search and All (#4169), then the
 * Folders and the Conversations, each scrolling on its own, and a footer with the processing status above
 * Settings. Every row puts its icon at x 16 and its text at x 40. The undo line,
 * "Moved … · Undo", sits above the footer (see `UndoLine`).
 */
export function Sidebar({ width, onOpenSettings }: { width: number; onOpenSettings(): void }) {
  const t = useT();
  usePruneSelection();
  const firstOpen = useFirstOpen();
  const conversationsNav = useRef<ConversationsNav | null>(null);

  return (
    <aside
      aria-label={t("sidebar.label")}
      id="sidebar"
      data-surface="sidebar"
      data-testid="sidebar"
      className={sidebarFrameClass}
      style={{ flexBasis: width }}
      onPaste={pasteLinks}
    >
      <SidebarHeader toggle={<SidebarToggle place="header" />}>
        <NewMenu />
      </SidebarHeader>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: ↑ and ↓ move between its rows. */}
      <div
        data-testid="sidebar-rows"
        onKeyDown={(event) => {
          if (event.defaultPrevented) return;
          if (conversationsNav.current?.handleKey(event, event.currentTarget)) return;
          moveThroughRows(event);
        }}
        className="thin-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pt-2"
      >
        <SidebarHome />
        <SidebarSearch />
        <SidebarAll />
        <SidebarFolders />
        <SidebarConversations navRef={conversationsNav} />
      </div>
      <AddFilesInput />
      <SidebarMoveTo />

      <NudgeSlot />
      <ActionProblemLine place="sidebar" className="mx-2 px-2 pb-1.5 text-small leading-4" />
      <UndoLine />
      <CopiedLine />
      <div className="shrink-0 px-2">
        <SidebarStatus problemsOnly={firstOpen} />
      </div>
      <footer
        data-testid="sidebar-footer"
        // Its rule is inset 8px each side, like the header's, and sits under the status strip.
        className="relative flex shrink-0 flex-col p-2 before:absolute before:inset-x-2 before:top-0 before:h-px before:bg-rule before:content-['']"
      >
        <div className={rowClass(false)}>
          <button type="button" onClick={onOpenSettings} className={rowButtonClass}>
            <SettingsLineIcon className={rowIconClass} />
            <span className="truncate">{t("sidebar.settings")}</span>
          </button>
        </div>
      </footer>
    </aside>
  );
}

/** Files given straight to the page arrive here, as from the dialog: the smoke tests add them so. */
function AddFilesInput() {
  const addPicked = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = ""; // so picking the same file again still counts as a change
    if (picked.length > 0) void useAppStore.getState().addDocuments(picked);
  };
  return (
    <input
      type="file"
      multiple
      accept={ADDABLE_FILES_ACCEPT}
      data-testid="add-documents-input"
      className="hidden"
      onChange={addPicked}
    />
  );
}

/**
 * Links pasted on the sidebar are saved as web pages, Not in a Folder.
 */
function pasteLinks(event: ClipboardEvent<HTMLElement>) {
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (target?.isContentEditable || target?.closest("input, textarea")) return;
  const addresses = linksIn(event.clipboardData);
  if (addresses.length === 0) return;
  event.preventDefault();
  void useWebPages.getState().add(addresses, null);
}

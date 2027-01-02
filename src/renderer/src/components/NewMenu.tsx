import type { ComponentType } from "react";
import type { CommandId } from "../../../shared/commands";
import type { MessageKey } from "../../../shared/i18n";
import { menuKeysLabel } from "../commands/keymap";
import { type CommandContext, commands, labelOf, offered } from "../commands/registry";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import {
  BookLineIcon,
  ChevronDownLineIcon,
  ChevronRightLineIcon,
  DocumentLineIcon,
  FindSourcesLineIcon,
  FolderLineIcon,
  MicLineIcon,
  MindLineIcon,
  MoreLineIcon,
  PlusLineIcon,
  RecordingLineIcon,
} from "./icons";
import { MenuItemParts } from "./MenuItemParts";
import { buttonClass, buttonStyle, iconButtonClass, menuClass, menuItemClass } from "./ui";
import { usePopoverMenu, useSubmenu } from "./usePopoverMenu";

interface NewItem {
  id: CommandId;
  testId: string;
  icon: ComponentType<{ className?: string }>;
  /** The menu's own words, where the command's ⌘K label says more than the menu needs. */
  label?: MessageKey;
}

const WordIcon = ({ className }: { className?: string }) => (
  <DocumentLineIcon kind="docx" className={className} />
);
const WebPageIcon = ({ className }: { className?: string }) => (
  <DocumentLineIcon kind="web" className={className} />
);

const ADD_DOCUMENTS: NewItem = {
  id: "documents.add",
  testId: "plus-add-documents",
  icon: PlusLineIcon,
};

const NEW_ITEMS: readonly NewItem[] = [
  { id: "mind.new", testId: "plus-new-mind", icon: MindLineIcon },
  ADD_DOCUMENTS,
  { id: "linkedFolder.add", testId: "plus-link-folder", icon: FolderLineIcon },
  { id: "folder.new", testId: "plus-new-folder", icon: FolderLineIcon },
  { id: "meeting.record", testId: "plus-record-meeting", icon: RecordingLineIcon },
  { id: "memo.record", testId: "plus-record-memo", icon: MicLineIcon, label: "memos.record.menu" },
];

/** All's +: what puts something new in it (#4169). */
const ALL_ITEMS: readonly NewItem[] = [
  { id: "mind.new", testId: "all-new-mind", icon: MindLineIcon },
  { id: "documents.add", testId: "all-add-documents", icon: PlusLineIcon },
  { id: "linkedFolder.add", testId: "all-link-folder", icon: FolderLineIcon },
];

const MORE_ITEMS: readonly NewItem[] = [
  { id: "word.import", testId: "plus-import-word", icon: WordIcon },
  { id: "webPage.add", testId: "plus-add-web-page", icon: WebPageIcon },
  {
    id: "sources.find",
    testId: "plus-find-sources",
    icon: FindSourcesLineIcon,
    label: "sidebar.plus.findSources",
  },
  { id: "references.import", testId: "plus-import-references", icon: BookLineIcon },
];

const WINDOW: CommandContext = { selection: [], focus: null, surface: "sidebar" };

/**
 * The one New menu, opened by the sidebar header's +, by the ▾ beside Home's New Mind, or by All's
 * + (`place`), which holds only New Note, Add files and Link a folder. Each item runs the command
 * ⌘K lists, with its keys, so the two can't drift apart.
 */
export function NewMenu({
  place = "sidebar",
  variant = "secondary",
}: {
  place?: "sidebar" | "home" | "all" | "empty";
  variant?: "primary" | "secondary";
}) {
  const t = useT();
  const menu = usePopoverMenu(place === "sidebar" ? {} : { align: "end" });
  const more = useSubmenu();
  // Multiple instances can be in the window at once: Home and the empty page carry their own names.
  const testId = (name: string) =>
    place === "home" ? `home-${name}` : place === "empty" ? `empty-page-${name}` : name;
  const picking = useAppStore((state) => state.pickingDocuments);

  const entryOf = (each: NewItem) => {
    const command = commands.get(each.id);
    if (!command || !offered(command, WINDOW)) return null;
    return {
      label: each.label ? t(each.label) : labelOf(command, WINDOW, t),
      keys: menuKeysLabel(command),
      run: () => void commands.run(each.id, WINDOW).catch(useAppStore.getState().reportError),
    };
  };

  const item = (each: NewItem) => {
    const entry = entryOf(each);
    if (!entry) return null;
    const { icon: Icon } = each;
    return (
      <button
        key={each.testId}
        type="button"
        role="menuitem"
        data-testid={testId(each.testId)}
        disabled={each === ADD_DOCUMENTS && picking}
        onClick={() => {
          more.close({ instant: true });
          menu.close({ instant: true });
          entry.run();
        }}
        className={`${menuItemClass} pl-2`}
      >
        <MenuItemParts icon={Icon} label={entry.label} keys={entry.keys} />
      </button>
    );
  };

  return (
    <>
      {place === "home" || place === "empty" ? (
        <button
          {...menu.buttonProps}
          type="button"
          data-testid={place === "home" ? "home-new-menu" : "empty-page-new-menu"}
          aria-label={t("home.newMind.more")}
          title={t("home.newMind.more")}
          className={
            variant === "primary"
              ? `${buttonStyle("primary")} w-8 rounded-l-none border-l border-on-primary/20 px-0`
              : `${buttonClass} -ml-px w-8 rounded-l-none px-0`
          }
        >
          <ChevronDownLineIcon />
        </button>
      ) : place === "all" ? (
        <button
          {...menu.buttonProps}
          type="button"
          data-testid="all-add"
          aria-label={t("all.add")}
          title={t("all.add")}
          className={`${iconButtonClass} text-ink-secondary`}
        >
          <PlusLineIcon />
        </button>
      ) : (
        <button
          {...menu.buttonProps}
          type="button"
          data-testid="plus-menu"
          aria-label={t("sidebar.plus")}
          title={t("sidebar.plus")}
          className={`${iconButtonClass} text-ink-secondary`}
        >
          <PlusLineIcon />
        </button>
      )}
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={t("sidebar.plus")}
        data-testid={testId("plus-menu-items")}
        className={menuClass}
      >
        {/* Made as it opens: what each command offers is read then. */}
        {menu.open && place === "all" && ALL_ITEMS.map(item)}
        {menu.open && place !== "all" && (
          <>
            {NEW_ITEMS.map(item)}
            <button
              {...more.itemProps}
              type="button"
              data-testid={testId("plus-more")}
              className={`${menuItemClass} pl-2 aria-expanded:bg-hover`}
            >
              <MoreLineIcon className="shrink-0" />
              <span className="flex-1">{t("sidebar.plus.more")}</span>
              <ChevronRightLineIcon className="shrink-0 text-ink-meta" />
            </button>
          </>
        )}
      </div>
      {place !== "all" && (
        <div
          {...more.menuProps}
          role="menu"
          aria-label={t("sidebar.plus.more")}
          data-testid={testId("plus-more-menu")}
          className={menuClass}
        >
          {menu.open && MORE_ITEMS.map(item)}
        </div>
      )}
    </>
  );
}

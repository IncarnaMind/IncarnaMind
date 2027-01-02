import type { Editor } from "@tiptap/core";
import {
  type ComponentType,
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
} from "react";
import type { CommandId } from "../../../shared/commands";
import { commandIcon, isDestructive } from "../commands/commandIcons";
import { showPlace } from "../commands/here";
import { menuKeysLabel } from "../commands/keymap";
import {
  buildMenu,
  buildMixedMenu,
  isMenuItem,
  isMoreEntry,
  type MenuEntry,
  type MenuItem,
  menuLeavesOut,
} from "../commands/menus";
import {
  type CommandContext,
  commands,
  menuLabelOf,
  SURFACES,
  type Surface,
} from "../commands/registry";
import { focusNow } from "../editor/footnoteSchema";
import { useHandedInMenu } from "../handedOnDisk";
import { useT } from "../i18n";
import type { ObjectKind, ObjectRef } from "../objects";
import { useSelection } from "../selection";
import { forgetSpellingOf, misspelledAt, useSpellingOf } from "../spelling";
import { useAppStore } from "../store";
import { ChevronRightLineIcon, MoreLineIcon } from "./icons";
import { MenuItemParts } from "./MenuItemParts";
import { SpellingItems } from "./SpellingMenu";
import { rowActionButtonClass } from "./sidebarRows";
import {
  dangerItemClass,
  menuClass,
  menuItemClass,
  menuItemUnavailableClass,
  menuRuleClass,
} from "./ui";
import { openMenuFromRightClick, usePopoverMenu, useSubmenu } from "./usePopoverMenu";

const TEST_ID_PREFIX: Record<ObjectKind, string> = {
  mind: "mind",
  conversation: "conversation",
  document: "document-file",
  canvas: "canvas",
  annotation: "annotation",
  folder: "folder",
  linkedFolder: "linked-folder",
  deleted: "deleted",
  citation: "citation",
  chart: "chart",
  comparisonCell: "comparison-cell",
  comparisonTable: "comparison-table",
  answer: "answer",
  check: "check",
  block: "block",
  tab: "tab",
  noteTab: "note-tab",
};

const keyOf = (target: ObjectRef) => `${target.kind}:${target.id}`;

const ROW = "[data-object-row]";

function focusRow(from: HTMLElement | null): void {
  const row = from?.closest<HTMLElement>(ROW);
  // A row that holds text, such as a Note's, has nothing of its own to take the focus.
  if (!row || row.hasAttribute("data-keeps-focus")) return;
  const own = row.getAttribute("tabindex") !== null;
  (own
    ? row
    : row.querySelector<HTMLElement>(
        "[data-row-main], [data-tree-row], button:not([data-object-menu]), a[href], [tabindex]",
      )
  )?.focus();
}

/**
 * What a row needs for its menu: `buttonProps` for the ⋯ button (so the row
 * finds it), and `rowProps` for the row, so a right-click, the context-menu
 * key or Shift+F10 on it opens the menu the ⋯ button opens. A row without a fixed
 * object resolves its button at the pointer, or from its selection for a key.
 */
export function useObjectMenu(
  target: ObjectRef | null,
  buttonOf?: (row: HTMLElement, at?: { x: number; y: number }) => HTMLButtonElement | null,
) {
  const key = target ? keyOf(target) : null;
  const findButton = (row: HTMLElement, at?: { x: number; y: number }): HTMLButtonElement | null =>
    key !== null
      ? row.querySelector<HTMLButtonElement>(`[data-object-menu="${CSS.escape(key)}"]`)
      : (buttonOf?.(row, at) ?? null);
  const open = (
    row: HTMLElement,
    target: EventTarget,
    buttons: number,
    at: { x: number; y: number; above?: number },
  ): boolean => {
    const point = at.above === undefined ? at : undefined;
    // Before the row takes the selection to what its menu is for.
    const spelling = misspelledAt(target, point);
    const button = findButton(row, point);
    if (!button) return false;
    useSpellingOf.setState({ button, spelling });
    openMenuFromRightClick(button, buttons, at);
    return true;
  };
  return {
    buttonProps: key !== null ? { "data-object-menu": key } : {},
    rowProps: {
      "data-object-row": key ?? "",
      onContextMenu(event: MouseEvent<HTMLElement>) {
        const row = event.currentTarget;
        // Not from a menu or picker drawn from this row but sitting elsewhere in the page, nor an inner row's.
        if (!(event.target instanceof Node) || !row.contains(event.target)) return;
        if (event.defaultPrevented || (event.target as Element).closest('[role="menu"]')) return;
        if (open(row, event.target, event.buttons, { x: event.clientX, y: event.clientY })) {
          event.preventDefault();
          // The row's own menu only: not that of a row that holds this one.
          event.stopPropagation();
        }
      },
      onKeyDown(event: KeyboardEvent<HTMLElement>) {
        const opensMenu = event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
        if (!opensMenu || event.defaultPrevented) return;
        const field = event.target;
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) return;
        const selection =
          field instanceof HTMLElement && field.isContentEditable ? window.getSelection() : null;
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        const box =
          range && event.currentTarget.contains(range.commonAncestorContainer)
            ? range.getBoundingClientRect()
            : event.currentTarget.getBoundingClientRect();
        const at = { x: box.left + 24, y: box.bottom, above: box.top };
        if (open(event.currentTarget, field, 0, at)) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
    },
  };
}

const surfaceOf = (element: Element | null): Surface => {
  const marked = element?.closest<HTMLElement>("[data-surface]")?.dataset.surface;
  return SURFACES.find((each) => each === marked) ?? "sidebar";
};

function dangerStart(entries: readonly MenuEntry[]): number {
  const last = entries.at(-1);
  if (!last || !isMenuItem(last) || last.command.group !== "danger") return entries.length;
  const rule = entries.lastIndexOf("rule");
  return rule === -1 ? 0 : rule;
}

/**
 * The ⋯ button of an object's row, and its menu. The menu acts on `target`, or,
 * when `selection` holds it, on the whole selection (#225). `here` holds what
 * only the row showing the object can do (see `CommandContext.here`).
 */
export function ObjectMenu({
  target,
  label,
  selection,
  here,
  className = rowActionButtonClass,
  tabIndex,
  testId,
  align,
  without: leftOut = [],
  only,
  controls,
  first,
  more,
  moreInGroup = false,
  aside,
  foot,
  icon: Icon = MoreLineIcon,
  hint,
  onOpenChange,
  note,
  tabId,
}: {
  target: ObjectRef;
  /** For a Block's menu: the Note's editor it is opened in, which its commands act in. */
  note?: Editor;
  /** The tab this menu belongs to, so commands know whether that tab shows an older version. */
  tabId?: string;
  /** What the button and the menu are called: "More for Board minutes". */
  label: string;
  /** In place of the ⋯, for a button that is the object's own handle. */
  icon?: ComponentType<{ className?: string }>;
  /** What the button's tooltip says, where its label alone doesn't. */
  hint?: string;
  /** Called as the menu opens and closes, for a place that keeps something still while it is open. */
  onOpenChange?: (open: boolean) => void;
  selection?: readonly ObjectRef[];
  here?: CommandContext["here"];
  className?: string;
  tabIndex?: number;
  /** In place of the kind's own, for a second button on the same object: `${testId}-menu`. */
  testId?: string;
  align?: "start" | "end";
  /** The kind's commands this menu offers its own way, in `more`. */
  without?: readonly CommandId[];
  /** The only commands of the kind's this menu offers, as a table's offers its table's alone. */
  only?: readonly CommandId[];
  /**
   * A command's place taken by a control drawn here instead of its item, such as a Tag's eight
   * colours. The command stays in the menu's order and in ⌘K; `close` closes the menu.
   */
  controls?: Readonly<Partial<Record<CommandId, (close: () => void) => ReactNode>>>;
  /**
   * Items before the kind's own, a rule between: what only this place offers, in its own order, as
   * a check card's actions; `close` closes the menu.
   */
  first?: (close: () => void) => ReactNode;
  /** Items after the kind's own and before its Delete, which stays last, a rule before them; `close` closes the menu. */
  more?: (close: () => void) => ReactNode;
  /** `more` goes on the group before it, with no rule between, as a Note's Style follows its Rename. */
  moreInGroup?: boolean;
  /** Beside the menu while it is open, outside it: the submenus of items in `more`. */
  aside?: (close: () => void) => ReactNode;
  /** Below everything, after a rule, and kept in view while the menu scrolls. */
  foot?: ReactNode | ((close: () => void) => ReactNode);
}) {
  const t = useT();
  const { kind } = target;
  const without = menuLeavesOut(kind, leftOut, only);
  // The first item, though a switch at its foot is checked.
  const menu = usePopoverMenu({ focus: "first", ...(align && { align }) });
  const fold = useSubmenu();
  const { buttonProps } = useObjectMenu(target);
  const prefix = testId ?? TEST_ID_PREFIX[target.kind];
  const button = menu.buttonProps.ref;
  const hereNow = useRef(here);
  hereNow.current = here;
  const openChanged = useRef(onOpenChange);
  openChanged.current = onOpenChange;
  const menuNow = useRef(menu);
  menuNow.current = menu;
  const foldNow = useRef(fold);
  foldNow.current = fold;
  const targetKey = keyOf(target);
  const lastTargetKey = useRef(targetKey);
  useEffect(() => {
    if (lastTargetKey.current === targetKey) return;
    lastTargetKey.current = targetKey;
    if (foldNow.current.open) foldNow.current.close({ instant: true });
    if (menuNow.current.open) menuNow.current.close({ instant: true });
  }, [targetKey]);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (menu.open === wasOpen.current) return;
    wasOpen.current = menu.open;
    if (!menu.open) forgetSpellingOf(button.current);
    openChanged.current?.(menu.open);
  }, [menu.open, button]);
  // An item such as Delete table takes the button away before its menu has closed.
  useEffect(
    () => () => {
      if (wasOpen.current) openChanged.current?.(false);
    },
    [],
  );
  useEffect(() => {
    const element = button.current;
    if (!element) return;
    return showPlace(element, () => ({ ...hereNow.current }));
  }, [button]);
  useHandedInMenu(menu.open && kind === "document" ? target.id : null);
  // Selected, the menu is for the whole selection; else for this one alone.
  const held = useSelection((state) => (state.keys.has(keyOf(target)) ? state : null));

  const surface = surfaceOf(button.current);
  const chosen = selection ?? (held && held.surface === surface ? held.items : []);
  const forSelection: CommandContext = {
    selection: chosen.some((each) => each.kind === target.kind && each.id === target.id)
      ? chosen
      : [],
    focus: target,
    surface,
    here,
    ...(note && { note }),
    ...(tabId && { tabId }),
  };
  const mixed = new Set(forSelection.selection.map((each) => each.kind)).size > 1;
  const selectionEntries = !menu.open
    ? []
    : mixed
      ? buildMixedMenu(forSelection)
      : buildMenu(target.kind, forSelection, without);
  // Kinds mixed in the selection that share no command: the menu is this row's own.
  const alone = menu.open && forSelection.selection.length > 0 && selectionEntries.length === 0;
  const ctx: CommandContext = alone ? { ...forSelection, selection: [], here } : forSelection;
  const entries = alone ? buildMenu(target.kind, ctx, without) : selectionEntries;

  const run = (item: MenuItem) => {
    if (item.enabled !== true) return;
    if (note) focusNow(note);
    fold.close({ instant: true });
    menu.close({ instant: true });
    commands.run(item.command.id, ctx).catch(useAppStore.getState().reportError);
  };

  const dangerAt = dangerStart(entries);
  const folded = entries.find(isMoreEntry);
  const commandItem = (item: MenuItem) => {
    const { command, enabled } = item;
    const control = controls?.[command.id];
    if (control) return <Fragment key={command.id}>{control(menu.close)}</Fragment>;
    const checked = command.checked?.(ctx);
    const keys = menuKeysLabel(command);
    const reason = enabled === true ? undefined : t(enabled.reason);
    const hint = command.hint ? t(command.hint) : undefined;
    const red = isDestructive(command);
    return (
      // biome-ignore lint/a11y/useAriaPropsSupportedByRole: only a toggle's item takes aria-checked.
      <button
        key={command.id}
        type="button"
        role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
        aria-checked={checked}
        data-testid={command.id}
        aria-disabled={enabled === true ? undefined : true}
        aria-description={hint}
        title={reason ?? hint}
        onClick={() => run(item)}
        className={`${menuItemClass} ${menuItemUnavailableClass} pl-2${red ? ` ${dangerItemClass}` : ""}`}
      >
        <MenuItemParts
          icon={commandIcon(command)}
          label={menuLabelOf(command, ctx, t)}
          keys={keys}
          checked={checked}
        />
      </button>
    );
  };
  const itemOf = (entry: MenuEntry, index: number) => {
    if (entry === "rule") {
      return <div key={`rule-${index}`} className={menuRuleClass} />;
    }
    if (isMoreEntry(entry)) {
      return (
        <button
          {...fold.itemProps}
          key="more"
          type="button"
          data-testid={`${prefix}-more`}
          className={`${menuItemClass} pl-2 aria-expanded:bg-hover`}
        >
          <MoreLineIcon className="shrink-0" />
          <span className="flex-1">{t("menu.more")}</span>
          <ChevronRightLineIcon className="shrink-0 text-ink-meta" />
        </button>
      );
    }
    return commandItem(entry);
  };

  const firstItems = menu.open && first ? first(menu.close) : null;
  const spelling = useSpellingOf((state) =>
    menu.open && state.button === button.current ? state.spelling : null,
  );

  return (
    <>
      <button
        {...menu.buttonProps}
        {...buttonProps}
        type="button"
        data-testid={`${prefix}-menu`}
        aria-label={label}
        title={hint ?? label}
        {...(tabIndex !== undefined && { tabIndex })}
        className={className}
      >
        <Icon className="size-4" />
      </button>
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={label}
        data-testid={`${prefix}-actions`}
        title=""
        className={menuClass}
        onKeyDown={(event) => {
          if (event.key === "Escape" && note) focusNow(note);
          menu.menuProps.onKeyDown(event);
          // The ⋯ button can be out of sight, so Esc returns to the row.
          if (event.key === "Escape") focusRow(button.current);
        }}
      >
        {spelling && (
          <>
            <SpellingItems spelling={spelling} close={menu.close} />
            <div className={menuRuleClass} />
          </>
        )}
        {firstItems && (
          <>
            {firstItems}
            {entries.length > 0 && <div className={menuRuleClass} />}
          </>
        )}
        {entries.slice(0, dangerAt).map((entry, index) => itemOf(entry, index))}
        {menu.open && more && (
          <>
            {(firstItems || dangerAt > 0) && !moreInGroup && <div className={menuRuleClass} />}
            {more(menu.close)}
          </>
        )}
        {entries.slice(dangerAt).map((entry, index) => itemOf(entry, dangerAt + index))}
        {menu.open && foot && (
          // A long menu scrolls; its foot stays in view, covering the menu's bottom padding.
          <div className="sticky -bottom-1 -mb-1 bg-sheet pb-1">
            {(entries.length > 0 || more || firstItems) && <div className={menuRuleClass} />}
            {typeof foot === "function" ? foot(menu.close) : foot}
          </div>
        )}
      </div>
      {menu.open && folded && (
        <div
          {...fold.menuProps}
          role="menu"
          aria-label={t("menu.more")}
          data-testid={`${prefix}-more-menu`}
          className={menuClass}
        >
          {folded.more.map((item) => commandItem(item))}
        </div>
      )}
      {menu.open && aside?.(menu.close)}
    </>
  );
}

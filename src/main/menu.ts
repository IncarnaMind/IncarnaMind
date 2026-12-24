import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from "electron";
import type { Language } from "../core/language";
import { type EditMenuState, FILES_CHANNELS, type MenuCommand } from "../shared/bridge";
import { MENU_COMMANDS } from "../shared/commands";
import { type MessageKey, translate } from "../shared/i18n";
import type { QuitAsker } from "./appEnd";
import { watched } from "./ctlMenu";
import { systemDialogOpen } from "./systemDialogs";

interface WindowMenuState {
  sidebarHidden: boolean;
  exportedMind: string | null;
  pictureViewerOpen: boolean;
  editMenu: EditMenuState;
}

const DEFAULT_EDIT_MENU: EditMenuState = { text: "field", undo: null, redo: null };

const defaultWindowState = (): WindowMenuState => ({
  sidebarHidden: false,
  exportedMind: null,
  pictureViewerOpen: false,
  editMenu: DEFAULT_EDIT_MENU,
});

/** The app window the menu acts on: the focused app window, else the window used last (#3937). */
function front(): BrowserWindow | null {
  const appList = installed?.windows() ?? [];
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed() && appList.includes(focused)) return focused;
  const recent = appList[0];
  return recent && !recent.isDestroyed() ? recent : null;
}

/** Asks the window in front to run a menu item's command (see `files.onMenuCommand`); none while a system dialog has its keys. */
function send(command: MenuCommand): void {
  const target = front();
  if (!target || systemDialogOpen(target)) return;
  target.webContents.send(FILES_CHANNELS.menuCommand, command);
}

/**
 * Select All: on macOS, while a system dialog is open on the focused window, its own file list
 * takes it, as ⌘A does in any Mac app; the window behind gets nothing (#1684, #1707).
 */
function selectAll(): void {
  if (process.platform === "darwin" && systemDialogOpen(front())) {
    Menu.sendActionToFirstResponder("selectAll:");
    return;
  }
  send("edit.selectAll");
}

/**
 * The application menu, in the interface language. As in a browser, ⌘W closes
 * the tab and Shift+⌘W the window. Reload and the developer tools are only in
 * development and test builds. Ctrl stands in for ⌘ on Windows and Linux.
 * `windows` is the app's own windows in MRU order: never the hidden ones. `newWindow` opens a
 * fresh window on Home (#3937). `quit` quits, the log naming the menu or its keys as what asked.
 */
export function installAppMenu(
  language: Language,
  options: {
    developer: boolean;
    windows: () => BrowserWindow[];
    newWindow: () => void;
    openSettings?: () => void;
    quit: (by: Extract<QuitAsker, "menu" | "shortcut">) => void;
  },
): void {
  const languageChanged = installed?.language !== language;
  installed = { language, ...options };
  if (languageChanged) installDockMenu();
  buildMenu();
}

/** What the menu was last built from, to build it again when language or the focused window's state changes. */
let installed: {
  language: Language;
  developer: boolean;
  windows: () => BrowserWindow[];
  newWindow: () => void;
  openSettings?: () => void;
  quit: (by: Extract<QuitAsker, "menu" | "shortcut">) => void;
} | null = null;

/** Per-window menu state keyed by `webContents.id`, so switching windows updates the menu (#3937). */
const byWindow = new Map<number, WindowMenuState>();
let focusedContentsId: number | null = null;
let examplesRemoved = false;

function stateOf(contentsId: number): WindowMenuState {
  let state = byWindow.get(contentsId);
  if (!state) {
    state = defaultWindowState();
    byWindow.set(contentsId, state);
  }
  return state;
}

function activeContentsId(): number | null {
  if (focusedContentsId !== null) return focusedContentsId;
  return front()?.webContents.id ?? null;
}

function activeState(): WindowMenuState {
  const id = activeContentsId();
  return id === null ? defaultWindowState() : (byWindow.get(id) ?? defaultWindowState());
}

/** Updates the menu to reflect the newly focused (or remaining) app window (#3937). */
export function setFocusedMenuWindow(window: BrowserWindow | null): void {
  const next = window && !window.isDestroyed() ? window.webContents.id : null;
  if (next === focusedContentsId && installed) {
    buildMenu();
    return;
  }
  focusedContentsId = next;
  if (installed) buildMenu();
}

/** Drops a closed window's menu state and refreshes the menu for the remaining window (#3937). */
export function forgetMenuWindow(contentsId: number): void {
  byWindow.delete(contentsId);
  if (focusedContentsId === contentsId) {
    focusedContentsId = installed?.windows()[0]?.webContents.id ?? null;
  }
  if (installed) buildMenu();
}

/** Where the focus is in `contentsId`, and the change Undo and Redo name (see `EditMenuState`). */
export function setEditMenu(contentsId: number, state: EditMenuState): void {
  const entry = stateOf(contentsId);
  if (
    state.text === entry.editMenu.text &&
    state.undo === entry.editMenu.undo &&
    state.redo === entry.editMenu.redo
  )
    return;
  entry.editMenu = state;
  if (installed && activeContentsId() === contentsId) buildMenu();
}

const isTextPlace = (value: unknown) => value === "field" || value === "note" || value === null;
const isNamed = (value: unknown) => typeof value === "string" || value === null;

export function isEditMenuState(value: unknown): value is EditMenuState {
  if (typeof value !== "object" || value === null) return false;
  const { text, undo, redo } = value as Record<string, unknown>;
  return isTextPlace(text) && isNamed(undo) && isNamed(redo);
}

export function setExamplesRemoved(removed: boolean): void {
  if (removed === examplesRemoved) return;
  examplesRemoved = removed;
  if (installed) buildMenu();
}

export function setExportMenu(contentsId: number, mindName: string | null): void {
  const entry = stateOf(contentsId);
  if (mindName === entry.exportedMind) return;
  entry.exportedMind = mindName;
  if (installed && activeContentsId() === contentsId) buildMenu();
}

/** Makes View say "Show Sidebar" while the focused window's sidebar is hidden, "Hide Sidebar" otherwise. */
export function setMenuSidebarHidden(contentsId: number, hidden: boolean): void {
  const entry = stateOf(contentsId);
  if (hidden === entry.sidebarHidden) return;
  entry.sidebarHidden = hidden;
  if (installed && activeContentsId() === contentsId) buildMenu();
}

/**
 * While the picture viewer is open in the focused window, its own ⌘+, ⌘− and ⌘0 zoom the picture
 * (#2377): the View menu's zoom items step aside, so the keys reach it.
 */
export function setPictureViewerOpen(contentsId: number, open: boolean): void {
  const entry = stateOf(contentsId);
  if (open === entry.pictureViewerOpen) return;
  entry.pictureViewerOpen = open;
  if (installed && activeContentsId() === contentsId) buildMenu();
}

function installDockMenu(): void {
  if (!installed || process.platform !== "darwin" || !app.dock) return;
  const { language, newWindow } = installed;
  app.dock.setMenu(
    Menu.buildFromTemplate([
      {
        id: "dock.newWindow",
        label: translate(language, "menu.newWindow"),
        click: () => newWindow(),
      },
    ]),
  );
}

function buildMenu(): void {
  if (!installed) return;
  const { language, developer, windows, newWindow, openSettings, quit } = installed;
  const isMac = process.platform === "darwin";
  const hasWindow = windows().length > 0;
  const { sidebarHidden, exportedMind, pictureViewerOpen, editMenu } = activeState();
  const t = (key: MessageKey) => translate(language, key);
  // Not the `quit` role, which quits without saying it was asked from here; its keys are the role's.
  const quitItem: MenuItemConstructorOptions = {
    id: "app.quit",
    label: t("menu.quit"),
    ...(process.platform !== "win32" && { accelerator: "CmdOrCtrl+Q" }),
    click: (_item, _window, event) => quit(event.triggeredByAccelerator ? "shortcut" : "menu"),
  };
  const command = (
    id: MenuCommand,
    label: MessageKey = MENU_COMMANDS[id].label,
  ): MenuItemConstructorOptions => ({
    label: t(label),
    accelerator: MENU_COMMANDS[id].keys,
    // The window's keymap binds the keys. macOS ignores this, but there the page has them first.
    registerAccelerator: false,
    enabled: hasWindow,
    click: () => send(id),
  });
  const settings: MenuItemConstructorOptions = {
    ...command("settings.open"),
    enabled: hasWindow || openSettings !== undefined,
    click: () => {
      if (hasWindow) send("settings.open");
      else openSettings?.();
    },
  };
  /**
   * Undo and Redo: the window decides where they go from its focus when they are
   * chosen, as a reported focus may be behind (#516): a field's own undo, the
   * note's own, or the app's changes, which the menu then names ("Undo Move 3 Documents").
   */
  const edit = (step: "undo" | "redo"): MenuItemConstructorOptions => {
    const id = step === "undo" ? "edit.undo" : "edit.redo";
    const action = editMenu[step];
    const label =
      editMenu.text === null && action
        ? translate(language, step === "undo" ? "menu.undo.named" : "menu.redo.named", { action })
        : t(MENU_COMMANDS[id].label);
    return {
      id,
      label,
      // Windows writes Redo as Ctrl+Y, which the window binds with Ctrl+Shift+Z.
      accelerator:
        step === "redo" && process.platform === "win32" ? "Ctrl+Y" : MENU_COMMANDS[id].keys,
      registerAccelerator: false,
      enabled: hasWindow && (editMenu.text !== null || action !== null),
      click: () => send(id),
    };
  };

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: "IncarnaMind",
            submenu: [
              { role: "about", label: t("menu.about") },
              { type: "separator" },
              settings,
              { type: "separator" },
              { role: "services", label: t("menu.services") },
              { type: "separator" },
              { role: "hide", label: t("menu.hide") },
              { role: "hideOthers", label: t("menu.hideOthers") },
              { role: "unhide", label: t("menu.showAll") },
              { type: "separator" },
              quitItem,
            ],
          } satisfies MenuItemConstructorOptions,
        ]
      : []),
    {
      label: t("menu.file"),
      submenu: [
        command("mind.new"),
        command("folder.new"),
        {
          id: "window.new",
          label: t("menu.newWindow"),
          // macOS only: Ctrl+Alt+N is AltGr+N on Windows/Linux keyboards (#3937).
          ...(isMac && { accelerator: "Alt+Cmd+N" }),
          click: () => {
            const focused = BrowserWindow.getFocusedWindow();
            if (focused && systemDialogOpen(focused)) return;
            newWindow();
          },
        },
        { type: "separator" },
        command("documents.add"),
        command("linkedFolder.add"),
        { type: "separator" },
        {
          ...command("mind.export", "menu.export"),
          id: "mind.export",
          label:
            exportedMind === null
              ? t("menu.export")
              : translate(language, "menu.export.named", { name: exportedMind }),
          enabled: hasWindow && exportedMind !== null,
        },
        command("mind.print"),
        { type: "separator" },
        command("tab.close"),
        command("tab.reopen"),
        // Not the `close` role: macOS adds its own "Close All" beside it, in the system's language (#1346).
        {
          id: "window.close",
          label: t("menu.closeWindow"),
          accelerator: "Shift+CmdOrCtrl+W",
          enabled: hasWindow,
          click: () => {
            const focused = BrowserWindow.getFocusedWindow();
            if (focused && !focused.isDestroyed() && windows().includes(focused)) focused.close();
          },
        },
        {
          id: "window.closeAll",
          label: t("menu.closeAll"),
          accelerator: "Alt+Shift+CmdOrCtrl+W",
          enabled: hasWindow,
          click: () => {
            for (const window of [...windows()]) window.close();
          },
        },
        ...(isMac
          ? []
          : ([
              { type: "separator" },
              settings,
              { type: "separator" },
              quitItem,
            ] satisfies MenuItemConstructorOptions[])),
      ],
    },
    {
      label: t("menu.edit"),
      submenu: [
        edit("undo"),
        edit("redo"),
        { type: "separator" },
        { role: "cut", label: t("menu.cut"), enabled: hasWindow },
        // With the picture viewer open, Copy is the picture's: the menu item runs it, and ⌘C
        // reaches the page, which copies the image at its own pixels (#2377).
        pictureViewerOpen
          ? {
              ...command("picture.copy", isMac ? "menu.copy" : "menu.copy.other"),
              id: "picture.copy",
            }
          : { role: "copy", label: t(isMac ? "menu.copy" : "menu.copy.other"), enabled: hasWindow },
        { role: "paste", label: t("menu.paste"), enabled: hasWindow },
        { ...command("edit.selectAll"), id: "edit.selectAll", click: selectAll },
      ],
    },
    {
      label: t(isMac ? "menu.view" : "menu.view.other"),
      submenu: [
        ...(developer
          ? ([
              // No ⌘R, the role's own keys: in a Mind ⌘R aligns right, as Users have it.
              {
                label: t("menu.reload"),
                enabled: hasWindow,
                click: (_item, window) => {
                  if (window instanceof BrowserWindow) window.webContents.reload();
                },
              },
              { role: "forceReload", label: t("menu.forceReload"), enabled: hasWindow },
              { role: "toggleDevTools", label: t("menu.devTools"), enabled: hasWindow },
              { type: "separator" },
            ] satisfies MenuItemConstructorOptions[])
          : []),
        command("sidebar.toggle", sidebarHidden ? "menu.showSidebar" : "menu.hideSidebar"),
        command("tab.split"),
        { type: "separator" },
        {
          role: "resetZoom",
          label: t("menu.actualSize"),
          enabled: hasWindow && !pictureViewerOpen,
        },
        { role: "zoomIn", label: t("menu.zoomIn"), enabled: hasWindow && !pictureViewerOpen },
        { role: "zoomOut", label: t("menu.zoomOut"), enabled: hasWindow && !pictureViewerOpen },
        { type: "separator" },
        { role: "togglefullscreen", label: t("menu.fullScreen"), enabled: hasWindow },
      ],
    },
    {
      label: t("menu.help"),
      role: "help",
      submenu: [
        { ...command("examples.show"), id: "examples.show", visible: examplesRemoved },
        command("help.feedback"),
      ],
    },
    {
      label: t("menu.window"),
      role: "windowMenu",
      submenu: [
        { role: "minimize", label: t("menu.minimize") },
        { role: "zoom", label: t("menu.zoom") },
        ...(isMac
          ? ([
              { type: "separator" },
              { role: "front", label: t("menu.front") },
            ] satisfies MenuItemConstructorOptions[])
          : []),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(watched(template, "menu")));
}

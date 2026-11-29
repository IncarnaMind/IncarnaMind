import type { BrowserWindow, MenuItemConstructorOptions } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FakeWin {
  webContents: { id: number; send: ReturnType<typeof vi.fn> };
  closed: boolean;
  isDestroyed(): boolean;
  close(): void;
}

const electronState = {
  appMenu: [] as MenuItemConstructorOptions[],
  dockMenu: [] as MenuItemConstructorOptions[],
  focused: null as FakeWin | null,
  dialogResolver: null as (() => void) | null,
};

vi.mock("electron", () => ({
  app: {
    dock: {
      setMenu(menu: MenuItemConstructorOptions[]) {
        electronState.dockMenu = menu;
      },
    },
  },
  BrowserWindow: {
    getFocusedWindow: () => electronState.focused,
    getAllWindows: () => [],
  },
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => template,
    setApplicationMenu(menu: MenuItemConstructorOptions[]) {
      electronState.appMenu = menu;
    },
    sendActionToFirstResponder: vi.fn(),
  },
  dialog: {
    showOpenDialog: vi.fn(
      () =>
        new Promise<{ canceled: boolean; filePaths: string[] }>((resolve) => {
          electronState.dialogResolver = () => resolve({ canceled: true, filePaths: [] });
        }),
    ),
    showSaveDialog: vi.fn(),
    showMessageBox: vi.fn(),
  },
}));

import {
  forgetMenuWindow,
  installAppMenu,
  setEditMenu,
  setExportMenu,
  setFocusedMenuWindow,
  setMenuSidebarHidden,
} from "../../src/main/menu";
import { showOpenDialog, systemDialogOpen } from "../../src/main/systemDialogs";

function fakeWindow(id: number): FakeWin {
  return {
    webContents: { id, send: vi.fn() },
    closed: false,
    isDestroyed() {
      return this.closed;
    },
    close() {
      this.closed = true;
    },
  };
}

function submenuOf(label: string): MenuItemConstructorOptions[] {
  const top = electronState.appMenu.find((item) => item.label === label);
  return (top?.submenu as MenuItemConstructorOptions[] | undefined) ?? [];
}

describe("multi-window application menu and system dialogs (#3937)", () => {
  const originalPlatform = process.platform;

  beforeEach(() => {
    electronState.appMenu = [];
    electronState.dockMenu = [];
    electronState.focused = null;
    electronState.dialogResolver = null;
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
    electronState.dialogResolver?.();
  });

  it("places New Window after New Folder with Alt+Cmd+N on macOS only and adds it to the macOS Dock menu", () => {
    const win = fakeWindow(1);
    const newWindow = vi.fn();
    Object.defineProperty(process, "platform", { value: "darwin" });
    installAppMenu("en", {
      developer: false,
      windows: () => [win as unknown as BrowserWindow],
      newWindow,
      quit: vi.fn(),
    });
    const file = submenuOf("File");
    const folderIndex = file.findIndex((item) => item.label === "New Folder");
    const newWinItem = file[folderIndex + 1];
    expect(newWinItem?.id).toBe("window.new");
    expect(newWinItem?.label).toBe("New Window");
    expect(newWinItem?.accelerator).toBe("Alt+Cmd+N");
    expect(electronState.dockMenu).toHaveLength(1);
    expect(electronState.dockMenu[0]?.label).toBe("New Window");

    // Chinese labels update both File and Dock menus.
    installAppMenu("zh-CN", {
      developer: false,
      windows: () => [win as unknown as BrowserWindow],
      newWindow,
      quit: vi.fn(),
    });
    const zhFile = submenuOf("文件");
    const zhFolderIndex = zhFile.findIndex((item) => item.label === "新建文件夹");
    expect(zhFile[zhFolderIndex + 1]?.label).toBe("新建窗口");
    expect(electronState.dockMenu[0]?.label).toBe("新建窗口");

    // Windows and Linux: no accelerator (AltGr protection).
    for (const platform of ["win32", "linux"] as const) {
      Object.defineProperty(process, "platform", { value: platform });
      installAppMenu("en", {
        developer: false,
        windows: () => [win as unknown as BrowserWindow],
        newWindow,
        quit: vi.fn(),
      });
      const item = submenuOf("File").find((entry) => entry.id === "window.new");
      expect(item?.label).toBe("New Window");
      expect(item?.accelerator).toBeUndefined();
    }
  });

  it("tracks Export, Sidebar, and Undo menu state per window as focus switches, and keeps New Window enabled with 0 windows", () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    const win1 = fakeWindow(10);
    const win2 = fakeWindow(20);
    let live: FakeWin[] = [win1, win2];
    const newWindow = vi.fn();
    installAppMenu("en", {
      developer: false,
      windows: () => live as unknown as BrowserWindow[],
      newWindow,
      quit: vi.fn(),
    });

    setFocusedMenuWindow(win1 as unknown as BrowserWindow);
    setExportMenu(10, "Alpha");
    setMenuSidebarHidden(10, false);
    setEditMenu(10, { text: null, undo: "Rename Alpha", redo: null });

    setExportMenu(20, null);
    setMenuSidebarHidden(20, true);
    setEditMenu(20, { text: null, undo: null, redo: null });

    // Window 1 focused.
    expect(submenuOf("File").find((item) => item.id === "mind.export")?.enabled).toBe(true);
    expect(submenuOf("File").find((item) => item.id === "mind.export")?.label).toBe(
      "Export “Alpha”",
    );
    expect(submenuOf("View").some((item) => item.label === "Hide Sidebar")).toBe(true);
    expect(submenuOf("Edit").find((item) => item.id === "edit.undo")?.enabled).toBe(true);

    // Switch focus to Window 2.
    setFocusedMenuWindow(win2 as unknown as BrowserWindow);
    expect(submenuOf("File").find((item) => item.id === "mind.export")?.enabled).toBe(false);
    expect(submenuOf("View").some((item) => item.label === "Show Sidebar")).toBe(true);
    expect(submenuOf("Edit").find((item) => item.id === "edit.undo")?.enabled).toBe(false);

    // All windows closed on macOS: window actions disable, New Window stays enabled.
    live = [];
    forgetMenuWindow(10);
    forgetMenuWindow(20);
    expect(submenuOf("File").find((item) => item.id === "window.close")?.enabled).toBe(false);
    const newWinItem = submenuOf("File").find((item) => item.id === "window.new");
    expect(newWinItem?.enabled).not.toBe(false);
    newWinItem?.click?.({} as never, undefined, {} as Electron.KeyboardEvent);
    expect(newWindow).toHaveBeenCalledTimes(1);
  });

  it("scopes systemDialogOpen to the window holding the dialog so a second window stays usable", async () => {
    const win1 = fakeWindow(101);
    const win2 = fakeWindow(102);
    const dialogPromise = showOpenDialog(win1 as unknown as BrowserWindow, {});
    expect(systemDialogOpen(win1 as unknown as BrowserWindow)).toBe(true);
    expect(systemDialogOpen(win2 as unknown as BrowserWindow)).toBe(false);

    electronState.dialogResolver?.();
    await dialogPromise;
    expect(systemDialogOpen(win1 as unknown as BrowserWindow)).toBe(false);
  });

  // protects=Close Window (Shift+Cmd+W) never closes a background app window when a non-app window (e.g. the floating call panel) is focused (#3937); fails_when=window.close falls back to the last-used app window and drops its tabs
  it("does not close a background app window when a floating panel is focused", () => {
    const win1 = fakeWindow(201);
    const win2 = fakeWindow(202);
    const panelWin = fakeWindow(203);
    installAppMenu("en", {
      developer: false,
      windows: () => [win1, win2] as unknown as BrowserWindow[],
      newWindow: vi.fn(),
      quit: vi.fn(),
    });
    const closeItem = submenuOf("File").find((item) => item.id === "window.close");
    expect(closeItem?.enabled).toBe(true);

    // Floating call panel focused: neither app window closes.
    electronState.focused = panelWin;
    closeItem?.click?.({} as never, undefined, {} as Electron.KeyboardEvent);
    expect(win1.closed).toBe(false);
    expect(win2.closed).toBe(false);

    // Focusing an app window closes only that window.
    electronState.focused = win2;
    closeItem?.click?.({} as never, undefined, {} as Electron.KeyboardEvent);
    expect(win1.closed).toBe(false);
    expect(win2.closed).toBe(true);
  });
});

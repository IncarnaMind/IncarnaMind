import {
  BrowserWindow,
  dialog,
  type MessageBoxOptions,
  type MessageBoxReturnValue,
  type OpenDialogOptions,
  type OpenDialogReturnValue,
  type SaveDialogOptions,
  type SaveDialogReturnValue,
} from "electron";

const openByWindow = new WeakMap<BrowserWindow, number>();
let openUnattached = 0;

/**
 * Whether a system dialog is open on `window` (the focused window by default), or unattached
 * app-wide. A sheet on one window takes only that window's keys while other windows stay usable
 * (#1515, #3937).
 */
export function systemDialogOpen(window?: BrowserWindow | null): boolean {
  if (openUnattached > 0) return true;
  const target = window === undefined ? BrowserWindow.getFocusedWindow() : window;
  if (!target || target.isDestroyed()) return false;
  return (openByWindow.get(target) ?? 0) > 0;
}

async function whileOpen<T>(window: BrowserWindow | null, show: () => Promise<T>): Promise<T> {
  if (window) openByWindow.set(window, (openByWindow.get(window) ?? 0) + 1);
  else openUnattached += 1;
  try {
    return await show();
  } finally {
    if (window) {
      const next = (openByWindow.get(window) ?? 1) - 1;
      if (next <= 0) openByWindow.delete(window);
      else openByWindow.set(window, next);
    } else {
      openUnattached -= 1;
    }
  }
}

export const showOpenDialog = (
  window: BrowserWindow | null,
  options: OpenDialogOptions,
): Promise<OpenDialogReturnValue> =>
  whileOpen(window, () =>
    window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options),
  );

export const showSaveDialog = (
  window: BrowserWindow | null,
  options: SaveDialogOptions,
): Promise<SaveDialogReturnValue> =>
  whileOpen(window, () =>
    window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options),
  );

export const showMessageBox = (
  window: BrowserWindow | null,
  options: MessageBoxOptions,
): Promise<MessageBoxReturnValue> =>
  whileOpen(window, () =>
    window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options),
  );

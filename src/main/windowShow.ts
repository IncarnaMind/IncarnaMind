import type { BrowserWindow } from "electron";

/**
 * Shows a prepared window on `ready-to-show`: the front window takes focus and updates MRU/menu,
 * while later restored windows show without activating or stealing focus/MRU order (#3937).
 */
export function showPreparedWindow(
  window: Pick<BrowserWindow, "show" | "showInactive" | "focus" | "maximize">,
  options: {
    maximized: boolean;
    focus: boolean;
    stealAppFocus: boolean;
    lostAppFocus?: boolean;
    noFocus?: boolean;
    onFocused(): void;
    stealFocus(): void;
  },
): void {
  if (options.noFocus) {
    window.showInactive();
    if (options.maximized) window.maximize();
    if (options.focus) options.onFocused();
    return;
  }
  if (options.lostAppFocus) {
    window.showInactive();
    if (options.maximized) window.maximize();
    return;
  }
  if (options.focus) {
    if (options.maximized) window.maximize();
    window.show();
    if (options.stealAppFocus) {
      window.focus();
      options.stealFocus();
    }
    options.onFocused();
  } else {
    window.showInactive();
    if (options.maximized) window.maximize();
  }
}

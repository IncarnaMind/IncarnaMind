import type { App } from "electron";

/**
 * Runs `onFocus` whenever the app returns to the foreground (after all windows blurred, or on
 * macOS dock activation), plus `onActivate` on dock activation.
 */
export function watchAppFocus(
  app: Pick<App, "on">,
  hasFocusedWindow: () => boolean,
  onFocus: () => void,
  onActivate: () => void,
): void {
  let appBlurred = false;
  app.on("browser-window-blur", () => {
    if (!hasFocusedWindow()) appBlurred = true;
  });
  app.on("browser-window-focus", () => {
    if (!appBlurred) return;
    appBlurred = false;
    onFocus();
  });
  app.on("activate", () => {
    appBlurred = false;
    onFocus();
    onActivate();
  });
}

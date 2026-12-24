import type { App, BrowserWindow, Event } from "electron";

/**
 * Whether a quit is closing the windows. False once the quit is called off: its `before-quit` was
 * held back, or a window's close was, as a meeting summary still to save does.
 */
export function quitUnderWay(app: Pick<App, "on">): () => boolean {
  let asked: Event[] = [];
  app.on("before-quit", (event) => {
    asked = [event];
  });
  app.on("browser-window-created", (_event, window) => {
    window.on("close", (event) => {
      if (asked.length > 0) asked.push(event);
    });
  });
  return () => asked.length > 0 && !asked.some((event) => event.defaultPrevented);
}

/**
 * Electron ends a quit once no window is left, and ignores another quit until then. A window
 * opened meanwhile, such as the hidden one that records, would keep the app running with the
 * User's windows gone (#1741), so it is closed once only such windows are left.
 */
export function closeLateWindows(
  app: Pick<App, "on">,
  quitting: () => boolean,
  openWindows: () => BrowserWindow[],
): void {
  const late = new WeakSet<BrowserWindow>();
  const closeIfOnlyLate = () => {
    const open = openWindows();
    if (!quitting() || !open.every((window) => late.has(window))) return;
    for (const window of open) window.destroy();
  };
  app.on("browser-window-created", (_event, window) => {
    if (quitting()) late.add(window);
    setImmediate(closeIfOnlyLate);
    window.on("closed", () => setImmediate(closeIfOnlyLate));
  });
}

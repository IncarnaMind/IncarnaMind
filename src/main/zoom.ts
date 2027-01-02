import { type BaseWindow, BrowserWindow, type MenuItemConstructorOptions } from "electron";

type ZoomChange = "reset" | "in" | "out";
type ZoomListener = (level: number) => void;

const STEP = 0.5;
const MAX_LEVEL = 4;
const listeners = new Set<ZoomListener>();

/** Notifies callers (such as the floating call window) when the View menu changes app zoom. */
export function onAppZoomChanged(listener: ZoomListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Applies one View-menu zoom step to `target` and notifies listeners of the resulting zoom level. */
export function applyAppZoom(target: BrowserWindow | null, change: ZoomChange): void {
  if (!target || target.isDestroyed()) return;
  const current = target.webContents.getZoomLevel();
  const requested = change === "reset" ? 0 : current + (change === "in" ? STEP : -STEP);
  const next = Math.min(MAX_LEVEL, requested);
  if (next === current) return;
  target.webContents.setZoomLevel(next);
  const actual = target.webContents.getZoomLevel();
  for (const listener of listeners) listener(actual);
}

export function limitAppZoomOnLoad(window: BrowserWindow): void {
  window.webContents.on("did-finish-load", () => {
    if (!window.isDestroyed() && window.webContents.getZoomLevel() > MAX_LEVEL) {
      window.webContents.setZoomLevel(MAX_LEVEL);
      for (const listener of listeners) listener(MAX_LEVEL);
    }
  });
}

/** The View menu's Actual Size, Zoom In and Zoom Out items. */
export function zoomMenuItems(
  enabled: boolean,
  labels: readonly [reset: string, zoomIn: string, zoomOut: string],
  fallback: () => BrowserWindow | null,
): MenuItemConstructorOptions[] {
  const act = (change: ZoomChange) => (_item: unknown, window?: BaseWindow) =>
    applyAppZoom(window instanceof BrowserWindow ? window : fallback(), change);
  return [
    {
      id: "view.resetZoom",
      label: labels[0],
      accelerator: "CmdOrCtrl+0",
      enabled,
      click: act("reset"),
    },
    {
      id: "view.zoomIn",
      label: labels[1],
      accelerator: "CmdOrCtrl+Plus",
      enabled,
      click: act("in"),
    },
    {
      id: "view.zoomOut",
      label: labels[2],
      accelerator: "CmdOrCtrl+-",
      enabled,
      click: act("out"),
    },
  ];
}

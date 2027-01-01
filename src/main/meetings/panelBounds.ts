export interface PanelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PanelSize {
  readonly width: number;
  readonly height: number;
}

export interface PanelCorner {
  readonly right: number;
  readonly top: number;
}

export interface ZoomablePanelWindow {
  isDestroyed?(): boolean;
  getBounds(): PanelRect;
  setBounds(rect: PanelRect): void;
  readonly webContents: {
    getZoomFactor(): number;
    getZoomLevel?(): number;
    setZoomLevel?(level: number): void;
  };
}

/**
 * Sizes the call window to its page's CSS size times the page's zoom factor, clamped
 * to the display's work area, keeping the window's right edge where it is.
 */
export function zoomedPanelBounds(
  css: PanelSize,
  zoomFactor: number,
  current: PanelRect,
  workArea: PanelRect,
): PanelRect {
  const factor = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  const width = Math.min(Math.max(1, Math.ceil(css.width * factor)), workArea.width);
  const height = Math.min(Math.max(1, Math.ceil(css.height * factor)), workArea.height);
  const right = current.x + current.width;
  const maxX = workArea.x + workArea.width - width;
  const maxY = workArea.y + workArea.height - height;
  const x = Math.min(Math.max(right - width, workArea.x), maxX);
  const y = Math.min(Math.max(current.y, workArea.y), maxY);
  return { x, y, width, height };
}

export function parsePanelSize(width: unknown, height: unknown): PanelSize | null {
  if (typeof width !== "number" || typeof height !== "number") return null;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
  return { width, height };
}

/** Resizes `window` to match `css` at its current zoom factor inside `workArea`, if changed. */
export function fitPanelWindow(
  window: ZoomablePanelWindow,
  css: PanelSize,
  workArea: PanelRect,
): void {
  const bounds = window.getBounds();
  const next = zoomedPanelBounds(css, window.webContents.getZoomFactor(), bounds, workArea);
  if (
    bounds.x === next.x &&
    bounds.y === next.y &&
    bounds.width === next.width &&
    bounds.height === next.height
  )
    return;
  window.setBounds(next);
}

/** Syncs `window` to `level` and resizes it if a CSS size has already been reported. */
export function syncPanelZoom(
  window: ZoomablePanelWindow | null,
  level: number,
  css: PanelSize | null,
  workAreaOf: (rect: PanelRect) => PanelRect,
): void {
  if (!window || window.isDestroyed?.()) return;
  if (window.webContents.getZoomLevel?.() !== level) window.webContents.setZoomLevel?.(level);
  if (css) fitPanelWindow(window, css, workAreaOf(window.getBounds()));
}

/** Tracks the call window's CSS size and keeps its bounds and zoom synced with the app window. */
export function createPanelSizer(deps: {
  frontWindow(): ZoomablePanelWindow | undefined;
  workAreaOf(rect: PanelRect): PanelRect;
  cursorWorkArea(): PanelRect;
  margin: number;
}) {
  let active: ZoomablePanelWindow | null = null;
  let css: PanelSize | null = null;
  const frontLevel = () => {
    const front = deps.frontWindow();
    return front && !front.isDestroyed?.() ? (front.webContents.getZoomLevel?.() ?? 0) : 0;
  };
  return {
    place(width: number, height: number, corner: PanelCorner | null): PanelRect {
      const front = deps.frontWindow();
      const live = front && !front.isDestroyed?.() ? front : undefined;
      const factor = live ? live.webContents.getZoomFactor() : 1;
      const area = corner
        ? deps.workAreaOf({ x: corner.right - width, y: corner.top, width, height })
        : live
          ? deps.workAreaOf(live.getBounds())
          : deps.cursorWorkArea();
      return initialPanelBounds({ width, height }, factor, corner, area, deps.margin);
    },
    attach(window: ZoomablePanelWindow): void {
      active = window;
      css = null;
    },
    clear(window: ZoomablePanelWindow): void {
      if (active !== window) return;
      active = null;
      css = null;
    },
    onDomReady(window: ZoomablePanelWindow): void {
      syncPanelZoom(window, frontLevel(), css, deps.workAreaOf);
    },
    onZoomChanged(): void {
      if (active && !active.isDestroyed?.() && css) {
        fitPanelWindow(active, css, deps.workAreaOf(active.getBounds()));
      }
    },
    resize(width: unknown, height: unknown): void {
      const parsed = parsePanelSize(width, height);
      if (!parsed || !active || active.isDestroyed?.()) return;
      css = parsed;
      fitPanelWindow(active, parsed, deps.workAreaOf(active.getBounds()));
    },
    syncZoom(level: number): void {
      syncPanelZoom(active, level, css, deps.workAreaOf);
    },
  };
}

/** Places a newly opened call window at its saved top-right corner or the display's margin. */
export function initialPanelBounds(
  css: PanelSize,
  zoomFactor: number,
  corner: PanelCorner | null,
  workArea: PanelRect,
  margin: number,
): PanelRect {
  const anchor = corner
    ? { x: corner.right - css.width, y: corner.top, width: css.width, height: css.height }
    : {
        x: workArea.x + workArea.width - css.width - margin,
        y: workArea.y + margin,
        width: css.width,
        height: css.height,
      };
  return zoomedPanelBounds(css, zoomFactor, anchor, workArea);
}

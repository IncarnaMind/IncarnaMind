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
  getBounds(): PanelRect;
  setBounds(rect: PanelRect): void;
  readonly webContents: { getZoomFactor(): number };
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

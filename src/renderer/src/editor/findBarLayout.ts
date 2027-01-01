const EDGE_GAP = 8;
const RIGHT_INSET = 16;
const PANE_PADDING = 24;
const MIN_BAR_WIDTH = 220;

export interface FindBarCorner {
  top: number;
  right: number;
  maxWidth: number;
}

/**
 * Places the Find bar at the top right of its Note pane while keeping every control inside the
 * window, even when the pane is narrow, split beside another, or temporarily wider than the
 * viewport during a resize or sidebar toggle.
 */
export function computeFindBarCorner(
  box: { top: number; right: number; width: number },
  viewportWidth: number,
): FindBarCorner {
  const safeViewport = Math.max(EDGE_GAP * 2, Math.round(viewportWidth));
  const minWidth = Math.min(MIN_BAR_WIDTH, safeViewport - EDGE_GAP * 2);
  const clampedRightEdge = Math.min(box.right, safeViewport);
  const desiredRight = Math.max(
    EDGE_GAP,
    Math.round(safeViewport - clampedRightEdge + RIGHT_INSET),
  );
  const maxRight = Math.max(EDGE_GAP, safeViewport - EDGE_GAP - minWidth);
  const right = Math.min(desiredRight, maxRight);
  const roomInViewport = Math.max(minWidth, safeViewport - right - EDGE_GAP);
  const roomInPane = Math.max(0, Math.round(box.width - PANE_PADDING));
  const maxWidth = Math.min(roomInViewport, Math.max(minWidth, roomInPane));
  return {
    top: Math.max(EDGE_GAP, Math.round(box.top + EDGE_GAP)),
    right,
    maxWidth,
  };
}

import { type BrowserWindow, type Rectangle, screen } from "electron";

export type Size = Pick<Rectangle, "width" | "height">;

/** `size`, at least `minimum`, and never more than `room`: a small laptop's screen has less than either. */
export const fitting = (size: Size, minimum: Size, room: Size): Size => ({
  width: Math.min(room.width, Math.max(minimum.width, size.width)),
  height: Math.min(room.height, Math.max(minimum.height, size.height)),
});

/** `bounds` made smaller and moved until all of it is in `room`. */
export function fittedIn(bounds: Rectangle, minimum: Size, room: Rectangle): Rectangle {
  const { width, height } = fitting(bounds, minimum, room);
  return {
    x: Math.max(room.x, Math.min(bounds.x, room.x + room.width - width)),
    y: Math.max(room.y, Math.min(bounds.y, room.y + room.height - height)),
    width,
    height,
  };
}

/** Windows draws a window's resize border outside what the User sees of it. */
const BORDER_PX = 16;

const past = (bounds: Rectangle, room: Rectangle): boolean =>
  bounds.x < room.x - BORDER_PX ||
  bounds.y < room.y - BORDER_PX ||
  bounds.x + bounds.width > room.x + room.width + BORDER_PX ||
  bounds.y + bounds.height > room.y + room.height + BORDER_PX;

/** Brings the app's windows back into the free part of their screen when a screen goes or changes. */
export function keepWindowsOnScreen(windows: () => readonly BrowserWindow[], minimum: Size): void {
  const refit = () => {
    for (const window of windows()) {
      if (window.isDestroyed()) continue;
      const bounds = window.getNormalBounds();
      const { workArea } = screen.getDisplayMatching(bounds);
      const least = fitting(minimum, minimum, workArea);
      window.setMinimumSize(least.width, least.height);
      if (window.isMaximized() || window.isMinimized() || window.isFullScreen()) continue;
      if (past(bounds, workArea)) window.setBounds(fittedIn(bounds, minimum, workArea));
    }
  };
  screen.on("display-removed", refit);
  screen.on("display-metrics-changed", (_event, _display, changed) => {
    // The Dock or the taskbar showing itself changes only the work area: the User's windows stay.
    if (changed.includes("bounds") || changed.includes("scaleFactor")) refit();
  });
}

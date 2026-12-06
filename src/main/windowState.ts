/**
 * Each open window's size and place, kept per device in the data folder
 * (window.json, version 2), so the app opens the windows it was left with,
 * each on its display if that display is still there (#3937). A place no
 * display shows any more (a screen unplugged since) is dropped and the window
 * is centred; the size never exceeds the display it opens on. An older v1
 * file, a damaged file or a newer version never loses the main window's tabs
 * and never throws at start.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BrowserWindow, type Rectangle, screen } from "electron";

export interface WindowFileFs {
  writeFileSync: typeof writeFileSync;
  renameSync: typeof renameSync;
  unlinkSync: typeof unlinkSync;
}

const DEFAULT_FS: WindowFileFs = { writeFileSync, renameSync, unlinkSync };

/** Replaces `window.json` atomically via a same-directory temp file so a failed write keeps the previous snapshot (#3937). */
function writeWindowFile(
  dataDir: string,
  payload: unknown,
  fsOps: WindowFileFs = DEFAULT_FS,
): void {
  const target = join(dataDir, FILE);
  const temp = join(dataDir, `${FILE}.${process.pid}.${randomUUID()}.tmp`);
  try {
    fsOps.writeFileSync(temp, JSON.stringify(payload));
    fsOps.renameSync(temp, target);
  } catch {
    try {
      fsOps.unlinkSync(temp);
    } catch {
      // Temp file may not have been created.
    }
    // Not worth failing over: windows keep the earlier snapshot or open at default size.
  }
}

const FILE = "window.json";
const VERSION = 2;
const SAVE_DELAY_MS = 500;
/** How much of a window's top edge must be on a display to open there: enough to grab it. */
const VISIBLE_PX = 64;
/** Offset applied when cascading a new window from the active one so they never stack exactly. */
const CASCADE_STEP_PX = 28;
const WINDOW_ID = /^[A-Za-z0-9_-]{1,64}$/;

interface SavedWindow {
  bounds: Rectangle;
  maximized: boolean;
}

export interface SavedWindowEntry {
  id: string;
  bounds: Rectangle | null;
  maximized: boolean;
}

interface SavedWindowFileV2 {
  version: 2;
  windows: SavedWindowEntry[];
}

export interface WindowPlace {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface SavedWindowPlace extends WindowPlace {
  id: string;
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isBounds = (value: unknown): value is Rectangle => {
  if (typeof value !== "object" || value === null) return false;
  const { x, y, width, height } = value as Partial<Rectangle>;
  return (
    isNumber(x) && isNumber(y) && isNumber(width) && isNumber(height) && width > 0 && height > 0
  );
};

const isWindowId = (value: unknown): value is string =>
  typeof value === "string" && WINDOW_ID.test(value);

/** Parses v1, v2, or unknown-version `window.json` payloads without ever throwing. */
export function parseWindowFile(raw: unknown): SavedWindowEntry[] | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if ("version" in record) {
    if (typeof record.version !== "number" || !Number.isInteger(record.version)) return null;
    if (!Array.isArray(record.windows)) return null;
    const seen = new Set<string>();
    const entries: SavedWindowEntry[] = [];
    for (const item of record.windows) {
      if (typeof item !== "object" || item === null) continue;
      const entry = item as Partial<SavedWindowEntry>;
      if (!isWindowId(entry.id) || seen.has(entry.id)) continue;
      const bounds = isBounds(entry.bounds) ? entry.bounds : null;
      // Never drop `main` when only its bounds are damaged while another entry is valid (#3937).
      if (!bounds && entry.id !== "main") continue;
      seen.add(entry.id);
      entries.push({
        id: entry.id,
        bounds: bounds
          ? {
              x: bounds.x,
              y: bounds.y,
              width: bounds.width,
              height: bounds.height,
            }
          : null,
        maximized: bounds !== null && entry.maximized === true,
      });
    }
    return entries.length > 0 ? entries : null;
  }
  if (!isBounds(record.bounds)) return null;
  return [
    {
      id: "main",
      bounds: {
        x: record.bounds.x,
        y: record.bounds.y,
        width: record.bounds.width,
        height: record.bounds.height,
      },
      maximized: record.maximized === true,
    },
  ];
}

function readEntries(dataDir: string): SavedWindowEntry[] | null {
  try {
    return parseWindowFile(JSON.parse(readFileSync(join(dataDir, FILE), "utf8")));
  } catch {
    return null;
  }
}

/** Whether a display shows enough of the window's top edge to grab it. */
function grabbable({ x, y, width }: Rectangle): boolean {
  return screen.getAllDisplays().some(({ workArea }) => {
    const across = Math.min(x + width, workArea.x + workArea.width) - Math.max(x, workArea.x);
    return across >= VISIBLE_PX && y >= workArea.y && y < workArea.y + workArea.height - VISIBLE_PX;
  });
}

function placeFromSaved(
  saved: { bounds: Rectangle | null; maximized: boolean },
  fallback: { width: number; height: number },
  minimum: { width: number; height: number },
): WindowPlace {
  if (!saved.bounds) return { ...fallback, maximized: false };
  const onScreen = grabbable(saved.bounds);
  const { workArea } = onScreen
    ? screen.getDisplayMatching(saved.bounds)
    : screen.getPrimaryDisplay();
  const width = Math.max(minimum.width, Math.min(saved.bounds.width, workArea.width));
  const height = Math.max(minimum.height, Math.min(saved.bounds.height, workArea.height));
  return {
    ...(onScreen ? { x: saved.bounds.x, y: saved.bounds.y } : {}),
    width,
    height,
    maximized: saved.maximized,
  };
}

/** Where the single main window opens (kept for single-window callers). */
export function windowPlace(
  dataDir: string,
  fallback: { width: number; height: number },
  minimum: { width: number; height: number },
): WindowPlace {
  const [first] = readEntries(dataDir) ?? [];
  if (!first) return { ...fallback, maximized: false };
  return placeFromSaved(first, fallback, minimum);
}

/**
 * Every window to open at startup (or the single last window on macOS reopen): v2 list, v1
 * upgraded as "main", or a single fresh "main" on missing/damaged/unreadable future files (#3937).
 */
export function savedWindows(
  dataDir: string,
  fallback: { width: number; height: number },
  minimum: { width: number; height: number },
): SavedWindowPlace[] {
  const entries = readEntries(dataDir);
  if (!entries || entries.length === 0) return [{ id: "main", ...fallback, maximized: false }];
  return entries.map((entry) => ({ id: entry.id, ...placeFromSaved(entry, fallback, minimum) }));
}

/**
 * Opens every window kept in `window.json`, flushing the file only once the last is tracked so
 * opening the first never overwrites the rest (#3937). Returns the first window (focused).
 */
export function openSavedWindows<W>(
  dataDir: string,
  fallback: { width: number; height: number },
  minimum: { width: number; height: number },
  open: (place: SavedWindowPlace, options: { save: boolean; focus: boolean }) => W,
): W {
  const [firstPlace, ...rest] = savedWindows(dataDir, fallback, minimum);
  const first = open(firstPlace ?? { id: "main", ...fallback, maximized: false }, {
    save: rest.length === 0,
    focus: true,
  });
  rest.forEach((place, index) => {
    open(place, { save: index === rest.length - 1, focus: false });
  });
  return first;
}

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

/** Where a New Window opens relative to the front window: never directly on top when room allows (#3937). */
export function cascadeWindowPlace(
  from: BrowserWindow | null,
  fallback: { width: number; height: number },
  minimum: { width: number; height: number },
): WindowPlace {
  if (!from || from.isDestroyed()) return { ...fallback, maximized: false };
  const ref = from.getNormalBounds();
  const { workArea } = screen.getDisplayMatching(ref);
  let width = Math.max(minimum.width, Math.min(ref.width, workArea.width));
  let height = Math.max(minimum.height, Math.min(ref.height, workArea.height));
  if (width > workArea.width - CASCADE_STEP_PX && height > workArea.height - CASCADE_STEP_PX) {
    width = Math.max(minimum.width, Math.min(width, workArea.width - CASCADE_STEP_PX));
    height = Math.max(minimum.height, Math.min(height, workArea.height - CASCADE_STEP_PX));
  }
  const maxX = Math.max(workArea.x, workArea.x + workArea.width - width);
  const maxY = Math.max(workArea.y, workArea.y + workArea.height - height);
  const stepAxis = (origin: number, min: number, max: number) => {
    if (max <= min) return min;
    const forward = Math.max(min, origin) + CASCADE_STEP_PX;
    if (forward <= max) return forward;
    const wrapped = Math.min(max, min + CASCADE_STEP_PX);
    if (wrapped !== origin) return wrapped;
    return Math.max(min, origin - CASCADE_STEP_PX);
  };
  let x = stepAxis(ref.x, workArea.x, maxX);
  let y = stepAxis(ref.y, workArea.y, maxY);
  if (x === ref.x && y === ref.y) {
    if (maxX > workArea.x) x = ref.x > workArea.x ? workArea.x : maxX;
    if (maxY > workArea.y) y = ref.y > workArea.y ? workArea.y : maxY;
  }
  return { x, y, width, height, maximized: false };
}

/** Saves a single window's size and place as it moves and resizes, and as it closes. */
export function keepWindowPlace(window: BrowserWindow, dataDir: string): void {
  let pending = false;
  let saveAt: number | undefined;
  const save = () => {
    if (window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return;
    const saved: SavedWindow = {
      bounds: window.getNormalBounds(),
      maximized: window.isMaximized(),
    };
    writeWindowFile(dataDir, saved);
  };
  const saveWhenQuiet = () => {
    pending = false;
    if (saveAt === undefined) return;
    const remaining = saveAt - performance.now();
    if (remaining > 0) {
      schedule(remaining);
      return;
    }
    saveAt = undefined;
    save();
  };
  const schedule = (delay: number) => {
    if (pending) return;
    pending = true;
    setTimeout(saveWhenQuiet, delay);
  };
  const saveSoon = () => {
    // A native resize can reenter Node's timer dispatch before its callback runs (#1244).
    // Move the deadline without clearing the callback Node is about to invoke.
    saveAt = performance.now() + SAVE_DELAY_MS;
    schedule(SAVE_DELAY_MS);
  };
  for (const event of ["resize", "move", "maximize", "unmaximize"] as const) {
    window.on(event as "resize", saveSoon);
  }
  window.on("close", () => {
    saveAt = undefined;
    save();
  });
}

/**
 * Multi-window place store (window.json v2, #3937): keeps every open window's bounds and id,
 * drops a closed window while another stays open, keeps the last-closed window so reopening
 * restores its tabs, and keeps every open window across an app quit.
 */
export function createWindowStore(dataDir: string, fsOps: WindowFileFs = DEFAULT_FS) {
  const open = new Map<string, { window: BrowserWindow; last: SavedWindowEntry }>();
  let quitting = false;
  let pending = false;
  let saveAt: number | undefined;

  const refresh = (entry: { window: BrowserWindow; last: SavedWindowEntry }) => {
    const { window } = entry;
    if (window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return;
    entry.last = {
      id: entry.last.id,
      bounds: window.getNormalBounds(),
      maximized: window.isMaximized(),
    };
  };

  const writeEntries = (windows: SavedWindowEntry[]) => {
    if (windows.length === 0) return;
    const payload: SavedWindowFileV2 = { version: VERSION, windows };
    writeWindowFile(dataDir, payload, fsOps);
  };

  const flushOpen = () => {
    if (open.size === 0) return;
    const list: SavedWindowEntry[] = [];
    for (const entry of open.values()) {
      refresh(entry);
      list.push(entry.last);
    }
    writeEntries(list);
  };

  const saveWhenQuiet = () => {
    pending = false;
    if (saveAt === undefined) return;
    const remaining = saveAt - performance.now();
    if (remaining > 0) {
      schedule(remaining);
      return;
    }
    saveAt = undefined;
    if (!quitting) flushOpen();
  };

  const schedule = (delay: number) => {
    if (pending) return;
    pending = true;
    setTimeout(saveWhenQuiet, delay);
  };

  const saveSoon = () => {
    // Re-entrant timer safety (#1244): move deadline without clearing an active timeout.
    saveAt = performance.now() + SAVE_DELAY_MS;
    schedule(SAVE_DELAY_MS);
  };

  const markQuitting = (): void => {
    if (quitting) return;
    quitting = true;
    saveAt = undefined;
    flushOpen();
  };

  return {
    /** Called once quit is confirmed (not prevented): preserves every currently open window. */
    markQuitting,

    /** Registers an app window; invokes `onClosed` after close with whether its layout is kept. */
    track(
      id: string,
      window: BrowserWindow,
      initial: WindowPlace,
      onClosed?: (info: { keptLayout: boolean }) => void,
      options?: { save?: boolean },
    ): void {
      const entry = {
        window,
        last: {
          id,
          bounds: {
            x: initial.x ?? 0,
            y: initial.y ?? 0,
            width: initial.width,
            height: initial.height,
          },
          maximized: initial.maximized,
        },
      };
      open.set(id, entry);
      if (!quitting && options?.save !== false) flushOpen();

      for (const event of ["resize", "move", "maximize", "unmaximize"] as const) {
        window.on(event as "resize", saveSoon);
      }
      // Keep the window the User last focused first in window.json so restart focuses it first (#3937).
      window.on("focus", () => {
        const current = open.get(id);
        if (!current || current.window !== window || quitting) return;
        const firstKey = open.keys().next().value;
        if (firstKey === id) return;
        const reordered = new Map([[id, current]]);
        for (const [key, value] of open) {
          if (key !== id) reordered.set(key, value);
        }
        open.clear();
        for (const [key, value] of reordered) open.set(key, value);
        saveSoon();
      });
      // On Windows shutdown/sign-out Electron fires no `before-quit`; preserve every open window first.
      window.on("session-end", markQuitting);
      window.on("close", () => {
        refresh(entry);
      });
      window.on("closed", () => {
        const current = open.get(id);
        if (current?.window === window) open.delete(id);
        if (quitting) {
          onClosed?.({ keptLayout: true });
          return;
        }
        saveAt = undefined;
        if (open.size > 0) {
          flushOpen();
          onClosed?.({ keptLayout: false });
        } else {
          writeEntries([entry.last]);
          onClosed?.({ keptLayout: true });
        }
      });
    },
  };
}

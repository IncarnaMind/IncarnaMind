import { type ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserWindow, Rectangle } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showPreparedWindow } from "../../src/main/windowShow";
import {
  cascadeWindowPlace,
  createWindowStore,
  openSavedWindows,
  parseWindowFile,
  savedWindows,
} from "../../src/main/windowState";

const mockScreen = vi.hoisted(() => ({
  displays: [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
  getAllDisplays() {
    return this.displays;
  },
  getPrimaryDisplay() {
    return this.displays[0];
  },
  getDisplayMatching(rect: Rectangle) {
    return (
      this.displays.find(
        ({ workArea }) =>
          rect.x < workArea.x + workArea.width &&
          rect.x + rect.width > workArea.x &&
          rect.y < workArea.y + workArea.height &&
          rect.y + rect.height > workArea.y,
      ) ?? this.displays[0]
    );
  },
}));

vi.mock("electron", () => ({ screen: mockScreen }));

const CHILD = fileURLToPath(new URL("../helpers/windowStateChild.mjs", import.meta.url));
const SOURCE = fileURLToPath(new URL("../../src/main/windowState.ts", import.meta.url));
const LATEST = { x: 100, y: 120, width: 1440, height: 660 };
class Window extends EventEmitter {
  bounds: Rectangle = { x: 0, y: 0, width: 1280, height: 800 };
  destroyed = false;
  minimized = false;
  fullScreen = false;
  reads = 0;
  isDestroyed() {
    return this.destroyed;
  }
  isMinimized() {
    return this.minimized;
  }
  isFullScreen() {
    return this.fullScreen;
  }
  isMaximized() {
    return false;
  }
  getNormalBounds() {
    this.reads++;
    return { ...this.bounds };
  }
  electronWindow(): BrowserWindow {
    return this as unknown as BrowserWindow;
  }
}

let folder: string;
let dataDir: string;
let home: string;
const children = new Set<ChildProcess>();
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "incarnamind-window-state-"));
  dataDir = join(folder, "data");
  home = join(folder, "home");
  await mkdir(dataDir);
  await mkdir(home);
});
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(
    [...children].map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) return resolve();
          child.once("close", () => resolve());
          child.kill("SIGKILL");
        }),
    ),
  );
  children.clear();
  await rm(folder, { recursive: true, force: true });
});

function runChild(mode: "resize" | "close") {
  // A child contains the real Node dispatch failure that fake timers cannot reproduce (#1244).
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      USERPROFILE: home,
      TMPDIR: home,
      TMP: home,
      TEMP: home,
      XDG_CONFIG_HOME: home,
      XDG_CACHE_HOME: home,
      XDG_DATA_HOME: home,
      APPDATA: home,
      LOCALAPPDATA: home,
    };
    for (const name of ["SystemRoot", "WINDIR"]) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", CHILD, SOURCE, mode, dataDir],
      {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    children.add(child);
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) => {
      children.delete(child);
      resolve({ code, stdout, stderr });
    });
  });
}

function saved(): unknown {
  return JSON.parse(readFileSync(join(dataDir, "window.json"), "utf8"));
}
function fakeTimers() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
}

function savedV2(bounds: Rectangle, maximized = false) {
  return { version: 2, windows: [{ id: "main", bounds, maximized }] };
}
function trackUnsaved(window: Window) {
  const store = createWindowStore(dataDir);
  store.track("main", window.electronWindow(), { ...window.bounds, maximized: false }, undefined, {
    save: false,
  });
  return store;
}

describe("the window's saved place", () => {
  for (const mode of ["resize", "close"] as const) {
    it(`keeps the latest bounds without a timer error when ${mode} arrives just before its save callback`, async () => {
      const result = await runChild(mode);
      expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0);
      const report: unknown = JSON.parse(result.stdout);
      expect(report).toMatchObject({
        mode,
        interrupted: true,
        errors: [],
        boundsReads: 1,
        saved: savedV2(LATEST),
      });
    });
  }

  it("saves the latest bounds after a burst of moves and resizes", () => {
    fakeTimers();
    const window = new Window();
    trackUnsaved(window);
    window.emit("resize");
    vi.advanceTimersByTime(400);
    window.bounds = { ...LATEST };
    window.emit("move");
    window.emit("resize");
    expect(existsSync(join(dataDir, "window.json"))).toBe(false);
    vi.advanceTimersByTime(100);
    expect(existsSync(join(dataDir, "window.json"))).toBe(false);
    vi.runAllTimers();
    expect(saved()).toEqual(savedV2(LATEST));
    expect(window.reads).toBe(1);
  });

  it("refreshes on close, still saves after a cancelled close, and writes at closed with the queued callback harmless", () => {
    fakeTimers();
    const window = new Window();
    trackUnsaved(window);
    window.emit("resize");
    window.emit("close");
    expect(existsSync(join(dataDir, "window.json"))).toBe(false);
    expect(window.reads).toBe(1);
    window.bounds = { ...LATEST };
    window.emit("resize");
    vi.runAllTimers();
    expect(saved()).toEqual(savedV2(LATEST));
    expect(window.reads).toBe(2);
    const finalBounds = { x: 200, y: 220, width: 1360, height: 740 };
    window.bounds = { ...finalBounds };
    window.emit("resize");
    window.emit("close");
    expect(saved()).toEqual(savedV2(LATEST));
    window.emit("closed");
    expect(saved()).toEqual(savedV2(finalBounds));
    vi.runAllTimers();
    expect(window.reads).toBe(3);
  });

  it("keeps a resize that reenters while reading the window's bounds", () => {
    fakeTimers();
    const window = new Window();
    const read = window.getNormalBounds.bind(window);
    vi.spyOn(window, "getNormalBounds").mockImplementationOnce(() => {
      const before = read();
      window.bounds = { ...LATEST };
      window.emit("resize");
      return before;
    });
    trackUnsaved(window);
    window.emit("resize");
    vi.runAllTimers();
    expect(saved()).toEqual(savedV2(LATEST));
    expect(window.reads).toBe(2);
  });

  for (const state of ["destroyed", "minimized", "fullScreen"] as const) {
    it(`keeps the last useful place when the window is ${state}`, () => {
      fakeTimers();
      const window = new Window();
      trackUnsaved(window);
      window.emit("resize");
      vi.runAllTimers();
      const previous = saved();
      window[state] = true;
      window.bounds = { ...LATEST };
      window.emit("resize");
      vi.runAllTimers();
      expect(saved()).toEqual(previous);
      expect(window.reads).toBe(1);
    });
  }
});

describe("multi-window window.json v2 (#3937)", () => {
  const FALLBACK = { width: 1280, height: 800 };
  const MIN = { width: 900, height: 560 };

  beforeEach(() => {
    mockScreen.displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }];
  });

  // protects=the first window fits a small laptop's screen; fails_when=it opens at its usual size
  // past the taskbar; no_claim=what the system itself does with a window that is too large.
  it("opens a window with no place of its own no larger than the screen's free part", () => {
    mockScreen.displays = [{ workArea: { x: 0, y: 0, width: 1093, height: 566 } }];
    const fits = { width: 1093, height: 566, maximized: false };
    expect(savedWindows(dataDir, FALLBACK, MIN)).toEqual([{ id: "main", ...fits }]);
    expect(cascadeWindowPlace(null, FALLBACK, MIN)).toEqual(fits);
    mockScreen.displays = [{ workArea: { x: 0, y: 0, width: 911, height: 480 } }];
    expect(savedWindows(dataDir, FALLBACK, MIN)).toEqual([
      { id: "main", width: 911, height: 480, maximized: false },
    ]);
  });

  // protects=a window put back from last time is whole on a smaller screen; fails_when=its foot or
  // its right edge is past the screen; no_claim=several screens of different scale.
  it("puts a window back whole on the screen it opens on, whatever that screen was before", () => {
    writeFileSync(
      join(dataDir, "window.json"),
      JSON.stringify({ bounds: { x: 700, y: 300, width: 1200, height: 750 }, maximized: false }),
    );
    mockScreen.displays = [{ workArea: { x: 0, y: 0, width: 1280, height: 688 } }];
    expect(savedWindows(dataDir, FALLBACK, MIN)).toEqual([
      { id: "main", x: 80, y: 0, width: 1200, height: 688, maximized: false },
    ]);
  });

  it("upgrades an old v1 window.json as main without losing bounds or throwing", () => {
    writeFileSync(
      join(dataDir, "window.json"),
      JSON.stringify({ bounds: { x: 80, y: 90, width: 1200, height: 750 }, maximized: false }),
    );
    expect(savedWindows(dataDir, FALLBACK, MIN)).toEqual([
      { id: "main", x: 80, y: 90, width: 1200, height: 750, maximized: false },
    ]);
  });

  it("never throws or loses main on damaged, empty, or newer-version window.json files", () => {
    for (const content of [
      "{not valid json",
      "null",
      "[]",
      JSON.stringify({ version: 2, windows: [] }),
      JSON.stringify({ version: 2, windows: [{ id: "../bad", bounds: LATEST, maximized: false }] }),
      JSON.stringify({ version: 99, futureFormat: { something: true } }),
    ]) {
      writeFileSync(join(dataDir, "window.json"), content);
      expect(savedWindows(dataDir, FALLBACK, MIN)).toEqual([
        { id: "main", ...FALLBACK, maximized: false },
      ]);
    }
    // A newer version that still carries a valid windows array is read safely.
    expect(
      parseWindowFile({
        version: 3,
        windows: [{ id: "main", bounds: LATEST, maximized: false }],
      }),
    ).toEqual([{ id: "main", bounds: LATEST, maximized: false }]);

    // Damaged bounds on main alone never drops main when another window's bounds are valid.
    writeFileSync(
      join(dataDir, "window.json"),
      JSON.stringify({
        version: 2,
        windows: [
          { id: "main", bounds: "corrupt", maximized: false },
          { id: "win-2", bounds: { x: 100, y: 120, width: 1100, height: 740 }, maximized: false },
        ],
      }),
    );
    expect(savedWindows(dataDir, FALLBACK, MIN)).toEqual([
      { id: "main", ...FALLBACK, maximized: false },
      { id: "win-2", x: 100, y: 120, width: 1100, height: 740, maximized: false },
    ]);
  });

  it("restores each window on its own display when still connected, and re-centres an unplugged display", () => {
    mockScreen.displays = [
      { workArea: { x: 0, y: 0, width: 1920, height: 1080 } },
      { workArea: { x: 1920, y: 0, width: 1440, height: 900 } },
    ];
    writeFileSync(
      join(dataDir, "window.json"),
      JSON.stringify({
        version: 2,
        windows: [
          { id: "main", bounds: { x: 50, y: 50, width: 1200, height: 800 }, maximized: false },
          { id: "win-2", bounds: { x: 2000, y: 60, width: 1100, height: 760 }, maximized: false },
        ],
      }),
    );
    expect(savedWindows(dataDir, FALLBACK, MIN)).toEqual([
      { id: "main", x: 50, y: 50, width: 1200, height: 800, maximized: false },
      { id: "win-2", x: 2000, y: 60, width: 1100, height: 760, maximized: false },
    ]);

    // Second screen unplugged: win-2 drops off-screen x/y and opens centred on primary.
    mockScreen.displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }];
    expect(savedWindows(dataDir, FALLBACK, MIN)).toEqual([
      { id: "main", x: 50, y: 50, width: 1200, height: 800, maximized: false },
      { id: "win-2", width: 1100, height: 760, maximized: false },
    ]);
  });

  it("cascades a new window away from the front window inside the display work area", () => {
    const first = new Window();
    first.bounds = { x: 100, y: 100, width: 1280, height: 800 };
    const place = cascadeWindowPlace(first.electronWindow(), FALLBACK, MIN);
    expect(place.x).toBe(128);
    expect(place.y).toBe(128);
    expect(place.width).toBe(1280);
    expect(place.height).toBe(800);
    expect(place.x !== first.bounds.x || place.y !== first.bounds.y).toBe(true);

    // Near bottom-right corner: wraps inside workArea without stacking on first.
    first.bounds = { x: 640, y: 280, width: 1280, height: 800 };
    const wrapped = cascadeWindowPlace(first.electronWindow(), FALLBACK, MIN);
    expect(wrapped.x).toBeGreaterThanOrEqual(0);
    expect((wrapped.x ?? 0) + wrapped.width).toBeLessThanOrEqual(1920);
    expect(wrapped.y).toBeGreaterThanOrEqual(0);
    expect((wrapped.y ?? 0) + wrapped.height).toBeLessThanOrEqual(1080);
    expect(wrapped.x !== first.bounds.x || wrapped.y !== first.bounds.y).toBe(true);

    // Small screen where the front window fills the entire workArea: still cascades visibly.
    mockScreen.displays = [{ workArea: { x: 0, y: 0, width: 1024, height: 728 } }];
    first.bounds = { x: 0, y: 0, width: 1024, height: 728 };
    const tight = cascadeWindowPlace(first.electronWindow(), FALLBACK, MIN);
    expect(tight.x).toBe(28);
    expect(tight.y).toBe(28);
    expect(tight.width).toBeGreaterThanOrEqual(MIN.width);
    expect(tight.height).toBeGreaterThanOrEqual(MIN.height);
    expect((tight.x ?? 0) + tight.width).toBeLessThanOrEqual(1024);
    expect((tight.y ?? 0) + tight.height).toBeLessThanOrEqual(728);

    // Source window with off-screen negative origin still cascades inside workArea.
    mockScreen.displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }];
    first.bounds = { x: -40, y: -80, width: 1280, height: 800 };
    const clamped = cascadeWindowPlace(first.electronWindow(), FALLBACK, MIN);
    expect(clamped.x).toBeGreaterThanOrEqual(0);
    expect(clamped.y).toBeGreaterThanOrEqual(0);
  });

  it("drops A's layout when closing A while B stays open, then keeps B when B closes last", () => {
    const store = createWindowStore(dataDir);
    const winA = new Window();
    winA.bounds = { x: 40, y: 40, width: 1200, height: 760 };
    const winB = new Window();
    winB.bounds = { x: 200, y: 120, width: 1100, height: 720 };
    const closedEvents: Array<{ id: string; keptLayout: boolean }> = [];

    store.track("main", winA.electronWindow(), { ...winA.bounds, maximized: false }, (info) =>
      closedEvents.push({ id: "main", ...info }),
    );
    store.track("win-b", winB.electronWindow(), { ...winB.bounds, maximized: false }, (info) =>
      closedEvents.push({ id: "win-b", ...info }),
    );
    expect(savedWindows(dataDir, FALLBACK, MIN).map((each) => each.id)).toEqual(["main", "win-b"]);

    // Close A while B is still open: A's layout is dropped, window.json has [B].
    winA.emit("close");
    winA.emit("closed");
    expect(closedEvents).toEqual([{ id: "main", keptLayout: false }]);
    expect(savedWindows(dataDir, FALLBACK, MIN).map((each) => each.id)).toEqual(["win-b"]);

    // Close B (last window): B's layout is kept, window.json keeps [B] so reopen brings back B.
    winB.bounds = { x: 240, y: 150, width: 1120, height: 740 };
    winB.emit("close");
    winB.emit("closed");
    expect(closedEvents).toEqual([
      { id: "main", keptLayout: false },
      { id: "win-b", keptLayout: true },
    ]);
    expect(savedWindows(dataDir, FALLBACK, MIN)).toEqual([
      { id: "win-b", x: 240, y: 150, width: 1120, height: 740, maximized: false },
    ]);
  });

  it("preserves both open windows and their layouts across quit", () => {
    const store = createWindowStore(dataDir);
    const winA = new Window();
    winA.bounds = { x: 40, y: 40, width: 1200, height: 760 };
    const winB = new Window();
    winB.bounds = { x: 200, y: 120, width: 1100, height: 720 };
    const closedEvents: Array<{ id: string; keptLayout: boolean }> = [];

    store.track("main", winA.electronWindow(), { ...winA.bounds, maximized: false }, (info) =>
      closedEvents.push({ id: "main", ...info }),
    );
    store.track("win-b", winB.electronWindow(), { ...winB.bounds, maximized: false }, (info) =>
      closedEvents.push({ id: "win-b", ...info }),
    );

    store.markQuitting();
    winA.emit("close");
    winA.emit("closed");
    winB.emit("close");
    winB.emit("closed");

    expect(closedEvents).toEqual([
      { id: "main", keptLayout: true },
      { id: "win-b", keptLayout: true },
    ]);
    expect(savedWindows(dataDir, FALLBACK, MIN)).toEqual([
      { id: "main", x: 40, y: 40, width: 1200, height: 760, maximized: false },
      { id: "win-b", x: 200, y: 120, width: 1100, height: 720, maximized: false },
    ]);
  });

  // protects=Windows session-end (shutdown/sign-out, no before-quit) and update restarts that close windows before before-quit preserve every open window and layout (#3937); fails_when=closing the first window drops its layout or a second markQuitting overwrites window.json with fewer windows
  it("preserves both open windows across Windows session-end and update quitAndInstall without before-quit", () => {
    const store = createWindowStore(dataDir);
    const winA = new Window();
    winA.bounds = { x: 40, y: 40, width: 1200, height: 760 };
    const winB = new Window();
    winB.bounds = { x: 200, y: 120, width: 1100, height: 720 };
    const closedEvents: Array<{ id: string; keptLayout: boolean }> = [];

    store.track("main", winA.electronWindow(), { ...winA.bounds, maximized: false }, (info) =>
      closedEvents.push({ id: "main", ...info }),
    );
    store.track("win-b", winB.electronWindow(), { ...winB.bounds, maximized: false }, (info) =>
      closedEvents.push({ id: "win-b", ...info }),
    );

    // Windows session-end fires on a window with no Electron before-quit event.
    winA.emit("session-end");
    winA.emit("close");
    winA.emit("closed");
    // A late markQuitting (e.g. before-quit firing after quitAndInstall closed winA) must not overwrite [main, win-b] with [win-b].
    store.markQuitting();
    winB.emit("close");
    winB.emit("closed");

    expect(closedEvents).toEqual([
      { id: "main", keptLayout: true },
      { id: "win-b", keptLayout: true },
    ]);
    expect(savedWindows(dataDir, FALLBACK, MIN).map((each) => each.id)).toEqual(["main", "win-b"]);
  });

  // protects=reopening from 0 windows after open-at-login opens every saved window without overwriting window.json on the first (#3937); fails_when=only the first window reopens or tracking the first window drops the rest from window.json
  it("reopens every saved window from 0 windows without dropping the rest", () => {
    writeFileSync(
      join(dataDir, "window.json"),
      JSON.stringify({
        version: 2,
        windows: [
          { id: "main", bounds: { x: 40, y: 40, width: 1200, height: 760 }, maximized: false },
          { id: "win-2", bounds: { x: 200, y: 120, width: 1100, height: 720 }, maximized: false },
        ],
      }),
    );
    const store = createWindowStore(dataDir);
    const opened: Array<{ id: string; save: boolean; focus: boolean }> = [];
    const first = openSavedWindows(dataDir, FALLBACK, MIN, (place, options) => {
      opened.push({ id: place.id, ...options });
      const win = new Window();
      win.bounds = {
        x: place.x ?? 0,
        y: place.y ?? 0,
        width: place.width,
        height: place.height,
      };
      store.track(place.id, win.electronWindow(), place, undefined, { save: options.save });
      return place.id;
    });

    expect(first).toBe("main");
    expect(opened).toEqual([
      { id: "main", save: false, focus: true },
      { id: "win-2", save: true, focus: false },
    ]);
    expect(savedWindows(dataDir, FALLBACK, MIN).map((each) => each.id)).toEqual(["main", "win-2"]);
  });

  // protects=writing window.json via a temp file + rename leaves the last valid snapshot intact when writing or renaming fails (#3937); fails_when=a failed write truncates window.json or leaves stray temp files behind
  it("keeps the earlier window.json whole when a later write or rename fails", () => {
    let failWrite = false;
    let failRename = false;
    const store = createWindowStore(dataDir, {
      writeFileSync(path, data) {
        if (failWrite) {
          // Simulate a truncated partial write to the temp file before throwing.
          writeFileSync(path, '{"version":2,"windows":[');
          throw new Error("ENOSPC");
        }
        writeFileSync(path, data);
      },
      renameSync(from, to) {
        if (failRename) throw new Error("EPERM");
        renameSync(from, to);
      },
      unlinkSync,
    });
    const winA = new Window();
    winA.bounds = { x: 40, y: 40, width: 1200, height: 760 };
    const winB = new Window();
    winB.bounds = { x: 200, y: 120, width: 1100, height: 720 };
    store.track("main", winA.electronWindow(), { ...winA.bounds, maximized: false });
    store.track("win-b", winB.electronWindow(), { ...winB.bounds, maximized: false });
    const goodSnapshot = readFileSync(join(dataDir, "window.json"), "utf8");
    expect(savedWindows(dataDir, FALLBACK, MIN).map((each) => each.id)).toEqual(["main", "win-b"]);

    // Partial write failure leaves window.json untouched and cleans up the temp file.
    failWrite = true;
    store.markQuitting();
    expect(readFileSync(join(dataDir, "window.json"), "utf8")).toBe(goodSnapshot);
    expect(readdirSync(dataDir)).toEqual(["window.json"]);

    // Rename failure also leaves window.json untouched and cleans up the temp file.
    failWrite = false;
    failRename = true;
    const store2 = createWindowStore(dataDir, {
      writeFileSync,
      renameSync() {
        throw new Error("EPERM");
      },
      unlinkSync,
    });
    store2.track("win-c", winB.electronWindow(), { ...winB.bounds, maximized: false });
    expect(readFileSync(join(dataDir, "window.json"), "utf8")).toBe(goodSnapshot);
    expect(readdirSync(dataDir)).toEqual(["window.json"]);
  });

  // protects=restart restores the window the User last focused first, and later restored windows open via showInactive without taking focus or changing MRU/menu order (#3937); fails_when=main always steals front from the last-used window or a background restored window calls show()/onFocused()
  it("restores the last-used window first and opens non-front restored windows without taking focus or changing MRU", () => {
    const store = createWindowStore(dataDir);
    const winA = new Window();
    winA.bounds = { x: 40, y: 40, width: 1200, height: 760 };
    const winB = new Window();
    winB.bounds = { x: 200, y: 120, width: 1100, height: 720 };
    store.track("main", winA.electronWindow(), { ...winA.bounds, maximized: false });
    store.track("win-b", winB.electronWindow(), { ...winB.bounds, maximized: false });

    // User last used win-b, then quit.
    winB.emit("focus");
    store.markQuitting();
    expect(savedWindows(dataDir, FALLBACK, MIN).map((each) => each.id)).toEqual(["win-b", "main"]);

    // Reopen: win-b is opened with focus:true, main with focus:false; even when main finishes loading after win-b, main opens inactive without touching MRU or menu focus.
    const calls: string[] = [];
    const mru: string[] = [];
    let menuWindow = "";
    openSavedWindows(dataDir, FALLBACK, MIN, (place, options) => {
      if (options.focus) mru.unshift(place.id);
      else mru.push(place.id);
      return { place, options };
    });
    expect(mru).toEqual(["win-b", "main"]);

    const makeMockWin = (id: string) => ({
      show: () => calls.push(`${id}:show`),
      showInactive: () => calls.push(`${id}:showInactive`),
      focus: () => calls.push(`${id}:focus`),
      maximize: () => calls.push(`${id}:maximize`),
    });

    // Front window (win-b) finishes loading first.
    showPreparedWindow(makeMockWin("win-b"), {
      maximized: false,
      focus: true,
      stealAppFocus: true,
      onFocused: () => {
        mru.splice(mru.indexOf("win-b"), 1);
        mru.unshift("win-b");
        menuWindow = "win-b";
      },
      stealFocus: () => calls.push("app:focus"),
    });
    // Background restored window (main) finishes loading AFTER win-b.
    showPreparedWindow(makeMockWin("main"), {
      maximized: false,
      focus: false,
      stealAppFocus: false,
      onFocused: () => {
        mru.splice(mru.indexOf("main"), 1);
        mru.unshift("main");
        menuWindow = "main";
      },
      stealFocus: () => calls.push("app:focus"),
    });

    expect(calls).toEqual(["win-b:show", "win-b:focus", "app:focus", "main:showInactive"]);
    expect(mru).toEqual(["win-b", "main"]);
    expect(menuWindow).toBe("win-b");
  });

  it("shows via showInactive without taking focus when noFocus is enabled", () => {
    const calls: string[] = [];
    const win = {
      show: () => calls.push("show"),
      showInactive: () => calls.push("showInactive"),
      focus: () => calls.push("focus"),
      maximize: () => calls.push("maximize"),
    };
    showPreparedWindow(win, {
      maximized: false,
      focus: true,
      stealAppFocus: true,
      noFocus: true,
      onFocused: () => calls.push("onFocused"),
      stealFocus: () => calls.push("stealFocus"),
    });
    expect(calls).toEqual(["showInactive", "onFocused"]);
  });

  it.each([
    ["active throughout", true, true, false, false],
    ["switched away", true, false, false, true],
    ["asked from outside", false, false, false, false],
    ["asked from outside then active", false, true, false, false],
    ["no focus", true, false, true, true],
  ])("respects the app's focus for %s", (_name, wasActive, activeNow, noFocus, inactive) => {
    for (const maximized of [false, true]) {
      const calls: string[] = [];
      const win = {
        show: () => calls.push("show"),
        showInactive: () => calls.push("showInactive"),
        focus: () => calls.push("focus"),
        maximize: () => calls.push("maximize"),
      };
      const options = {
        maximized,
        focus: true,
        stealAppFocus: true,
        noFocus,
        lostAppFocus: wasActive && !activeNow,
        onFocused: () => calls.push("onFocused"),
        stealFocus: () => calls.push("stealFocus"),
      };
      showPreparedWindow(win, options);
      expect(calls.includes("showInactive")).toBe(inactive);
      expect(calls.includes("show")).toBe(!inactive);
      expect(calls.includes("stealFocus")).toBe(!inactive);
      expect(calls.includes("focus")).toBe(!inactive);
      expect(calls.includes("maximize")).toBe(maximized);
      expect(calls.includes("onFocused")).toBe(!inactive || noFocus);
    }
  });
});

/**
 * Help during a call, on the desktop: the floating panel and the help
 * buttons' global shortcuts.
 *
 * The panel is a small window above the meeting app, full screen included,
 * that never takes the focus from it by itself: a non-activating panel on macOS, a
 * window that can't be focused elsewhere. Only its field takes the keyboard, while
 * the User writes a quick note or a question in it (#2925): its page asks, on a click
 * there, ⌃⌥N or ⌘K's Quick note and Ask about this call, and gives it back on Esc or
 * collapse. It appears when a Meeting starts
 * recording, if Settings › Meetings says so, and goes when it stops; the
 * User can close it until the next meeting. It is kept out of the User's
 * own screen share where the system honours content protection (macOS,
 * Windows 10 2004 and later).
 *
 * The shortcuts are held only while a Meeting records: never while it is paused
 * or after it stops, so other apps get their keys back. With a main window in
 * front they are held too, bar those the User set to a key the window binds
 * itself (`windowKeys`), which would take that keystroke from the window. A
 * button's press goes to the panel, or, with none shown, to the app's window,
 * which asks there; Call help's shows or hides the panel, and Pause my mic's
 * pauses or resumes the Meeting's microphone.
 */

import { join } from "node:path";
import {
  app,
  BrowserWindow,
  globalShortcut,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  screen,
} from "electron";
import type { Core, Logger } from "../../core";
import type { Meeting, Settings } from "../../core/api";
import { isRecord } from "../../core/errors";
import { FILES_CHANNELS } from "../../shared/bridge";
import { keysForm } from "../../shared/keyForms";
import { type HelpShortcut, helpKeysOf, helpShortcutsOn } from "../../shared/meetingHelp";
import {
  type FieldMode,
  type HeldKeys,
  MEETING_PANEL_ARGUMENT,
  MEETING_PANEL_CHANNELS,
  type PanelState,
} from "../../shared/meetingPanel";
import { themeWindow, windowColour } from "../appearance";
import { handle } from "../ipc";
import { markWindowRole } from "../windowRoles";
import { fitPanelWindow, initialPanelBounds, type PanelSize, parsePanelSize } from "./panelBounds";

/** The panel's width before its page says its size, and its distance from the screen's top right corner. */
const FIRST_WIDTH = 408;
const FIRST_HEIGHT = 320;
const MARGIN = 24;

export interface MeetingPanelOptions {
  rendererUrl: string | undefined;
  /** The app's windows, where a press goes when no panel is shown. */
  appWindows(): BrowserWindow[];
  /** Whether a call comes from IncarnaMind's own page. */
  trusted(event: IpcMainInvokeEvent | IpcMainEvent): boolean;
  /** Whether the app is quitting: its Meeting still records then, but no panel opens. */
  quitting(): boolean;
  /** On macOS the shortcuts have ⌃⌥ defaults; elsewhere none is held until the User sets one. */
  mac: boolean;
  /** On Linux the panel has no field for quick notes, so no ⌃⌥N (`helpShortcutsOn`); this system's by default. */
  linux?: boolean;
  log: Logger;
  /** A test build lets the smoke tests press a shortcut, which no test can send the system. */
  testHooks: boolean;
  /** Test-only (`INCARNAMIND_TEST_NO_FOCUS=1`): show windows without taking focus. */
  noFocus?: boolean;
}

export function serveMeetingPanel(core: Core, options: MeetingPanelOptions): void {
  const { mac } = options;
  const shortcuts = helpShortcutsOn(options.linux ?? process.platform === "linux");
  let meetings: Meeting[] = [];
  let settings: Settings | null = null;
  let panel: BrowserWindow | null = null;
  /**
   * The User showed or hid the panel for this Meeting: that holds until it ends, whatever
   * Settings › Meetings says.
   */
  let choice: { meetingId: string; shown: boolean } | null = null;
  /** The panel's top right corner where the User left it, for the next one this session. */
  let corner: { right: number; top: number } | null = null;
  let lastCssSize: PanelSize | null = null;
  const held = new Map<HelpShortcut, string>();
  /**
   * Keys the window binds itself, as the window last said. Over a main window (a Mind, Library or
   * Settings) a meeting key that is one of them is dropped, since the User is typing there (a key
   * set to Ctrl+Shift+9 would stop the notes making a checklist). Every other key stays held:
   * taking notes in the meeting's Mind is when Pause my mic is most wanted. The panel is the
   * meeting's own surface and never takes the focus from the call, so pointing at it keeps them
   * all held. A test build starts with another app in front, as a call is.
   */
  let windowKeys: ReadonlySet<string> = new Set();
  let frontOverride: boolean | null = options.testHooks ? false : null;
  const mainFocused = () =>
    frontOverride ??
    options.appWindows().some((window) => !window.isDestroyed() && window.isFocused());
  const keysWanted = () => liveMeeting()?.status === "recording";
  const takenByWindow = (keys: string) => mainFocused() && windowKeys.has(keysForm(keys, mac));
  /**
   * Keys the system refused while recording: not asked for again, nor logged, on every Meeting
   * update, until those keys or the recording change.
   */
  const refused = new Map<HelpShortcut, string>();

  // A voice memo has no call to help with (#1568).
  const liveMeeting = () =>
    meetings.find(
      (meeting) =>
        meeting.kind === "meeting" &&
        (meeting.status === "recording" || meeting.status === "paused"),
    );

  const heldKeys = (): HeldKeys => Object.fromEntries(held);

  /** What the panel's page last said of itself; reset when a panel opens. */
  let reported = { folded: false, pinned: false };
  /** The page has said its state, so its listeners are in place; reset when a panel opens. */
  let pageReady = false;
  /** ⌃⌥N or ⌘K asked for the field, in that mode, while the panel was still opening. */
  let fieldWaiting: FieldMode | null = null;
  const panelState = (): PanelState => ({ shown: !!panel, ...reported });
  const tellShown = () => {
    for (const window of options.appWindows()) {
      if (!window.isDestroyed()) window.webContents.send(FILES_CHANNELS.meetingPanel, panelState());
    }
  };

  function choose(shown: boolean): void {
    const meeting = liveMeeting();
    if (!meeting) return;
    choice = { meetingId: meeting.id, shown };
    sync();
  }

  function toggleMicrophone(): void {
    const meeting = liveMeeting();
    if (!meeting) return;
    core
      .setMeetingMicrophone({
        meetingId: meeting.id,
        paused: meeting.microphonePausedAtMs === null,
      })
      .catch((error: unknown) =>
        options.log.error("meeting.microphoneFailed", {
          message: error instanceof Error ? error.message : String(error),
        }),
      );
  }

  /**
   * Opens the panel if it isn't shown, and asks its page to put the cursor in its field, for a
   * quick note or a question. On Linux the panel has no field (`helpShortcutsOn`).
   */
  function field(mode: FieldMode): void {
    if (!liveMeeting() || !shortcuts.includes("note")) return;
    if (!panel) choose(true);
    if (panel && pageReady) panel.webContents.send(MEETING_PANEL_CHANNELS.command, mode);
    else fieldWaiting = mode;
  }

  /**
   * The one way the panel becomes focusable: its page asked, for its field. On macOS a panel
   * takes the keys without making IncarnaMind the active app, so the meeting app stays in front.
   */
  function takeKeyboard(window: BrowserWindow): void {
    if (!window.isVisible()) {
      window.once("show", () => takeKeyboard(window));
      return;
    }
    // Off macOS, making it focusable moves the foreground first: not again while it has the keys.
    if (window.isFocusable() && window.isFocused()) return;
    if (options.noFocus) return;
    window.setFocusable(true);
    // Windows puts a focusable window on the taskbar.
    window.setSkipTaskbar(true);
    window.focus();
    window.webContents.focus();
  }

  /**
   * Back to unfocusable, so a click on a prompt leaves the keys where they are. Off macOS that
   * also moves the foreground to the window under the panel, which is the app that had it as a
   * rule; macOS needs the blur, after which the active app's window has the keys again.
   */
  function giveKeyboardBack(window: BrowserWindow): void {
    if (!window.isFocusable()) return;
    const focused = window.isFocused();
    // Electron deactivates unconditionally when setFocusable(false) runs on Windows.
    const next = process.platform === "win32" && !focused ? BrowserWindow.getFocusedWindow() : null;
    if (process.platform === "win32" && focused) window.blur();
    window.setFocusable(false);
    if (next && next !== window && !next.isDestroyed() && !BrowserWindow.getFocusedWindow())
      next.focus();
    if (mac && focused) window.blur();
  }

  function press(kind: HelpShortcut): void {
    if (kind === "panel") {
      choose(!panel);
      return;
    }
    if (kind === "mic") {
      toggleMicrophone();
      return;
    }
    if (kind === "note") {
      field("note");
      return;
    }
    if (panel && !panel.isDestroyed()) {
      panel.webContents.send(MEETING_PANEL_CHANNELS.help, kind);
      return;
    }
    const [front] = options.appWindows();
    front?.webContents.send(FILES_CHANNELS.meetingHelp, kind);
  }

  function holdKeys(active: boolean): void {
    const wanted = new Map<HelpShortcut, string>();
    if (active && settings) {
      for (const kind of shortcuts) {
        const keys = helpKeysOf(kind, settings.device.meetingHelpKeys, mac);
        if (keys && !takenByWindow(keys)) wanted.set(kind, keys);
      }
    }
    if (!active) refused.clear();
    let changed = false;
    for (const [kind, keys] of held) {
      if (wanted.get(kind) === keys) continue;
      globalShortcut.unregister(keys);
      held.delete(kind);
      changed = true;
    }
    for (const [kind, keys] of wanted) {
      if (held.has(kind) || refused.get(kind) === keys) continue;
      refused.delete(kind);
      let taken = false;
      try {
        taken = !globalShortcut.register(keys, () => press(kind));
      } catch (error) {
        options.log.warn("meeting.helpKeysRefused", {
          kind,
          message: error instanceof Error ? error.message : String(error),
        });
        refused.set(kind, keys);
        continue;
      }
      // Another app holds them: the button works without its shortcut.
      if (taken) {
        options.log.info("meeting.helpKeysTaken", { kind });
        refused.set(kind, keys);
      } else {
        held.set(kind, keys);
        changed = true;
      }
    }
    if (changed && panel && !panel.isDestroyed()) {
      panel.webContents.send(MEETING_PANEL_CHANNELS.keysChanged, heldKeys());
    }
  }

  function place(width: number, height: number): Electron.Rectangle {
    const [front] = options.appWindows();
    const factor = front && !front.isDestroyed() ? front.webContents.getZoomFactor() : 1;
    const display = front
      ? screen.getDisplayMatching(front.getBounds())
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    return initialPanelBounds({ width, height }, factor, corner, display.workArea, MARGIN);
  }

  const resizePanel = (css: PanelSize) => {
    if (!panel || panel.isDestroyed()) return;
    fitPanelWindow(panel, css, screen.getDisplayMatching(panel.getBounds()).workArea);
  };

  function open(): void {
    const window = new BrowserWindow({
      ...place(FIRST_WIDTH, FIRST_HEIGHT),
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      // Clicking a button leaves the meeting app in front: the panel never takes the focus.
      focusable: false,
      acceptFirstMouse: true,
      hasShadow: true,
      title: "IncarnaMind",
      backgroundColor: windowColour("sheet"),
      // A panel floats over a full-screen app on macOS, and clicking it doesn't activate the app.
      ...(mac && { type: "panel" }),
      webPreferences: {
        preload: join(__dirname, "../preload/index.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        additionalArguments: [MEETING_PANEL_ARGUMENT],
      },
    });
    markWindowRole(window, "panel");
    themeWindow(window, "sheet");
    panel = window;
    lastCssSize = null;
    reported = { folded: false, pinned: false };
    pageReady = false;
    fieldWaiting = null;
    window.setAlwaysOnTop(true, "screen-saver");
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    window.setContentProtection(settings?.device.meetingPanelHidden ?? true);
    window.once("ready-to-show", () => {
      if (!window.isDestroyed()) window.showInactive();
    });
    window.on("moved", () => {
      const bounds = window.getBounds();
      corner = { right: bounds.x + bounds.width, top: bounds.y };
    });
    // The User clicked into another app: the next click on a prompt mustn't take the keys back.
    window.on("blur", () => {
      if (process.platform !== "win32") return giveKeyboardBack(window);
      // Wait for Windows to finish activating the window the User clicked before changing focusability.
      setImmediate(() => {
        if (!window.isDestroyed() && !window.isFocused()) giveKeyboardBack(window);
      });
    });
    window.on("closed", () => {
      // However it went (its close, ⌘K, the setting, the system), a line left unsent in its field
      // goes into the Note. A Note that refuses it leaves it kept, for the field to show again.
      const live = liveMeeting();
      if (live) {
        core.addQuickNoteDraft(live.id).catch((error: unknown) =>
          options.log.error("meeting.quickNoteDraftFailed", {
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      if (panel === window) {
        panel = null;
        lastCssSize = null;
        tellShown();
      }
    });
    window.webContents.on("zoom-changed", () => lastCssSize && resizePanel(lastCssSize));
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    const page = join(__dirname, "../renderer/meetingPanel.html");
    if (options.rendererUrl) {
      void window.loadURL(new URL("meetingPanel.html", `${options.rendererUrl}/`).href);
    } else void window.loadFile(page);
    tellShown();
  }

  function sync(): void {
    const meeting = liveMeeting();
    if (!meeting) choice = null;
    // A Meeting recovered as paused at launch opens no panel: it opens only once one records.
    const byDefault =
      !!settings?.device.meetingPanel && (meeting?.status === "recording" || !!panel);
    const wanted = !!meeting && (choice?.meetingId === meeting.id ? choice.shown : byDefault);
    if (wanted && !panel && !options.quitting()) open();
    else if (!wanted && panel) panel.destroy();
    if (panel && settings) panel.setContentProtection(settings.device.meetingPanelHidden);
    holdKeys(keysWanted());
  }

  const fromPanel = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    !!panel && event.sender === panel.webContents;

  ipcMain.on(MEETING_PANEL_CHANNELS.size, (event, width: unknown, height: unknown) => {
    const size = fromPanel(event) ? parsePanelSize(width, height) : null;
    if (!size) return;
    lastCssSize = size;
    resizePanel(size);
  });
  ipcMain.on(MEETING_PANEL_CHANNELS.close, (event) => {
    if (fromPanel(event)) choose(false);
  });
  ipcMain.on(MEETING_PANEL_CHANNELS.keyboard, (event, take: unknown) => {
    if (!fromPanel(event) || !panel || typeof take !== "boolean") return;
    if (take) takeKeyboard(panel);
    else giveKeyboardBack(panel);
  });
  /** Brings the app's window to the front, where the panel's click goes on, and tells it what. */
  const toFront = (channel: string, ...args: unknown[]) => {
    const [front] = options.appWindows();
    if (!front) return;
    if (front.isMinimized()) front.restore();
    if (options.noFocus) {
      front.showInactive();
    } else {
      front.show();
      front.focus();
    }
    front.webContents.send(channel, ...args);
  };
  ipcMain.on(MEETING_PANEL_CHANNELS.setUp, (event) => {
    if (fromPanel(event)) toFront(FILES_CHANNELS.setUpModel);
  });
  ipcMain.on(MEETING_PANEL_CHANNELS.openConversation, (event, at: unknown) => {
    if (!fromPanel(event) || !isRecord(at)) return;
    const { conversationId, answerId } = at;
    if (typeof conversationId !== "string" || typeof answerId !== "string") return;
    const sourceMarker =
      typeof at.sourceMarker === "number" &&
      Number.isSafeInteger(at.sourceMarker) &&
      at.sourceMarker > 0
        ? at.sourceMarker
        : undefined;
    toFront(FILES_CHANNELS.openConversation, {
      conversationId,
      answerId,
      ...(sourceMarker && { sourceMarker }),
    });
  });
  handle(MEETING_PANEL_CHANNELS.keys, (event) => {
    if (!fromPanel(event)) throw new Error("Refused a call from an unknown page.");
    return heldKeys();
  });
  handle(FILES_CHANNELS.globalKeysFree, (event, keys: unknown) => {
    if (!options.trusted(event)) throw new Error("Refused a call from an unknown page.");
    if (typeof keys !== "string") throw new Error("Keys must be an accelerator.");
    if ([...held.values()].includes(keys)) return true;
    try {
      if (!globalShortcut.register(keys, () => undefined)) return false;
    } catch {
      return false;
    }
    globalShortcut.unregister(keys);
    return true;
  });
  ipcMain.on(FILES_CHANNELS.windowKeys, (event, forms: unknown) => {
    if (!options.trusted(event) || !Array.isArray(forms)) return;
    windowKeys = new Set(forms.filter((form): form is string => typeof form === "string"));
    holdKeys(keysWanted());
  });
  ipcMain.on(FILES_CHANNELS.showMeetingPanel, (event, shown: unknown) => {
    if (options.trusted(event) && typeof shown === "boolean") choose(shown);
  });
  ipcMain.on(FILES_CHANNELS.meetingPanelWanted, (event) => {
    if (options.trusted(event)) event.sender.send(FILES_CHANNELS.meetingPanel, panelState());
  });
  ipcMain.on(FILES_CHANNELS.meetingPanelCommand, (event, command: unknown) => {
    if (!options.trusted(event)) return;
    if (command === "note" || command === "ask") field(command);
    else if ((command === "pin" || command === "fold") && panel && !panel.isDestroyed())
      panel.webContents.send(MEETING_PANEL_CHANNELS.command, command);
  });
  ipcMain.on(MEETING_PANEL_CHANNELS.state, (event, state: unknown) => {
    if (!fromPanel(event) || !panel || !isRecord(state)) return;
    const { folded, pinned } = state;
    if (typeof folded !== "boolean" || typeof pinned !== "boolean") return;
    reported = { folded, pinned };
    pageReady = true;
    if (fieldWaiting) {
      panel.webContents.send(MEETING_PANEL_CHANNELS.command, fieldWaiting);
      fieldWaiting = null;
    }
    tellShown();
  });

  app.on("browser-window-focus", () => holdKeys(keysWanted()));
  app.on("browser-window-blur", () => holdKeys(keysWanted()));

  let heardMeetings = false;
  core.on("meetings.changed", (listed) => {
    meetings = listed;
    heardMeetings = true;
    sync();
  });
  core.on("settings.changed", (changed) => {
    settings = changed;
    sync();
  });
  // The first read can come back after a change was heard: it never takes the newer state back.
  Promise.all([core.listMeetings(), core.getSettings()]).then(
    ([listed, read]) => {
      if (!heardMeetings) meetings = listed;
      settings ??= read;
      sync();
    },
    (error: unknown) =>
      options.log.error("meeting.panelFailed", {
        message: error instanceof Error ? error.message : String(error),
      }),
  );

  if (options.testHooks) {
    Object.assign(globalThis, {
      incarnamindMainFocused(focused: boolean) {
        frontOverride = focused;
        holdKeys(keysWanted());
      },
      incarnamindPressHelpKeys(kind: HelpShortcut) {
        if (!held.has(kind)) throw new Error(`The shortcut for ${kind} isn't held.`);
        press(kind);
      },
    });
  }
}

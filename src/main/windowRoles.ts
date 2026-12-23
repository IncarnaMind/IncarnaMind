/**
 * Classifies the main process's BrowserWindows so hidden and helper windows
 * stay out of User window lists and core event broadcasts (#3937).
 */
import type { BrowserWindow } from "electron";

export type HelperWindowRole = "capture" | "panel" | "guide" | "analysis";

const roles = new WeakMap<BrowserWindow, HelperWindowRole>();

export const markWindowRole = (window: BrowserWindow, role: HelperWindowRole): void => {
  roles.set(window, role);
};

export const isCaptureWindow = (window: BrowserWindow): boolean => roles.get(window) === "capture";
export const isPanelWindow = (window: BrowserWindow): boolean => roles.get(window) === "panel";
export const isGuideWindow = (window: BrowserWindow): boolean => roles.get(window) === "guide";
export const isAnalysisWindow = (window: BrowserWindow): boolean =>
  roles.get(window) === "analysis";

/** A User app window: never capture, panel, guide or analysis windows (#3937). */
export const isAppWindow = (window: BrowserWindow): boolean => !roles.has(window);

/** A window that hears the core's events: the app's, and the floating panel during a call. */
export const isListeningWindow = (window: BrowserWindow): boolean =>
  !isCaptureWindow(window) && !isAnalysisWindow(window);

/**
 * Classifies the main process's BrowserWindows so hidden and helper windows
 * stay out of User window lists and core event broadcasts (#3937).
 */
import type { BrowserWindow } from "electron";
import { isAnalysisWindow } from "./analysisWindow";
import { isCaptureWindow } from "./meetings/captureWindow";
import { isGuideWindow } from "./meetings/guide";
import { isPanelWindow } from "./meetings/panel";

/** A User app window: never capture, panel, guide or analysis windows (#3937). */
export const isAppWindow = (window: BrowserWindow): boolean =>
  !isCaptureWindow(window) &&
  !isPanelWindow(window) &&
  !isGuideWindow(window) &&
  !isAnalysisWindow(window);

/** A window that hears the core's events: the app's, and the floating panel during a call. */
export const isListeningWindow = (window: BrowserWindow): boolean =>
  !isCaptureWindow(window) && !isAnalysisWindow(window);

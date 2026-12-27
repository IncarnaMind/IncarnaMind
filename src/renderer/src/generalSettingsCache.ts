import type { OpenAtLogin, OutputSettings } from "../../core/api";
import { core } from "./core";

let openAtLogin: OpenAtLogin | null = null;
let outputSettings: OutputSettings | null = null;
let preloading: Promise<void> | null = null;
let watchingOutput = false;

export const cachedOpenAtLogin = (): OpenAtLogin | null => openAtLogin;

export const rememberOpenAtLogin = (next: OpenAtLogin): void => {
  openAtLogin = next;
};

export const cachedOutputSettings = (): OutputSettings | null => outputSettings;

export const rememberOutputSettings = (next: OutputSettings): void => {
  outputSettings = next;
};

/**
 * Warms Settings › General's async reads before the dialog first paints, so opening Settings
 * never inserts Open at login or Output location after first paint (#5269).
 */
export function preloadGeneralSettings(): Promise<void> {
  if (!watchingOutput) {
    watchingOutput = true;
    core.on("outputSettings.changed", (next) => {
      outputSettings = next;
    });
  }
  preloading ??= Promise.all([
    core.getOpenAtLogin().then(
      (found) => {
        openAtLogin = found;
      },
      () => undefined,
    ),
    core.getOutputSettings().then(
      (loaded) => {
        outputSettings = loaded;
      },
      () => undefined,
    ),
  ]).then(() => undefined);
  return preloading;
}

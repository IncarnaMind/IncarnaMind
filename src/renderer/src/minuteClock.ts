import { useSyncExternalStore } from "react";
import type { CoreBridge } from "../../core/api";
import { BRIDGE_KEY } from "../../shared/bridge";

export { dayZoneKey } from "../../shared/dates";

const MINUTE_MS = 60_000;

let current = new Date();
const listeners = new Set<() => void>();
let stopWatching: (() => void) | null = null;

/** Advances the shared UI clock now and notifies every mounted date/time view. */
export function tickMinuteClock(): void {
  current = new Date();
  for (const listener of [...listeners]) listener();
}

function ensureWatching(): void {
  if (stopWatching) return;
  const timer = setInterval(tickMinuteClock, MINUTE_MS);
  const bridge =
    typeof window !== "undefined"
      ? (window as unknown as Record<string, CoreBridge | undefined>)[BRIDGE_KEY]
      : undefined;
  const offAwake =
    typeof bridge?.on === "function" ? bridge.on("system.awake", tickMinuteClock) : undefined;
  const onVisible = () => {
    if (typeof document === "undefined" || document.visibilityState === "visible") {
      tickMinuteClock();
    }
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("focus", tickMinuteClock);
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onVisible);
  }
  stopWatching = () => {
    clearInterval(timer);
    offAwake?.();
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("focus", tickMinuteClock);
    }
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", onVisible);
    }
    stopWatching = null;
  };
}

function subscribe(listener: () => void): () => void {
  const shifted = listeners.size === 0 || Math.abs(Date.now() - current.getTime()) >= 500;
  listeners.add(listener);
  ensureWatching();
  if (shifted) {
    current = new Date();
    queueMicrotask(() => {
      for (const each of [...listeners]) each();
    });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stopWatching?.();
  };
}

const snapshot = () => current;

/**
 * The time now, shared across the window: updated every minute, on system wake, and on window
 * focus, so words like "Today", "Yesterday", and "2 hours ago" stay current without a restart.
 */
export function useMinuteClock(): Date {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

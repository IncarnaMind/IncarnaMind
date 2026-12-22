import type { OwnAiCheckEnd } from "../../core/api";

const settledListeners = new Set<(end: OwnAiCheckEnd) => void>();

/** Subscribes to own-AI check endings after the final check document and working badge have settled. */
export function onOwnCheckSettled(listener: (end: OwnAiCheckEnd) => void): () => void {
  settledListeners.add(listener);
  return () => {
    settledListeners.delete(listener);
  };
}

export function notifyOwnCheckSettled(end: OwnAiCheckEnd): void {
  for (const listener of settledListeners) listener(end);
}

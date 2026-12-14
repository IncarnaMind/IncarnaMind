import { create } from "zustand";
import type { MindCheckEarly } from "../../core/api";
import { core } from "./core";

/**
 * By Note: the sentences its Check this Note run checks before it marks them (#1624), drawn as
 * checking in the margin. They live in the window only; the Note's own marks come once the run
 * has named every claim.
 */
export const useEarlyChecks = create<{ byMind: Readonly<Record<string, MindCheckEarly>> }>()(
  () => ({ byMind: {} }),
);

const MAX_SEEN_REQUESTS = 200;
const seenLiveRequests = new Set<string>();

function rememberLiveRequest(requestId: string): void {
  seenLiveRequests.delete(requestId);
  seenLiveRequests.add(requestId);
  if (seenLiveRequests.size > MAX_SEEN_REQUESTS) {
    const oldest = seenLiveRequests.values().next().value;
    if (oldest !== undefined) seenLiveRequests.delete(oldest);
  }
}

export function heardEarlyCheck(event: MindCheckEarly): void {
  rememberLiveRequest(event.requestId);
  useEarlyChecks.setState(({ byMind }) => {
    const next = { ...byMind };
    if (event.sentences.length > 0) next[event.mindId] = event;
    else delete next[event.mindId];
    return { byMind: next };
  });
}

/**
 * Seeds live checking marks on window hydration without overwriting a live event or resurrecting a
 * run whose `requestId` already emitted (and possibly cleared) before hydration applied (#4036).
 */
export function hydrateEarlyCheck(event: MindCheckEarly): void {
  if (event.sentences.length === 0 || seenLiveRequests.has(event.requestId)) return;
  useEarlyChecks.setState(({ byMind }) => {
    if (byMind[event.mindId]) return { byMind };
    return { byMind: { ...byMind, [event.mindId]: event } };
  });
}

let earlyListening = false;

/** Subscribes to live checking-mark events when the bridge supports `core.on` (#4036). */
export function installEarlyChecks(): void {
  if (earlyListening || typeof core.on !== "function") return;
  earlyListening = true;
  core.on("mindCheck.early", heardEarlyCheck);
}

installEarlyChecks();

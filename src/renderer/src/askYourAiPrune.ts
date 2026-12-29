import type { AgentPairing, AgentSettings } from "../../core/api";
import {
  isLatestRead,
  mergeConnectedAgents,
  NO_AGENTS,
  nextReadSeq,
  readSeqByKey,
  sameAsHeld,
  useAskable,
} from "./askYourAiStore";
import { core } from "./core";
import { pruneDisconnectedMissingPrograms } from "./noteAskMissing";

const EMPTY_IDS: ReadonlySet<string> = new Set();

const keepLiveByKey = (
  held: Readonly<Record<string, readonly AgentPairing[]>>,
  liveIds: ReadonlySet<string>,
): Readonly<Record<string, readonly AgentPairing[]>> => {
  let changed = false;
  const next: Record<string, readonly AgentPairing[]> = {};
  for (const [key, list] of Object.entries(held)) {
    const filtered = liveIds.size === 0 ? NO_AGENTS : list.filter((each) => liveIds.has(each.id));
    const kept =
      filtered.length === list.length ? list : filtered.length === 0 ? NO_AGENTS : filtered;
    if (kept !== list) changed = true;
    next[key] = kept;
  }
  return changed ? next : held;
};

const rebuildConnectedByKey = (
  held: Readonly<Record<string, readonly AgentPairing[]>>,
  byMind: Readonly<Record<string, readonly AgentPairing[]>>,
  noteByMind: Readonly<Record<string, readonly AgentPairing[]>>,
): Readonly<Record<string, readonly AgentPairing[]>> => {
  let changed = false;
  const next: Record<string, readonly AgentPairing[]> = {};
  for (const [key, list] of Object.entries(held)) {
    const merged = mergeConnectedAgents(byMind[key] ?? NO_AGENTS, noteByMind[key] ?? NO_AGENTS);
    const kept = sameAsHeld(list, merged);
    if (kept !== list) changed = true;
    next[key] = kept;
  }
  return changed ? next : held;
};

interface PendingStandalone {
  readonly restart: () => void;
}

const standaloneByKey = new Map<string, PendingStandalone>();

/**
 * Registers an in-flight standalone read (`loadConnectedAgents` / `preloadAgentsToAsk`) so it
 * restarts once if `agents.changed` invalidates it while no hook is mounted for that key.
 */
export function trackStandaloneRead(key: string, restart: () => void): () => void {
  const entry: PendingStandalone = { restart };
  standaloneByKey.set(key, entry);
  return () => {
    if (standaloneByKey.get(key) === entry) standaloneByKey.delete(key);
  };
}

const hookListeners = new Set<() => void>();
let stopHookBridge: (() => void) | null = null;

/**
 * Drops disconnected AIs from cached askable lists and retained missing-program pills immediately
 * on `agents.changed` (preserving hosted candidates while connecting is off), invalidates
 * in-flight reads so failed or stale reads never restore removed AIs, and restarts invalidated
 * standalone reads if no mounted hook refreshes their key.
 */
export function pruneOnAgentsChanged(next?: Pick<AgentSettings, "enabled" | "pairings">): void {
  if (!next || !Array.isArray(next.pairings)) return;
  const liveIds = new Set(next.pairings.map((each) => each.id));
  const askIds = next.enabled ? liveIds : EMPTY_IDS;
  const toRestart: { key: string; seq: number; restart: () => void }[] = [];
  for (const key of readSeqByKey.keys()) {
    const seq = nextReadSeq(key);
    const pending = standaloneByKey.get(key);
    if (pending) {
      standaloneByKey.delete(key);
      toRestart.push({ key, seq, restart: pending.restart });
    }
  }
  useAskable.setState((held) => {
    const byMind = keepLiveByKey(held.byMind, askIds);
    const noteByMind = keepLiveByKey(held.noteByMind, liveIds);
    const fallbackNoteByMind = keepLiveByKey(held.fallbackNoteByMind, liveIds);
    const connectedByMind = rebuildConnectedByKey(
      held.connectedByMind,
      byMind,
      held.noteAgentsKnown ? noteByMind : fallbackNoteByMind,
    );
    return byMind === held.byMind &&
      noteByMind === held.noteByMind &&
      connectedByMind === held.connectedByMind &&
      fallbackNoteByMind === held.fallbackNoteByMind
      ? held
      : { byMind, noteByMind, connectedByMind, fallbackNoteByMind };
  });
  pruneDisconnectedMissingPrograms(liveIds);
  for (const each of toRestart) {
    queueMicrotask(() => {
      if (isLatestRead(each.key, each.seq)) each.restart();
    });
  }
}

/**
 * Subscribes a `useReadAgentsToAsk` hook to `agents.changed` through one renderer-side fan-out so
 * pruning runs once before every mounted hook starts its refresh read, even when Electron's
 * `contextBridge` clones the event payload for each bridge listener.
 */
export function subscribeAgentsChanged(listener: () => void): () => void {
  hookListeners.add(listener);
  if (stopHookBridge === null && typeof core.on === "function") {
    stopHookBridge = core.on("agents.changed", (next) => {
      pruneOnAgentsChanged(next);
      for (const each of [...hookListeners]) each();
    });
  }
  return () => {
    hookListeners.delete(listener);
    if (hookListeners.size === 0) {
      stopHookBridge?.();
      stopHookBridge = null;
    }
  };
}

let subscribedOn: unknown = null;

/** Keeps `useAskable` pruned on `agents.changed` even while no Note input is mounted. */
export function ensureAgentsChangedPruned(): void {
  if (typeof core.on !== "function" || subscribedOn === core.on) return;
  subscribedOn = core.on;
  core.on("agents.changed", (next) => {
    if (hookListeners.size > 0) return;
    pruneOnAgentsChanged(next);
  });
}

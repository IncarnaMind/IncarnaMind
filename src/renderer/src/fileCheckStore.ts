/**
 * Shared store for file and Canvas check documents (#4170, #4374): keeps one read per mounted
 * item version, debounces rapid `checkDoc.changed` bursts during a run, and forces an immediate
 * read before a finished Check clears its running state or opens its card.
 */
import { useEffect } from "react";
import { create } from "zustand";
import type {
  CheckDoc,
  CheckDocChanged,
  CheckedItemVersion,
  CheckItem,
  OwnAiCheckEnd,
} from "../../core/api";
import { core } from "./core";
import { useAppStore } from "./store";

export type CheckedItem = Extract<CheckItem, { kind: "file" | "canvas" }>;

/** How long a burst of changes to a check document waits before it is read again. */
export const READ_AGAIN_MS = 150;

/** A reading from here on is felt, and the next one waits. */
const SLOW_READING_MS = 100;

/** How many times as long as a slow reading took the window is left free after it (#4972). */
const PAUSE_TIMES = 5;

/** Maximum wait for a check document's final read (#4374). */
export const FINAL_READ_TIMEOUT_MS = 10_000;

/** Bound on remembered version-to-target mappings kept across unmount/remount. */
const MAX_TARGETS = 64;

interface Entry {
  key: string;
  item: CheckedItem;
  refs: number;
  seq: number;
  targetId: string | null;
  inFlight: Promise<CheckDoc | null> | null;
  timer?: ReturnType<typeof setTimeout>;
  /** Whether the window's last reading of it was a slow one. */
  slow: boolean;
  /** No change to a slow one is read before this, by `performance.now()`. */
  pausedUntil: number;
  /** Its last read was of a check that ended: what lands after it isn't a run's, and doesn't wait. */
  final: boolean;
}

const useCheckDocStore = create<{
  docs: Readonly<Record<string, CheckDoc | null>>;
  targets: Readonly<Record<string, string>>;
  unreadable: Readonly<Record<string, boolean>>;
}>(() => ({ docs: {}, targets: {}, unreadable: {} }));

const entries = new Map<string, Entry>();
const settledListeners = new Set<(end: OwnAiCheckEnd) => void>();
let offChanged: (() => void) | null = null;

/** Whether a change was to the item's check: any version of a file's when no hash is given. */
const changedFor = (item: CheckedItem, of: CheckedItemVersion): boolean =>
  item.kind === "canvas"
    ? of.kind === "canvas" && of.canvasId === item.canvasId && of.version === item.version
    : of.kind === "file" &&
      of.documentId === item.documentId &&
      (item.contentHash === undefined || of.contentHash === item.contentHash);

const matchesItem = (a: CheckedItem, b: CheckedItem): boolean =>
  a.kind === "canvas"
    ? b.kind === "canvas" && a.canvasId === b.canvasId && a.version === b.version
    : b.kind === "file" &&
      a.documentId === b.documentId &&
      (a.contentHash === undefined ||
        b.contentHash === undefined ||
        a.contentHash === b.contentHash);

export const checkedItemKey = (item: CheckedItem): string => JSON.stringify(item);

const itemIdOf = (item: CheckedItem): string =>
  item.kind === "file" ? item.documentId : item.canvasId;

function withTargets(
  current: Readonly<Record<string, string>>,
  updates: readonly [string, string][],
): Readonly<Record<string, string>> {
  const next: Record<string, string> = { ...current };
  for (const [key, targetId] of updates) {
    delete next[key];
    next[key] = targetId;
  }
  const keys = Object.keys(next);
  if (keys.length > MAX_TARGETS) {
    for (const oldKey of keys.slice(0, keys.length - MAX_TARGETS)) {
      if (!entries.has(oldKey)) delete next[oldKey];
    }
  }
  return next;
}

function putDoc(key: string, doc: CheckDoc | null): void {
  useCheckDocStore.setState((state) => {
    const docs = { ...state.docs, [key]: doc };
    const targets = doc ? withTargets(state.targets, [[key, doc.targetId]]) : state.targets;
    const unreadable = { ...state.unreadable };
    delete unreadable[key];
    return { docs, targets, unreadable };
  });
}

function markUnreadable(pending: readonly Entry[]): void {
  useCheckDocStore.setState((state) => {
    const unreadable = { ...state.unreadable };
    for (const entry of pending) {
      if (entries.get(entry.key) !== entry || !entry.inFlight) continue;
      delete unreadable[entry.key];
      unreadable[entry.key] = true;
    }
    for (const key of Object.keys(unreadable).slice(0, -MAX_TARGETS)) {
      if (!entries.has(key)) delete unreadable[key];
    }
    return { unreadable };
  });
}

function putTarget(keys: readonly string[], targetId: string): void {
  useCheckDocStore.setState((state) => {
    const updates: [string, string][] = [];
    for (const key of keys) {
      if (state.targets[key] !== targetId) updates.push([key, targetId]);
    }
    return updates.length > 0 ? { targets: withTargets(state.targets, updates) } : state;
  });
}

function readEntry(entry: Entry, final = false, isCurrent = () => true): Promise<CheckDoc | null> {
  clearTimeout(entry.timer);
  entry.timer = undefined;
  entry.final = final;
  const seq = ++entry.seq;
  const pending = core
    .readCheckDoc(entry.item)
    .then((found) => {
      if (entries.get(entry.key) === entry && entry.seq === seq) {
        if (found) entry.targetId = found.targetId;
        putDoc(entry.key, found);
      }
      return found;
    })
    .catch((error: unknown) => {
      if (entries.get(entry.key) === entry && entry.seq === seq) {
        if (final && isCurrent()) markUnreadable([entry]);
        useAppStore.getState().reportError(error);
      }
      return null;
    })
    .finally(() => {
      if (entry.inFlight === pending) entry.inFlight = null;
    });
  entry.inFlight = pending;
  return pending;
}

function readSoon(entry: Entry): void {
  clearTimeout(entry.timer);
  const wait = Math.max(READ_AGAIN_MS, entry.pausedUntil - performance.now());
  entry.timer = setTimeout(() => {
    // A slow one still on its way sets the pause only once the window has read it.
    if (entry.slow && (entry.inFlight || performance.now() < entry.pausedUntil)) readSoon(entry);
    else void readEntry(entry);
  }, wait);
}

function onChanged(changed: CheckDocChanged): void {
  const targetKeys: string[] = [];
  for (const entry of entries.values()) {
    if (!changedFor(entry.item, changed.of)) continue;
    entry.targetId = changed.targetId;
    targetKeys.push(entry.key);
    readSoon(entry);
  }
  if (targetKeys.length > 0) putTarget(targetKeys, changed.targetId);
}

/**
 * Told how long the window took to read `doc`: while its check runs, a large file's next reading
 * waits, or the window would do nothing else until the check ends (#4972).
 */
export function checkDocTook(doc: CheckDoc, ms: number): void {
  const { docs } = useCheckDocStore.getState();
  for (const entry of entries.values()) {
    if (docs[entry.key] !== doc) continue;
    entry.slow = !entry.final && ms >= SLOW_READING_MS;
    entry.pausedUntil = entry.slow ? performance.now() + ms * PAUSE_TIMES : 0;
  }
}

/** Reads now what waits for a slow reading's pause: the User did something that shows it. */
export function readWaitingCheckDoc(item: CheckedItem): void {
  for (const entry of entries.values()) {
    if (entry.timer && entry.slow && matchesItem(item, entry.item)) void readEntry(entry);
  }
}

function retain(key: string, item: CheckedItem): () => void {
  let entry = entries.get(key);
  if (entry) {
    entry.refs += 1;
    readWaitingCheckDoc(item);
  } else {
    entry = {
      key,
      item,
      refs: 1,
      seq: 0,
      targetId: useCheckDocStore.getState().targets[key] ?? null,
      inFlight: null,
      slow: false,
      pausedUntil: 0,
      final: false,
    };
    entries.set(key, entry);
    if (!offChanged) offChanged = core.on("checkDoc.changed", onChanged);
    void readEntry(entry);
  }
  return () => {
    const current = entries.get(key);
    if (!current) return;
    current.refs -= 1;
    if (current.refs > 0) return;
    clearTimeout(current.timer);
    entries.delete(key);
    if (entries.size === 0 && offChanged) {
      offChanged();
      offChanged = null;
    }
    useCheckDocStore.setState((state) => {
      const docs = { ...state.docs };
      delete docs[key];
      return { docs };
    });
  };
}

/** Subscribes to a file or Canvas version's check document; null while loading or never checked. */
export function useCheckDoc(item: CheckedItem | null): CheckDoc | null {
  const key = item && checkedItemKey(item);
  useEffect(() => (key === null ? undefined : retain(key, JSON.parse(key) as CheckedItem)), [key]);
  return useCheckDocStore((state) => (key === null ? null : (state.docs[key] ?? null)));
}

/** Reads what waits each time `shown` names another card the User opened on the item. */
export function useReadWithCard(item: CheckedItem, shown: string | null): void {
  const key = checkedItemKey(item);
  useEffect(() => {
    if (shown !== null) readWaitingCheckDoc(JSON.parse(key) as CheckedItem);
  }, [key, shown]);
}

export function useCheckDocUnreadable(item: CheckedItem): boolean {
  const key = checkedItemKey(item);
  return useCheckDocStore((state) => state.unreadable[key] === true);
}

/** Known check target id for a mounted item before its first CheckDoc read resolves (#4374). */
export function useItemTarget(item: CheckedItem): string | null {
  const key = checkedItemKey(item);
  return useCheckDocStore((state) => state.targets[key] ?? state.docs[key]?.targetId ?? null);
}

export function getItemTarget(item: CheckedItem): string | null {
  const key = checkedItemKey(item);
  const state = useCheckDocStore.getState();
  return state.targets[key] ?? state.docs[key]?.targetId ?? null;
}

/** Records a newly created check target id for any mounted view of `item` before the run starts. */
export function noteItemTarget(item: CheckedItem, targetId: string): void {
  const keys = [checkedItemKey(item)];
  for (const entry of entries.values()) {
    if (!matchesItem(item, entry.item)) continue;
    entry.targetId = targetId;
    if (!keys.includes(entry.key)) keys.push(entry.key);
  }
  putTarget(keys, targetId);
}

/** Cancels pending debounces and reads the latest check document now for all mounted views of `item`. */
export async function readCheckDocNow(item: CheckedItem, targetId?: string): Promise<void> {
  if (targetId) noteItemTarget(item, targetId);
  const reads: Promise<CheckDoc | null>[] = [];
  for (const entry of entries.values()) {
    if (matchesItem(item, entry.item)) reads.push(readEntry(entry, true));
  }
  if (reads.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      markUnreadable([...entries.values()].filter((entry) => matchesItem(item, entry.item)));
      console.error(
        `Final check document read timed out after ${FINAL_READ_TIMEOUT_MS}ms for ${itemIdOf(item)}${targetId ? ` (${targetId})` : ""}.`,
      );
      resolve();
    }, FINAL_READ_TIMEOUT_MS);
  });
  await Promise.race([Promise.all(reads).then(() => undefined), timeout]);
  clearTimeout(timer);
}

function entriesForTarget(targetId: string): Entry[] {
  const { docs, targets } = useCheckDocStore.getState();
  const matched: Entry[] = [];
  for (const entry of entries.values()) {
    if (
      entry.targetId === targetId ||
      docs[entry.key]?.targetId === targetId ||
      targets[entry.key] === targetId
    ) {
      matched.push(entry);
    }
  }
  return matched;
}

/**
 * Runs `finish` immediately for Notes, or after forcing the final check-doc read for any mounted
 * file/Canvas view targeting `targetId`, so nothing shows "done" on stale mid-run counts (#4374).
 */
export function afterCheckDocRefresh(
  targetId: string,
  finish: () => void,
  isCurrent = () => true,
): void {
  const initial = entriesForTarget(targetId);
  if (initial.length === 0) {
    finish();
    return;
  }
  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    finish();
  };
  const fileIds = [...new Set(initial.map((entry) => itemIdOf(entry.item)))];
  const timer = setTimeout(() => {
    if (settled) return;
    if (isCurrent()) markUnreadable(entriesForTarget(targetId));
    console.error(
      `Final check document read timed out after ${FINAL_READ_TIMEOUT_MS}ms for ${fileIds.join(", ")} (${targetId}).`,
    );
    settle();
  }, FINAL_READ_TIMEOUT_MS);
  void (async () => {
    let reads = initial.map((entry) => readEntry(entry, true, isCurrent));
    while (reads.length > 0 && !settled) {
      await Promise.all(reads);
      if (settled) return;
      const followUp: Promise<CheckDoc | null>[] = [];
      for (const entry of entriesForTarget(targetId)) {
        if (entry.inFlight && !reads.includes(entry.inFlight)) followUp.push(entry.inFlight);
      }
      reads = followUp;
    }
    settle();
  })();
}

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

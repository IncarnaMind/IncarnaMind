/**
 * Renderer store for live streamed `propose_changes` drafts (#4046).
 * Keeps active drafts out of React state so token chunks never re-render the tree, while giving
 * each mounted `MindEditor` and `MindTab` direct incremental updates and late-open snapshots.
 */

import { useEffect, useState } from "react";
import type {
  NoteDraftAnchor,
  NoteDraftEvent,
  NoteDraftMode,
  NoteDraftSnapshot,
} from "../../core/api";
import { core } from "./core";

/** Fallback timeout after `landing` in case the Yjs update arrives late or without a mounted editor. */
export const LANDING_FALLBACK_MS = 350;

const MAX_CLEARED_TOMBSTONES = 512;

export interface LiveDraftPart {
  index: number;
  anchor: NoteDraftAnchor;
  remove: boolean;
  text: string;
}

export interface LiveDraft {
  draftId: string;
  conversationId: string;
  mindId: string;
  mode: NoteDraftMode;
  revision: number;
  minLiveRevision: number;
  parts: Map<number, LiveDraftPart>;
  pendingLandingRequestId: string | null;
  landingTimer: ReturnType<typeof setTimeout> | null;
}

export type MindDraftListenerEvent =
  | {
      kind: "delta";
      draft: LiveDraft;
      deltas: readonly {
        index: number;
        anchor: NoteDraftAnchor;
        remove: boolean;
        textDelta: string;
      }[];
    }
  | { kind: "reset"; draft: LiveDraft }
  | { kind: "landing"; draftId: string; requestId: string }
  | { kind: "clear"; draftId: string };

type MindDraftListener = (event: MindDraftListenerEvent) => void;
type PresenceListener = () => void;
type GrowthListener = (element: HTMLElement) => void;

const draftsByMind = new Map<string, Map<string, LiveDraft>>();
const listenersByMind = new Map<string, Set<MindDraftListener>>();
const presenceByMind = new Map<string, Set<PresenceListener>>();
const growthByMind = new Map<string, Set<GrowthListener>>();
const clearedRevisionByDraft = new Map<string, number>();

let installed = false;
let hydrating = false;
let pendingHydrationEvents: NoteDraftEvent[] = [];
let unsubscribeCore: (() => void) | null = null;

function recordClearedRevision(draftId: string, revision: number): void {
  const prev = clearedRevisionByDraft.get(draftId) ?? 0;
  if (revision <= prev) return;
  clearedRevisionByDraft.delete(draftId);
  clearedRevisionByDraft.set(draftId, revision);
  if (clearedRevisionByDraft.size > MAX_CLEARED_TOMBSTONES) {
    const oldest = clearedRevisionByDraft.keys().next().value;
    if (oldest !== undefined) clearedRevisionByDraft.delete(oldest);
  }
}

function notifyPresence(mindId: string): void {
  for (const listener of presenceByMind.get(mindId) ?? []) listener();
}

function notifyMind(mindId: string, event: MindDraftListenerEvent): void {
  for (const listener of listenersByMind.get(mindId) ?? []) listener(event);
}

function ensureMindMap(mindId: string): Map<string, LiveDraft> {
  let map = draftsByMind.get(mindId);
  if (!map) {
    map = new Map();
    draftsByMind.set(mindId, map);
  }
  return map;
}

/** Reconciles one core draft snapshot against live events by revision (exported for unit tests). */
export function applyNoteDraftSnapshot(snapshot: NoteDraftSnapshot): void {
  const clearedRev = clearedRevisionByDraft.get(snapshot.draftId) ?? 0;
  if (snapshot.revision <= clearedRev) return;

  const map = ensureMindMap(snapshot.mindId);
  const existing = map.get(snapshot.draftId);
  if (existing) {
    if (snapshot.revision <= existing.revision && snapshot.revision >= existing.minLiveRevision) {
      return;
    }
    if (snapshot.revision < existing.minLiveRevision) {
      for (const part of snapshot.parts) {
        const prefix = part.text ?? part.textDelta ?? "";
        const livePart = existing.parts.get(part.index);
        if (livePart) {
          livePart.text = prefix + livePart.text;
        } else {
          existing.parts.set(part.index, {
            index: part.index,
            anchor: part.anchor,
            remove: part.remove,
            text: prefix,
          });
        }
      }
      existing.minLiveRevision = 0;
      notifyMind(snapshot.mindId, { kind: "reset", draft: existing });
      return;
    }
    existing.mode = snapshot.mode;
    existing.revision = snapshot.revision;
    existing.minLiveRevision = 0;
    existing.parts.clear();
    for (const part of snapshot.parts) {
      existing.parts.set(part.index, {
        index: part.index,
        anchor: part.anchor,
        remove: part.remove,
        text: part.text ?? part.textDelta ?? "",
      });
    }
    notifyMind(snapshot.mindId, { kind: "reset", draft: existing });
    return;
  }

  const wasEmpty = map.size === 0;
  const parts = new Map<number, LiveDraftPart>();
  const deltas: { index: number; anchor: NoteDraftAnchor; remove: boolean; textDelta: string }[] =
    [];
  for (const part of snapshot.parts) {
    const text = part.text ?? part.textDelta ?? "";
    parts.set(part.index, {
      index: part.index,
      anchor: part.anchor,
      remove: part.remove,
      text,
    });
    deltas.push({ index: part.index, anchor: part.anchor, remove: part.remove, textDelta: text });
  }
  const draft: LiveDraft = {
    draftId: snapshot.draftId,
    conversationId: snapshot.conversationId,
    mindId: snapshot.mindId,
    mode: snapshot.mode,
    revision: snapshot.revision,
    minLiveRevision: 0,
    parts,
    pendingLandingRequestId: null,
    landingTimer: null,
  };
  map.set(snapshot.draftId, draft);
  notifyMind(snapshot.mindId, { kind: "delta", draft, deltas });
  if (wasEmpty) notifyPresence(snapshot.mindId);
}

function applyLiveEvent(event: NoteDraftEvent): void {
  if (event.kind === "delta") {
    const clearedRev = clearedRevisionByDraft.get(event.draftId) ?? 0;
    if (event.revision <= clearedRev) return;

    const map = ensureMindMap(event.mindId);
    let draft = map.get(event.draftId);
    if (draft && event.revision <= draft.revision) return;

    const wasEmpty = map.size === 0;
    let needsReset = false;
    if (!draft) {
      draft = {
        draftId: event.draftId,
        conversationId: event.conversationId,
        mindId: event.mindId,
        mode: event.mode,
        revision: event.revision,
        minLiveRevision: event.revision,
        parts: new Map(),
        pendingLandingRequestId: null,
        landingTimer: null,
      };
      map.set(event.draftId, draft);
    } else {
      needsReset = draft.mode !== event.mode;
      draft.mode = event.mode;
      draft.revision = event.revision;
    }
    const deltas: { index: number; anchor: NoteDraftAnchor; remove: boolean; textDelta: string }[] =
      [];
    for (const incoming of event.parts) {
      let part = draft.parts.get(incoming.index);
      const chunk = incoming.textDelta ?? "";
      if (!part) {
        part = {
          index: incoming.index,
          anchor: incoming.anchor,
          remove: incoming.remove,
          text: incoming.text ?? chunk,
        };
        draft.parts.set(incoming.index, part);
      } else {
        part.anchor = incoming.anchor;
        part.remove = incoming.remove;
        if (incoming.text !== undefined) {
          part.text = incoming.text;
          needsReset = true;
        } else if (chunk !== "") part.text += chunk;
      }
      deltas.push({
        index: part.index,
        anchor: part.anchor,
        remove: part.remove,
        textDelta: chunk,
      });
    }
    notifyMind(
      event.mindId,
      needsReset ? { kind: "reset", draft } : { kind: "delta", draft, deltas },
    );
    if (wasEmpty) notifyPresence(event.mindId);
    return;
  }

  if (event.kind === "landing") {
    recordClearedRevision(event.draftId, event.revision);
    const hasMountedEditor = (listenersByMind.get(event.mindId)?.size ?? 0) > 0;
    if (!hasMountedEditor) {
      removeLiveDraft(event.mindId, event.draftId, false);
      return;
    }
    const map = draftsByMind.get(event.mindId);
    const draft = map?.get(event.draftId);
    if (draft) {
      draft.pendingLandingRequestId = event.requestId;
      draft.revision = Math.max(draft.revision, event.revision);
      if (draft.landingTimer !== null) clearTimeout(draft.landingTimer);
      draft.landingTimer = setTimeout(() => {
        removeLiveDraft(event.mindId, event.draftId, true);
      }, LANDING_FALLBACK_MS);
    }
    notifyMind(event.mindId, {
      kind: "landing",
      draftId: event.draftId,
      requestId: event.requestId,
    });
    return;
  }

  recordClearedRevision(event.draftId, event.revision);
  removeLiveDraft(event.mindId, event.draftId, true);
}

/** Handles one `"agents.noteDraft"` event from the core (exported for unit tests). */
export function handleNoteDraftEvent(event: NoteDraftEvent): void {
  if (hydrating) {
    pendingHydrationEvents.push(event);
    return;
  }
  applyLiveEvent(event);
}

/** Removes a draft from the renderer store (called on `clear` or once landing swaps in ProseMirror). */
export function removeLiveDraft(mindId: string, draftId: string, notify = false): void {
  const map = draftsByMind.get(mindId);
  const existing = map?.get(draftId);
  if (existing?.landingTimer !== null && existing?.landingTimer !== undefined) {
    clearTimeout(existing.landingTimer);
    existing.landingTimer = null;
  }
  const existed = map?.delete(draftId) ?? false;
  if (map && map.size === 0) draftsByMind.delete(mindId);
  if (notify) notifyMind(mindId, { kind: "clear", draftId });
  if (existed && !draftsByMind.has(mindId)) notifyPresence(mindId);
}

/** Current live drafts for `mindId`, for editors mounting mid-write. */
export function draftsForMind(mindId: string): LiveDraft[] {
  const map = draftsByMind.get(mindId);
  return map ? [...map.values()] : [];
}

/** Whether `mindId` currently has any active streamed draft. */
export function hasNoteDraft(mindId: string): boolean {
  return (draftsByMind.get(mindId)?.size ?? 0) > 0;
}

/** Subscribes an editor instance to live draft updates for `mindId`. */
export function subscribeNoteDrafts(mindId: string, listener: MindDraftListener): () => void {
  let set = listenersByMind.get(mindId);
  if (!set) {
    set = new Set();
    listenersByMind.set(mindId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) {
      listenersByMind.delete(mindId);
      const map = draftsByMind.get(mindId);
      if (map) {
        for (const [draftId, draft] of [...map]) {
          if (draft.pendingLandingRequestId !== null) {
            removeLiveDraft(mindId, draftId, false);
          }
        }
      }
    }
  };
}

/** Notifies per-tab scroll-follow listeners that a streamed draft widget grew. */
export function reportDraftGrowth(mindId: string, element: HTMLElement): void {
  for (const listener of growthByMind.get(mindId) ?? []) listener(element);
}

/** Subscribes a mounted `MindTab` to DOM growth notifications for `mindId`. */
export function onDraftGrowth(mindId: string, listener: GrowthListener): () => void {
  let set = growthByMind.get(mindId);
  if (!set) {
    set = new Set();
    growthByMind.set(mindId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) growthByMind.delete(mindId);
  };
}

/** Low-frequency boolean hook (flips only on draft start/end, never on token deltas). */
export function useHasNoteDraft(mindId: string): boolean {
  const [active, setActive] = useState(() => hasNoteDraft(mindId));
  useEffect(() => {
    setActive(hasNoteDraft(mindId));
    let set = presenceByMind.get(mindId);
    if (!set) {
      set = new Set();
      presenceByMind.set(mindId, set);
    }
    const update = () => setActive(hasNoteDraft(mindId));
    set.add(update);
    return () => {
      set.delete(update);
      if (set.size === 0) presenceByMind.delete(mindId);
    };
  }, [mindId]);
  return active;
}

/** Connects the renderer store to `"agents.noteDraft"` and loads any drafts already streaming. */
export function installNoteDrafts(): void {
  if (installed) return;
  installed = true;
  hydrating = true;
  pendingHydrationEvents = [];
  unsubscribeCore = core.on("agents.noteDraft", handleNoteDraftEvent);
  void core.noteDrafts().then(
    (snapshots) => {
      if (!installed) return;
      hydrating = false;
      const queued = pendingHydrationEvents;
      pendingHydrationEvents = [];
      for (const event of queued) {
        if (
          event.kind === "clear" ||
          (event.kind === "landing" && (listenersByMind.get(event.mindId)?.size ?? 0) === 0)
        ) {
          recordClearedRevision(event.draftId, event.revision);
        }
      }
      for (const snapshot of snapshots) applyNoteDraftSnapshot(snapshot);
      for (const event of queued) applyLiveEvent(event);
    },
    () => {
      if (!installed) return;
      hydrating = false;
      const queued = pendingHydrationEvents;
      pendingHydrationEvents = [];
      for (const event of queued) applyLiveEvent(event);
    },
  );
}

/** Resets in-memory state (for unit tests). */
export function resetNoteDraftsForTest(): void {
  unsubscribeCore?.();
  unsubscribeCore = null;
  installed = false;
  hydrating = false;
  pendingHydrationEvents = [];
  for (const map of draftsByMind.values()) {
    for (const draft of map.values()) {
      if (draft.landingTimer !== null) clearTimeout(draft.landingTimer);
    }
  }
  draftsByMind.clear();
  listenersByMind.clear();
  presenceByMind.clear();
  growthByMind.clear();
  clearedRevisionByDraft.clear();
}

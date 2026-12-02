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
  parts: Map<number, LiveDraftPart>;
  pendingLandingRequestId: string | null;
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
  | { kind: "landing"; draftId: string; requestId: string }
  | { kind: "clear"; draftId: string };

type MindDraftListener = (event: MindDraftListenerEvent) => void;
type PresenceListener = () => void;
type GrowthListener = (element: HTMLElement) => void;

const draftsByMind = new Map<string, Map<string, LiveDraft>>();
const listenersByMind = new Map<string, Set<MindDraftListener>>();
const presenceByMind = new Map<string, Set<PresenceListener>>();
const growthByMind = new Map<string, Set<GrowthListener>>();

let installed = false;
let unsubscribeCore: (() => void) | null = null;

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

function applySnapshot(snapshot: NoteDraftSnapshot): void {
  const map = ensureMindMap(snapshot.mindId);
  if (map.has(snapshot.draftId)) return;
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
    parts,
    pendingLandingRequestId: null,
  };
  map.set(snapshot.draftId, draft);
  notifyMind(snapshot.mindId, { kind: "delta", draft, deltas });
  notifyPresence(snapshot.mindId);
}

/** Handles one `"agents.noteDraft"` event from the core (exported for unit tests). */
export function handleNoteDraftEvent(event: NoteDraftEvent): void {
  if (event.kind === "delta") {
    const map = ensureMindMap(event.mindId);
    let draft = map.get(event.draftId);
    const wasEmpty = map.size === 0;
    if (!draft) {
      draft = {
        draftId: event.draftId,
        conversationId: event.conversationId,
        mindId: event.mindId,
        mode: event.mode,
        parts: new Map(),
        pendingLandingRequestId: null,
      };
      map.set(event.draftId, draft);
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
        if (chunk !== "") part.text += chunk;
      }
      deltas.push({
        index: part.index,
        anchor: part.anchor,
        remove: part.remove,
        textDelta: chunk,
      });
    }
    notifyMind(event.mindId, { kind: "delta", draft, deltas });
    if (wasEmpty) notifyPresence(event.mindId);
    return;
  }

  if (event.kind === "landing") {
    const map = draftsByMind.get(event.mindId);
    const draft = map?.get(event.draftId);
    if (draft) {
      draft.pendingLandingRequestId = event.requestId;
    }
    notifyMind(event.mindId, {
      kind: "landing",
      draftId: event.draftId,
      requestId: event.requestId,
    });
    return;
  }

  // clear
  removeLiveDraft(event.mindId, event.draftId, true);
}

/** Removes a draft from the renderer store (called on `clear` or once landing swaps in ProseMirror). */
export function removeLiveDraft(mindId: string, draftId: string, notify = false): void {
  const map = draftsByMind.get(mindId);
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
    if (set.size === 0) listenersByMind.delete(mindId);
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
  unsubscribeCore = core.on("agents.noteDraft", handleNoteDraftEvent);
  void core.noteDrafts().then(
    (snapshots) => {
      for (const snapshot of snapshots) applySnapshot(snapshot);
    },
    () => undefined,
  );
}

/** Resets in-memory state (for unit tests). */
export function resetNoteDraftsForTest(): void {
  unsubscribeCore?.();
  unsubscribeCore = null;
  installed = false;
  draftsByMind.clear();
  listenersByMind.clear();
  presenceByMind.clear();
  growthByMind.clear();
}

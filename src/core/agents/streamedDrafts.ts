/**
 * In-memory live Note draft store for streamed `propose_changes` inputs (#4046).
 * Holds transient per-call text only while an AI writes a call — never persisted to SQLite,
 * never written to Yjs, never synced, never in Undo, and never in Word exports.
 */

import type {
  NoteDraftAnchor,
  NoteDraftEvent,
  NoteDraftMode,
  NoteDraftPart,
  NoteDraftSnapshot,
  OwnAiDraftChangeDelta,
} from "../api";

export interface DraftTargetResolver {
  emptyNote: boolean;
  hasSelection: boolean;
  resolveAnchor(paragraph: string, previous: NoteDraftAnchor | null): NoteDraftAnchor | null;
  modeFor(
    parts: readonly { anchor: NoteDraftAnchor; remove: boolean; text: string }[],
  ): NoteDraftMode;
}

interface StoredPart {
  index: number;
  anchor: NoteDraftAnchor;
  remove: boolean;
  text: string;
}

interface HeldPart {
  index: number;
  paragraph: string;
  remove: boolean;
  text: string;
}

interface ActiveDraft {
  draftId: string;
  conversationId: string;
  mindId: string;
  version?: string;
  mode: NoteDraftMode;
  revision: number;
  emitted: boolean;
  skippedSelectionRewrite: boolean;
  skipped: Set<number>;
  parts: Map<number, StoredPart>;
  held: Map<number, HeldPart>;
  lastAnchor: NoteDraftAnchor | null;
  resolver: DraftTargetResolver;
}

export interface StreamedDraftDeltaInput {
  conversationId: string;
  callId: string;
  mindId: string;
  version?: string;
  changes: readonly OwnAiDraftChangeDelta[];
  resolveTarget: (mindId: string, version?: string) => DraftTargetResolver | null;
}

const END_ADD = /^¶end\+$/;
const ZERO_ADD = /^¶0\+$/;
const BARE_ADD = /^¶\+$/;

function canDrawWithoutVersion(
  paragraph: string,
  remove: boolean,
  emptyNote: boolean,
  hasHeld: boolean,
  hasResolvedAnchor: boolean,
): boolean {
  if (remove) return false;
  const trimmed = paragraph.trim();
  if (END_ADD.test(trimmed)) return true;
  if (emptyNote && (ZERO_ADD.test(trimmed) || BARE_ADD.test(trimmed))) return true;
  if (!hasHeld && hasResolvedAnchor && BARE_ADD.test(trimmed)) return true;
  return false;
}

/**
 * Coordinates live Note drafts across all running own-AI conversations:
 * emits incremental `delta` events for active streams, `landing` right before a Yjs edit commits
 * (so the renderer swaps in the same ProseMirror transaction with zero flash), and `clear` on
 * refusal, error, or Stop.
 */
export function createStreamedDrafts(emit: (event: NoteDraftEvent) => void) {
  const active = new Map<string, ActiveDraft>();
  const closedByConversation = new Map<string, Set<string>>();
  let revision = 0;

  const draftIdOf = (conversationId: string, callId: string) => `${conversationId}:${callId}`;

  const isClosed = (conversationId: string, draftId: string): boolean =>
    closedByConversation.get(conversationId)?.has(draftId) === true;

  const markClosed = (conversationId: string, draftId: string): void => {
    let closed = closedByConversation.get(conversationId);
    if (!closed) {
      closed = new Set();
      closedByConversation.set(conversationId, closed);
    }
    closed.add(draftId);
  };

  const activeFor = (conversationId: string, mindId: string): ActiveDraft[] => {
    const matches: ActiveDraft[] = [];
    for (const draft of active.values()) {
      if (draft.conversationId === conversationId && draft.mindId === mindId) {
        matches.push(draft);
      }
    }
    return matches;
  };

  const clearDraft = (draft: ActiveDraft): void => {
    active.delete(draft.draftId);
    markClosed(draft.conversationId, draft.draftId);
    if (!draft.emitted) return;
    revision += 1;
    emit({ kind: "clear", draftId: draft.draftId, mindId: draft.mindId, revision });
  };

  const landDraft = (draft: ActiveDraft, requestId: string): boolean => {
    active.delete(draft.draftId);
    markClosed(draft.conversationId, draft.draftId);
    if (!draft.emitted) return false;
    revision += 1;
    emit({ kind: "landing", draftId: draft.draftId, mindId: draft.mindId, requestId, revision });
    return true;
  };

  return {
    applyDelta(input: StreamedDraftDeltaInput): boolean {
      const draftId = draftIdOf(input.conversationId, input.callId);
      if (isClosed(input.conversationId, draftId)) return false;
      const cleanVersion =
        typeof input.version === "string" && input.version.trim() !== ""
          ? input.version.trim()
          : undefined;
      let draft = active.get(draftId);
      if (!draft) {
        const target = input.resolveTarget(input.mindId, cleanVersion);
        if (!target) return false;
        draft = {
          draftId,
          conversationId: input.conversationId,
          mindId: input.mindId,
          ...(cleanVersion !== undefined ? { version: cleanVersion } : {}),
          mode: target.modeFor([]),
          revision: 0,
          emitted: false,
          skippedSelectionRewrite: false,
          skipped: new Set(),
          parts: new Map(),
          held: new Map(),
          lastAnchor: null,
          resolver: target,
        };
        active.set(draftId, draft);
      }

      const deltaParts: NoteDraftPart[] = [];

      const skipForSelection = (
        index: number,
        anchor: NoteDraftAnchor,
        remove: boolean,
      ): boolean => {
        if (!draft.resolver.hasSelection) return false;
        if (!remove && anchor.kind !== "replace") return false;
        draft.skippedSelectionRewrite = true;
        draft.skipped.add(index);
        return true;
      };

      // If `version` arrived after changes were held back, re-resolve against that version now.
      if (cleanVersion !== undefined && draft.version === undefined) {
        const nextResolver = input.resolveTarget(input.mindId, cleanVersion);
        if (!nextResolver) return false;
        draft.version = cleanVersion;
        draft.resolver = nextResolver;
        const heldOrdered = [...draft.held.values()].sort((a, b) => a.index - b.index);
        draft.held.clear();
        for (const held of heldOrdered) {
          if (draft.skippedSelectionRewrite && BARE_ADD.test(held.paragraph.trim())) {
            draft.skipped.add(held.index);
            continue;
          }
          const anchor = draft.resolver.resolveAnchor(held.paragraph, draft.lastAnchor);
          if (!anchor || skipForSelection(held.index, anchor, held.remove)) {
            continue;
          }
          const part: StoredPart = {
            index: held.index,
            anchor,
            remove: held.remove,
            text: held.text,
          };
          draft.parts.set(held.index, part);
          draft.lastAnchor = anchor;
          deltaParts.push({
            index: part.index,
            anchor: part.anchor,
            remove: part.remove,
            ...(part.text !== "" ? { textDelta: part.text } : {}),
          });
        }
      }

      for (const change of input.changes) {
        if (draft.skipped.has(change.index)) continue;
        const existingHeld = draft.held.get(change.index);
        if (existingHeld) {
          if (change.remove === true) existingHeld.remove = true;
          if (change.textDelta) existingHeld.text += change.textDelta;
          continue;
        }
        let part = draft.parts.get(change.index);
        if (!part) {
          if (change.paragraph === undefined) continue;
          if (draft.skippedSelectionRewrite && BARE_ADD.test(change.paragraph.trim())) {
            draft.skipped.add(change.index);
            continue;
          }
          if (
            draft.version === undefined &&
            !canDrawWithoutVersion(
              change.paragraph,
              change.remove === true,
              draft.resolver.emptyNote,
              draft.held.size > 0,
              draft.lastAnchor !== null,
            )
          ) {
            if (draft.resolver.hasSelection && change.remove === true) {
              draft.skippedSelectionRewrite = true;
              draft.skipped.add(change.index);
              continue;
            }
            draft.held.set(change.index, {
              index: change.index,
              paragraph: change.paragraph,
              remove: change.remove === true,
              text: change.textDelta ?? "",
            });
            continue;
          }
          const anchor = draft.resolver.resolveAnchor(change.paragraph, draft.lastAnchor);
          if (!anchor || skipForSelection(change.index, anchor, change.remove === true)) {
            continue;
          }
          part = {
            index: change.index,
            anchor,
            remove: change.remove === true,
            text: "",
          };
          draft.parts.set(change.index, part);
          draft.lastAnchor = anchor;
        } else if (change.remove === true) {
          if (draft.resolver.hasSelection) {
            draft.parts.delete(change.index);
            draft.skippedSelectionRewrite = true;
            draft.skipped.add(change.index);
            continue;
          }
          part.remove = true;
        }
        if (change.textDelta) {
          part.text += change.textDelta;
        }
        deltaParts.push({
          index: part.index,
          anchor: part.anchor,
          remove: part.remove,
          ...(change.textDelta !== undefined && change.textDelta !== ""
            ? { textDelta: change.textDelta }
            : {}),
        });
      }

      if (draft.parts.size === 0) return false;
      const orderedParts = [...draft.parts.values()].sort((a, b) => a.index - b.index);
      const nextMode = draft.resolver.modeFor(orderedParts);
      const modeChanged = draft.emitted && nextMode !== draft.mode;
      draft.mode = nextMode;

      if (deltaParts.length === 0 && !modeChanged) return false;
      revision += 1;
      draft.revision = revision;
      draft.emitted = true;
      emit({
        kind: "delta",
        draftId: draft.draftId,
        conversationId: draft.conversationId,
        mindId: draft.mindId,
        mode: draft.mode,
        revision,
        parts: deltaParts,
      });
      return true;
    },

    landing(conversationId: string, mindId: string, requestId: string, callId?: string): boolean {
      if (callId !== undefined && callId !== "") {
        const draftId = draftIdOf(conversationId, callId);
        const exact = active.get(draftId);
        if (!exact) {
          markClosed(conversationId, draftId);
          return false;
        }
        if (exact.mindId !== mindId) return false;
        return landDraft(exact, requestId);
      }

      const draftsForNote = activeFor(conversationId, mindId);
      if (draftsForNote.length === 0) return false;
      if (draftsForNote.length > 1) {
        for (const draft of draftsForNote) clearDraft(draft);
        return false;
      }
      const only = draftsForNote[0];
      return only ? landDraft(only, requestId) : false;
    },

    clearForCall(conversationId: string, mindId: string, callId?: string): void {
      if (callId !== undefined && callId !== "") {
        const draftId = draftIdOf(conversationId, callId);
        const exact = active.get(draftId);
        if (!exact) {
          markClosed(conversationId, draftId);
          return;
        }
        if (exact.mindId !== mindId) return;
        clearDraft(exact);
        return;
      }

      for (const draft of activeFor(conversationId, mindId)) {
        clearDraft(draft);
      }
    },

    clearCall(conversationId: string, callId: string): void {
      const draftId = draftIdOf(conversationId, callId);
      markClosed(conversationId, draftId);
      const draft = active.get(draftId);
      if (!draft) return;
      clearDraft(draft);
    },

    clearConversation(conversationId: string): void {
      closedByConversation.delete(conversationId);
      for (const [draftId, draft] of [...active]) {
        if (draft.conversationId !== conversationId) continue;
        active.delete(draftId);
        if (!draft.emitted) continue;
        revision += 1;
        emit({ kind: "clear", draftId, mindId: draft.mindId, revision });
      }
    },

    hasActiveFor(conversationId: string, mindId: string): boolean {
      for (const draft of active.values()) {
        if (
          draft.conversationId === conversationId &&
          draft.mindId === mindId &&
          draft.emitted &&
          draft.parts.size > 0
        ) {
          return true;
        }
      }
      return false;
    },

    snapshots(): NoteDraftSnapshot[] {
      const out: NoteDraftSnapshot[] = [];
      for (const draft of active.values()) {
        if (!draft.emitted || draft.parts.size === 0) continue;
        out.push({
          draftId: draft.draftId,
          conversationId: draft.conversationId,
          mindId: draft.mindId,
          mode: draft.mode,
          revision: draft.revision,
          parts: [...draft.parts.values()]
            .sort((a, b) => a.index - b.index)
            .map((part) => ({
              index: part.index,
              anchor: part.anchor,
              remove: part.remove,
              text: part.text,
            })),
        });
      }
      return out;
    },
  };
}

export type StreamedDrafts = ReturnType<typeof createStreamedDrafts>;

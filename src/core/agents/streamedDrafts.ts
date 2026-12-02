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
  mode: NoteDraftMode;
  resolveAnchor(paragraph: string, previous: NoteDraftAnchor | null): NoteDraftAnchor | null;
}

interface StoredPart {
  index: number;
  anchor: NoteDraftAnchor;
  remove: boolean;
  text: string;
}

interface ActiveDraft {
  draftId: string;
  conversationId: string;
  mindId: string;
  mode: NoteDraftMode;
  parts: Map<number, StoredPart>;
  lastAnchor: NoteDraftAnchor | null;
  resolveAnchor: DraftTargetResolver["resolveAnchor"];
}

export interface StreamedDraftDeltaInput {
  conversationId: string;
  callId: string;
  mindId: string;
  version?: string;
  changes: readonly OwnAiDraftChangeDelta[];
  resolveTarget: (mindId: string, version?: string) => DraftTargetResolver | null;
}

/**
 * Coordinates live Note drafts across all running own-AI conversations:
 * emits incremental `delta` events for active streams, `landing` right before a Yjs edit commits
 * (so the renderer swaps in the same ProseMirror transaction with zero flash), and `clear` on
 * refusal, error, or Stop.
 */
export function createStreamedDrafts(emit: (event: NoteDraftEvent) => void) {
  const active = new Map<string, ActiveDraft>();

  const draftIdOf = (conversationId: string, callId: string) => `${conversationId}:${callId}`;

  return {
    applyDelta(input: StreamedDraftDeltaInput): boolean {
      const draftId = draftIdOf(input.conversationId, input.callId);
      let draft = active.get(draftId);
      if (!draft) {
        const target = input.resolveTarget(input.mindId, input.version);
        if (!target) return false;
        draft = {
          draftId,
          conversationId: input.conversationId,
          mindId: input.mindId,
          mode: target.mode,
          parts: new Map(),
          lastAnchor: null,
          resolveAnchor: target.resolveAnchor,
        };
        active.set(draftId, draft);
      }

      const deltaParts: NoteDraftPart[] = [];
      for (const change of input.changes) {
        let part = draft.parts.get(change.index);
        if (!part) {
          if (change.paragraph === undefined) continue;
          const anchor = draft.resolveAnchor(change.paragraph, draft.lastAnchor);
          if (!anchor) continue;
          part = {
            index: change.index,
            anchor,
            remove: change.remove === true,
            text: "",
          };
          draft.parts.set(change.index, part);
          draft.lastAnchor = anchor;
        } else if (change.remove === true) {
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

      if (deltaParts.length === 0) return false;
      emit({
        kind: "delta",
        draftId: draft.draftId,
        conversationId: draft.conversationId,
        mindId: draft.mindId,
        mode: draft.mode,
        parts: deltaParts,
      });
      return true;
    },

    landing(conversationId: string, mindId: string, requestId: string): boolean {
      let matched = false;
      for (const [draftId, draft] of [...active]) {
        if (draft.conversationId !== conversationId || draft.mindId !== mindId) continue;
        active.delete(draftId);
        matched = true;
        emit({ kind: "landing", draftId, mindId, requestId });
      }
      return matched;
    },

    clearForMind(conversationId: string, mindId: string): void {
      for (const [draftId, draft] of [...active]) {
        if (draft.conversationId !== conversationId || draft.mindId !== mindId) continue;
        active.delete(draftId);
        emit({ kind: "clear", draftId, mindId });
      }
    },

    clearCall(conversationId: string, callId: string): void {
      const draftId = draftIdOf(conversationId, callId);
      const draft = active.get(draftId);
      if (!draft) return;
      active.delete(draftId);
      emit({ kind: "clear", draftId, mindId: draft.mindId });
    },

    clearConversation(conversationId: string): void {
      for (const [draftId, draft] of [...active]) {
        if (draft.conversationId !== conversationId) continue;
        active.delete(draftId);
        emit({ kind: "clear", draftId, mindId: draft.mindId });
      }
    },

    hasActiveFor(conversationId: string, mindId: string): boolean {
      for (const draft of active.values()) {
        if (draft.conversationId === conversationId && draft.mindId === mindId) return true;
      }
      return false;
    },

    snapshots(): NoteDraftSnapshot[] {
      return [...active.values()].map((draft) => ({
        draftId: draft.draftId,
        conversationId: draft.conversationId,
        mindId: draft.mindId,
        mode: draft.mode,
        parts: [...draft.parts.values()]
          .sort((a, b) => a.index - b.index)
          .map((part) => ({
            index: part.index,
            anchor: part.anchor,
            remove: part.remove,
            text: part.text,
          })),
      }));
    },
  };
}

export type StreamedDrafts = ReturnType<typeof createStreamedDrafts>;

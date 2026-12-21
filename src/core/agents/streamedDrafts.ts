/**
 * In-memory live Note draft store for streamed `propose_changes` inputs (#4046).
 * Holds transient per-call text only while an AI writes a call — never persisted to SQLite,
 * never written to Yjs, never synced, never in Undo, and never in Word exports.
 */

import type { NoteDraftAnchor, NoteDraftEvent, NoteDraftPart, NoteDraftSnapshot } from "../api";
import type { NoteTouch } from "../noteTouches";
import { canDrawWithoutVersion, redrawnOn, replayDrawnParts } from "./draftAnchor";
import type {
  ActiveDraft,
  HeldPart,
  StoredPart,
  StreamedDraftDeltaInput,
} from "./streamedDraftTypes";

export type { DraftTargetResolver, StreamedDraftDeltaInput } from "./streamedDraftTypes";

const BARE_ADD = /^¶\+$/;

/** Whether `anchor` is drawn over or beside a Block the User changed after the draft read it. */
const overUserEdit = (draft: ActiveDraft, anchor: NoteDraftAnchor): boolean =>
  "blockId" in anchor &&
  (draft.removedBlocks.has(anchor.blockId) ||
    (anchor.kind === "replace" && draft.changedBlocks.has(anchor.blockId)));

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

  const activeFor = (conversationId: string, mindId: string): ActiveDraft[] =>
    [...active.values()].filter(
      (draft) => draft.conversationId === conversationId && draft.mindId === mindId,
    );

  const exactDraft = (
    conversationId: string,
    mindId: string,
    callId: string,
  ): ActiveDraft | null => {
    const draftId = draftIdOf(conversationId, callId);
    const exact = active.get(draftId);
    if (!exact) {
      markClosed(conversationId, draftId);
      return null;
    }
    return exact.mindId === mindId ? exact : null;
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
        const target = input.resolveTarget(input.mindId, cleanVersion, input.versionlessInsert);
        if (!target) {
          if (cleanVersion !== undefined) markClosed(input.conversationId, draftId);
          return false;
        }
        draft = {
          draftId,
          conversationId: input.conversationId,
          mindId: input.mindId,
          ...(cleanVersion !== undefined ? { version: cleanVersion } : {}),
          ...(input.versionlessInsert ? { versionlessInsert: true } : {}),
          mode: target.modeFor([]),
          revision: 0,
          emitted: false,
          skippedSelectionRewrite: false,
          skipped: new Set(),
          parts: new Map(),
          held: new Map(),
          lastAnchor: null,
          resolver: target,
          resolveTarget: input.resolveTarget,
          changedBlocks: new Set(),
          removedBlocks: new Set(),
        };
        active.set(draftId, draft);
      }

      const deltaParts: NoteDraftPart[] = [];
      const pushDelta = (part: StoredPart, textDelta: string | undefined) => {
        deltaParts.push({
          index: part.index,
          anchor: part.anchor,
          remove: part.remove,
          ...(textDelta ? { textDelta } : {}),
        });
      };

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

      // If `version` arrived after changes were held back or drawn without one, re-check now.
      if (cleanVersion !== undefined && draft.version === undefined) {
        const nextResolver = input.resolveTarget(input.mindId, cleanVersion);
        if (!nextResolver) {
          clearDraft(draft);
          return false;
        }
        const replayed = replayDrawnParts(draft.parts.values(), nextResolver.resolveAnchor);
        if (!replayed.ok) {
          clearDraft(draft);
          return false;
        }
        let anchorCursor = replayed.lastAnchor;
        draft.lastAnchor = anchorCursor;
        draft.version = cleanVersion;
        draft.resolver = nextResolver;
        draft.changedBlocks.clear();
        draft.removedBlocks.clear();
        const heldOrdered = [...draft.held.values()].sort((a, b) => a.index - b.index);
        draft.held.clear();
        const resolved: { held: HeldPart; anchor: NoteDraftAnchor }[] = [];
        for (const held of heldOrdered) {
          if (draft.skippedSelectionRewrite && BARE_ADD.test(held.paragraph.trim())) {
            draft.skipped.add(held.index);
            continue;
          }
          const anchor = draft.resolver.resolveAnchor(held.paragraph, anchorCursor, held.remove);
          if (!anchor) {
            clearDraft(draft);
            return false;
          }
          if (skipForSelection(held.index, anchor, held.remove)) continue;
          resolved.push({ held, anchor });
          anchorCursor = anchor;
        }
        for (const { held, anchor } of resolved) {
          const part: StoredPart = {
            index: held.index,
            paragraph: held.paragraph,
            anchor,
            remove: held.remove,
            text: held.text,
          };
          draft.parts.set(held.index, part);
          draft.lastAnchor = anchor;
          pushDelta(part, part.text);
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
              draft.resolver.emptyNote || draft.versionlessInsert === true,
              draft.held.size > 0,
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
          const anchor = draft.resolver.resolveAnchor(
            change.paragraph,
            draft.lastAnchor,
            change.remove === true,
          );
          if (!anchor || overUserEdit(draft, anchor)) {
            clearDraft(draft);
            return false;
          }
          if (skipForSelection(change.index, anchor, change.remove === true)) continue;
          part = {
            index: change.index,
            paragraph: change.paragraph,
            anchor,
            remove: change.remove === true,
            text: "",
          };
          draft.parts.set(change.index, part);
          draft.lastAnchor = anchor;
        } else if (change.remove === true) {
          if (part.anchor.kind !== "replace") {
            clearDraft(draft);
            return false;
          }
          if (draft.resolver.hasSelection) {
            draft.parts.delete(change.index);
            draft.skippedSelectionRewrite = true;
            draft.skipped.add(change.index);
            continue;
          }
          part.remove = true;
        }
        if (change.textDelta) part.text += change.textDelta;
        pushDelta(part, change.textDelta);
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
        const exact = exactDraft(conversationId, mindId, callId);
        return exact ? landDraft(exact, requestId) : false;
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
        const exact = exactDraft(conversationId, mindId, callId);
        if (exact) clearDraft(exact);
        return;
      }

      for (const draft of activeFor(conversationId, mindId)) clearDraft(draft);
    },

    /**
     * Clears the drafts on `mindId` that the User's change to the Note leaves unable to land as
     * drawn. It runs on every keystroke, so it looks only at the Blocks the change touched (#4392).
     */
    noteChanged(mindId: string, touch: NoteTouch): void {
      for (const draft of [...active.values()]) {
        if (draft.mindId !== mindId) continue;
        // Drawn without a version (empty Note or versionless insert): re-check anchor and target.
        if (draft.version === undefined && draft.parts.size > 0) {
          const kept = redrawnOn(
            draft,
            draft.resolveTarget(mindId, draft.version, draft.versionlessInsert),
          );
          if (kept) Object.assign(draft, kept);
          else clearDraft(draft);
          continue;
        }
        for (const id of touch.changed) draft.changedBlocks.add(id);
        for (const id of touch.removed) draft.removedBlocks.add(id);
        if ([...draft.parts.values()].some((part) => overUserEdit(draft, part.anchor))) {
          clearDraft(draft);
        }
      }
    },

    clearCall(conversationId: string, callId: string): void {
      const draftId = draftIdOf(conversationId, callId);
      markClosed(conversationId, draftId);
      const draft = active.get(draftId);
      if (draft) clearDraft(draft);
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
      return activeFor(conversationId, mindId).some(
        (draft) => draft.emitted && draft.parts.size > 0,
      );
    },

    snapshots(): NoteDraftSnapshot[] {
      const out: NoteDraftSnapshot[] = [];
      for (const draft of active.values()) {
        if (!draft.emitted || draft.parts.size === 0) continue;
        const parts = [...draft.parts.values()]
          .sort((a, b) => a.index - b.index)
          .map(({ index, anchor, remove, text }) => ({ index, anchor, remove, text }));
        out.push({
          draftId: draft.draftId,
          conversationId: draft.conversationId,
          mindId: draft.mindId,
          mode: draft.mode,
          revision: draft.revision,
          parts,
        });
      }
      return out;
    },
  };
}

export type StreamedDrafts = ReturnType<typeof createStreamedDrafts>;

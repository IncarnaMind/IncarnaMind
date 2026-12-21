/**
 * Per-conversation live read-set state owned by IncarnaMind (#4050).
 *
 * Each Note conversation runs in its own private working folder (`<conversations>/<id>`), never
 * shared with another conversation, across all turns, compactions, restarts, and app restarts.
 * A brand-new conversation with no prior turns starts known; any prior history (after app restart),
 * any step outside IncarnaMind's Tools, or a lost-session restart in the same folder marks the
 * conversation unknown for the rest of its life — it never returns to known.
 */

import { createGivenHandles, type GivenHandles } from "./handleRepair";
import type { NoteSeenState, NoteSeenUpdate } from "./preloadNoteState";

export interface ConversationSession {
  /** True only while every turn of this conversation stayed within IncarnaMind's own Tools in this app lifetime. */
  known: boolean;
  /** Non-Library Document ids shown through our Tools in this conversation. */
  readonly documentsRead: Set<string>;
  /** The sentence handles given in this conversation in this app lifetime, known or not (#4131). */
  readonly handlesGiven: GivenHandles;
  /** Last Note version the AI saw in this live session, by mindId (#4852). */
  readonly notesSeen: Map<string, NoteSeenState>;
}

export function createConversationSessions() {
  const byId = new Map<string, ConversationSession>();
  const fresh = (known: boolean): ConversationSession => ({
    known,
    documentsRead: new Set(),
    handlesGiven: createGivenHandles(),
    notesSeen: new Map(),
  });
  return {
    /**
     * Returns this conversation's live session: an entry already in memory is kept as-is (so an
     * unknown conversation never becomes known again, and earlier reads are never dropped); an
     * entry absent from memory starts known only when the conversation has no prior turns
     * (`hadHistory === false`), and unknown after an app restart (`hadHistory === true`).
     */
    begin(conversationId: string, hadHistory: boolean): ConversationSession {
      const existing = byId.get(conversationId);
      if (existing) return existing;
      const next = hadHistory ? fresh(false) : fresh(true);
      byId.set(conversationId, next);
      return next;
    },
    /**
     * Marks a lost conversation's session unknown before starting anew in the same working folder
     * (which can still hold files or program project memory from the lost session).
     */
    restart(conversationId: string): ConversationSession {
      const existing = byId.get(conversationId);
      if (existing) {
        existing.known = false;
        existing.notesSeen.clear();
        return existing;
      }
      const unknown = fresh(false);
      byId.set(conversationId, unknown);
      return unknown;
    },
    /** Records the Note version the AI just saw in this live conversation session (#4852). */
    noteSeen(conversationId: string, mindId: string, update: NoteSeenUpdate): void {
      const existing = byId.get(conversationId);
      if (!existing || !mindId) return;
      if ("appliedFrom" in update) {
        const prev = existing.notesSeen.get(mindId);
        if (prev?.whole && prev.version === update.appliedFrom) {
          existing.notesSeen.set(mindId, { version: update.version, whole: true });
        }
        return;
      }
      existing.notesSeen.set(
        mindId,
        update.whole
          ? { version: update.version, whole: true }
          : { version: update.version, whole: false, rangeKey: update.rangeKey },
      );
    },
    /** Returns the last Note version the AI saw in this live conversation session, or null (#4852). */
    lastNoteSeen(conversationId: string, mindId: string): NoteSeenState | null {
      return byId.get(conversationId)?.notesSeen.get(mindId) ?? null;
    },
    /** Records non-empty Document ids shown in this conversation's live session. */
    noteRead(conversationId: string, documentIds: readonly string[]): void {
      const existing = byId.get(conversationId);
      if (!existing) return;
      for (const id of documentIds) {
        if (id !== "") existing.documentsRead.add(id);
      }
    },
    /** Returns this conversation's known read list, or null when earlier reads are unknown. */
    reads(conversationId: string): readonly string[] | null {
      const existing = byId.get(conversationId);
      return existing?.known ? [...existing.documentsRead] : null;
    },
    /** The sentence handles given in this conversation, kept with it until it is deleted. */
    givenHandles(conversationId: string): GivenHandles {
      const existing = byId.get(conversationId);
      if (existing) return existing.handlesGiven;
      const unknown = fresh(false);
      byId.set(conversationId, unknown);
      return unknown.handlesGiven;
    },
    /** Permanently marks a conversation's read set unknown for the life of the conversation. */
    markUnknown(conversationId: string): void {
      const existing = byId.get(conversationId);
      if (existing) {
        existing.known = false;
        return;
      }
      byId.set(conversationId, fresh(false));
    },
    /** Drops all state when a conversation is deleted. */
    delete(conversationId: string): void {
      byId.delete(conversationId);
    },
  };
}

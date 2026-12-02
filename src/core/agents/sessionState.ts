/**
 * Per-conversation live session state owned by IncarnaMind (#4050, #4057): both handed Passages
 * and observed Document reads share one notion of whether a session's beginning is known. A fresh
 * or restarted conversation is known; a resumed conversation absent from memory starts unknown
 * (nothing handed, earlier reads unknown); context compaction clears handed Passages while keeping
 * prior ref-to-passageId mappings so `read_passages` can still hand back a compacted Passage.
 */

export interface HandedPassages {
  readonly refByKey: Map<string, string>;
  readonly passageByRef: Map<string, string>;
  nextRef: number;
}

export interface ConversationSession {
  /** True only when IncarnaMind observed this session start in this app lifetime. */
  known: boolean;
  /** Non-Library Document ids shown through our Tools in this session. */
  readonly documentsRead: Set<string>;
  /** Passages handed whole in this session's checks. */
  readonly handedPassages: HandedPassages;
}

export function createHandedPassages(): HandedPassages {
  return { refByKey: new Map(), passageByRef: new Map(), nextRef: 1 };
}

export function createConversationSessions() {
  const byId = new Map<string, ConversationSession>();
  const fresh = (known: boolean): ConversationSession => ({
    known,
    documentsRead: new Set(),
    handedPassages: createHandedPassages(),
  });
  return {
    /**
     * Returns this conversation's live session: a new conversation starts known; a resumed one
     * already in memory keeps its state; a resumed one absent from memory (after an app restart)
     * starts unknown with nothing handed.
     */
    begin(conversationId: string, resume: boolean): ConversationSession {
      if (!resume) {
        const next = fresh(true);
        byId.set(conversationId, next);
        return next;
      }
      const existing = byId.get(conversationId);
      if (existing) return existing;
      const unknown = fresh(false);
      byId.set(conversationId, unknown);
      return unknown;
    },
    /** Resets state when a lost conversation starts anew under a new session id. */
    restart(conversationId: string): ConversationSession {
      const next = fresh(true);
      byId.set(conversationId, next);
      return next;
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
    /** Marks a session's read set as unknown (for example after an undeclared Tool or unknown second-order reason). */
    markUnknown(conversationId: string): void {
      const existing = byId.get(conversationId);
      if (existing) existing.known = false;
    },
    /**
     * Forgets which Passages the model still holds in context after compaction so later batches
     * send them again, while keeping `passageByRef` so `read_passages` still resolves earlier refs.
     */
    compacted(conversationId: string): void {
      byId.get(conversationId)?.handedPassages.refByKey.clear();
    },
    /** Drops all state when a conversation is deleted. */
    delete(conversationId: string): void {
      byId.delete(conversationId);
    },
  };
}

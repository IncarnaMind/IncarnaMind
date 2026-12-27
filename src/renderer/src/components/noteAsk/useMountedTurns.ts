import { createContext, useCallback, useEffect, useMemo, useState } from "react";
import type { NoteTurn } from "../../../../core/api";
import { versionsNow } from "../../../../shared/readAlike";
import { useAppStore } from "../../store";

export interface ConversationReplyContextValue {
  readonly versions: ReadonlyMap<string, string> | null;
  readonly deferredIds: ReadonlySet<string>;
  readonly promote: (turnId: string) => void;
}

/** Shared document versions and progressive mount state for all `<Reply>` turns in a conversation. */
export const ConversationReplyContext = createContext<ConversationReplyContextValue | null>(null);

/** Computes `versionsNow(documents)` and progressive older-turn mount state once for a conversation. */
export function useConversationReplyContext(
  conversationKey: string,
  turns: readonly NoteTurn[] | null,
  at: string | null,
  liveTurnIds: ReadonlySet<string>,
): ConversationReplyContextValue {
  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const versions = useMemo(() => (documents === null ? null : versionsNow(documents)), [documents]);
  const { isMounted, promote } = useMountedTurns(conversationKey, turns, at);
  return useMemo(() => {
    const deferredIds = new Set<string>();
    if (turns) {
      for (let index = 0; index < turns.length; index += 1) {
        const turn = turns[index];
        if (turn && !liveTurnIds.has(turn.id) && !isMounted(turn, index)) deferredIds.add(turn.id);
      }
    }
    return { versions, deferredIds, promote };
  }, [versions, turns, liveTurnIds, isMounted, promote]);
}

/** Conversations up to this length mount every turn's editor on frame 0 with no deferral. */
const IMMEDIATE_CONVERSATION_LIMIT = 6;
/** Newest turns always mount their full editor immediately so the bottom of the thread is ready at once. */
const IMMEDIATE_NEWEST_TURNS = 4;
/** Older turns promoted per idle slice so scrolling up or switching tabs never freezes a frame. */
const IDLE_BATCH_SIZE = 2;

const scheduleIdle = (run: () => void): (() => void) => {
  const win = typeof window !== "undefined" ? window : null;
  const ric = win && "requestIdleCallback" in win ? win.requestIdleCallback : null;
  const cic = win && "cancelIdleCallback" in win ? win.cancelIdleCallback : null;
  if (typeof ric === "function" && typeof cic === "function") {
    const id = ric(() => run(), { timeout: 600 });
    return () => cic(id);
  }
  const timer = setTimeout(run, 16);
  return () => clearTimeout(timer);
};

/**
 * Decides which conversation turns have their full TipTap `<Reply>` editor mounted now.
 * Newest turns, any jumped-to (`at`), active (`working`), or checked (`checkDoc`) turn mount on
 * frame 0; older turns show their full plain text immediately and upgrade in small idle batches.
 */
export function useMountedTurns(
  conversationKey: string,
  turns: readonly NoteTurn[] | null,
  at: string | null,
): { isMounted: (turn: NoteTurn, index: number) => boolean; promote: (turnId: string) => void } {
  const [promoted, setPromoted] = useState<{ key: string; ids: ReadonlySet<string> }>(() => ({
    key: conversationKey,
    ids: new Set(),
  }));

  const promotedIds = promoted.key === conversationKey ? promoted.ids : null;

  const isImmediate = useCallback(
    (turn: NoteTurn, index: number, total: number): boolean =>
      total <= IMMEDIATE_CONVERSATION_LIMIT ||
      index >= total - IMMEDIATE_NEWEST_TURNS ||
      turn.id === at ||
      turn.outcome === "working" ||
      (turn.checkDoc !== null && turn.checkDoc.byteLength > 0),
    [at],
  );

  const promote = useCallback(
    (turnId: string) => {
      setPromoted((prev) => {
        const base = prev.key === conversationKey ? prev.ids : new Set<string>();
        if (base.has(turnId)) return prev;
        const next = new Set(base);
        next.add(turnId);
        return { key: conversationKey, ids: next };
      });
    },
    [conversationKey],
  );

  const total = turns?.length ?? 0;

  useEffect(() => {
    if (!turns || turns.length <= IMMEDIATE_CONVERSATION_LIMIT) return;
    const remaining: string[] = [];
    for (let index = 0; index < turns.length; index += 1) {
      const turn = turns[index];
      if (!turn) continue;
      if (!isImmediate(turn, index, turns.length) && !promotedIds?.has(turn.id)) {
        remaining.push(turn.id);
      }
    }
    if (remaining.length === 0) return;
    const batch = remaining.slice(-IDLE_BATCH_SIZE);
    return scheduleIdle(() => {
      setPromoted((prev) => {
        const next = new Set(prev.key === conversationKey ? prev.ids : []);
        for (const id of batch) next.add(id);
        return { key: conversationKey, ids: next };
      });
    });
  }, [conversationKey, turns, isImmediate, promotedIds]);

  const isMounted = useCallback(
    (turn: NoteTurn, index: number): boolean =>
      isImmediate(turn, index, total) || (promotedIds?.has(turn.id) ?? false),
    [isImmediate, total, promotedIds],
  );

  return { isMounted, promote };
}

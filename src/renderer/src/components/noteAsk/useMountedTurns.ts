import {
  createContext,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { NoteTurn } from "../../../../core/api";
import { versionsNow } from "../../../../shared/readAlike";
import { useAppStore } from "../../store";

export interface ConversationReplyContextValue {
  readonly versions: ReadonlyMap<string, string> | null;
  readonly deferredIds: ReadonlySet<string>;
  readonly promote: (turnId: string) => void;
  readonly observeTurn: (turnId: string, element: HTMLElement) => () => void;
}

/** Shared document versions and progressive mount state for all `<Reply>` turns in a conversation. */
export const ConversationReplyContext = createContext<ConversationReplyContextValue | null>(null);

/** Computes `versionsNow(documents)` and progressive older-turn mount state once for a conversation. */
export function useConversationReplyContext(
  conversationKey: string,
  turns: readonly NoteTurn[] | null,
  at: string | null,
  liveTurnIds: ReadonlySet<string>,
  scrollRoot?: RefObject<HTMLElement | null>,
): ConversationReplyContextValue {
  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const versions = useMemo(() => (documents === null ? null : versionsNow(documents)), [documents]);
  const { deferredIds, promote, promoteMany } = useMountedTurns(
    conversationKey,
    turns,
    at,
    liveTurnIds,
  );

  const observerRef = useRef<IntersectionObserver | null>(null);
  const targetsRef = useRef<Map<Element, string>>(new Map());

  useEffect(() => {
    if (typeof IntersectionObserver !== "function") return;
    const root = scrollRoot?.current ?? null;
    const observer = new IntersectionObserver(
      (entries) => {
        const hit: string[] = [];
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const id = targetsRef.current.get(entry.target);
          if (id) {
            hit.push(id);
            observer.unobserve(entry.target);
            targetsRef.current.delete(entry.target);
          }
        }
        if (hit.length > 0) promoteMany(hit);
      },
      { root, rootMargin: "100% 0px" },
    );
    observerRef.current = observer;
    for (const element of targetsRef.current.keys()) observer.observe(element);
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [promoteMany, scrollRoot]);

  const observeTurn = useCallback((turnId: string, element: HTMLElement) => {
    targetsRef.current.set(element, turnId);
    observerRef.current?.observe(element);
    return () => {
      targetsRef.current.delete(element);
      observerRef.current?.unobserve(element);
    };
  }, []);

  return useMemo(
    () => ({ versions, deferredIds, promote, observeTurn }),
    [versions, deferredIds, promote, observeTurn],
  );
}

/** Conversations up to this length mount every turn's editor on frame 0 with no deferral. */
const IMMEDIATE_CONVERSATION_LIMIT = 6;
/** Newest turns always mount their full editor immediately so the bottom of the thread is ready at once. */
const IMMEDIATE_NEWEST_TURNS = 4;
/** Older turns promoted per idle slice so scrolling up or switching tabs never freezes a frame. */
const IDLE_BATCH_SIZE = 2;

const EMPTY_IDS: ReadonlySet<string> = new Set();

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

const isImmediateTurn = (
  turn: NoteTurn,
  index: number,
  total: number,
  at: string | null,
  liveTurnIds: ReadonlySet<string>,
): boolean =>
  total <= IMMEDIATE_CONVERSATION_LIMIT ||
  index >= total - IMMEDIATE_NEWEST_TURNS ||
  turn.id === at ||
  liveTurnIds.has(turn.id) ||
  turn.outcome === "working" ||
  (turn.checkDoc !== null && turn.checkDoc.byteLength > 0);

/**
 * Decides which conversation turns have their full TipTap `<Reply>` editor mounted now.
 * Newest turns, any jumped-to (`at`), active (`working`), live-trail, or checked (`checkDoc`) turn
 * mount on frame 0; older turns hold their place and mount on scroll proximity or in idle batches.
 * Any turn mounted in full stays mounted in full for the lifetime of this conversation view.
 */
export function useMountedTurns(
  conversationKey: string,
  turns: readonly NoteTurn[] | null,
  at: string | null,
  liveTurnIds: ReadonlySet<string> = EMPTY_IDS,
): {
  deferredIds: ReadonlySet<string>;
  isMounted: (turn: NoteTurn, index: number) => boolean;
  promote: (turnId: string) => void;
  promoteMany: (turnIds: readonly string[]) => void;
} {
  const [promoted, setPromoted] = useState<{ key: string; ids: ReadonlySet<string> }>(() => ({
    key: conversationKey,
    ids: new Set(),
  }));
  const everMountedRef = useRef<{ key: string; ids: Set<string> }>({
    key: conversationKey,
    ids: new Set(),
  });
  if (everMountedRef.current.key !== conversationKey) {
    everMountedRef.current = { key: conversationKey, ids: new Set() };
  }

  const promotedIds = promoted.key === conversationKey ? promoted.ids : null;

  const { deferredIds, mountedNow } = useMemo(() => {
    const deferred = new Set<string>();
    const mounted: string[] = [];
    if (turns) {
      const remembered =
        everMountedRef.current.key === conversationKey ? everMountedRef.current.ids : null;
      for (let index = 0; index < turns.length; index += 1) {
        const turn = turns[index];
        if (!turn) continue;
        if (
          remembered?.has(turn.id) ||
          promotedIds?.has(turn.id) ||
          isImmediateTurn(turn, index, turns.length, at, liveTurnIds)
        ) {
          mounted.push(turn.id);
        } else {
          deferred.add(turn.id);
        }
      }
    }
    return { deferredIds: deferred, mountedNow: mounted };
  }, [conversationKey, turns, at, liveTurnIds, promotedIds]);

  useLayoutEffect(() => {
    const remembered = everMountedRef.current.ids;
    for (const id of mountedNow) remembered.add(id);
  }, [mountedNow]);

  const promoteMany = useCallback(
    (turnIds: readonly string[]) => {
      if (turnIds.length === 0) return;
      for (const id of turnIds) everMountedRef.current.ids.add(id);
      setPromoted((prev) => {
        const base = prev.key === conversationKey ? prev.ids : new Set<string>();
        let changed = false;
        for (const id of turnIds) {
          if (!base.has(id)) {
            changed = true;
            break;
          }
        }
        if (!changed) return prev;
        const next = new Set(base);
        for (const id of turnIds) next.add(id);
        return { key: conversationKey, ids: next };
      });
    },
    [conversationKey],
  );

  const promote = useCallback((turnId: string) => promoteMany([turnId]), [promoteMany]);

  useEffect(() => {
    if (!turns || deferredIds.size === 0) return;
    const remaining: string[] = [];
    for (const turn of turns) {
      if (deferredIds.has(turn.id)) remaining.push(turn.id);
    }
    if (remaining.length === 0) return;
    const batch = remaining.slice(-IDLE_BATCH_SIZE);
    return scheduleIdle(() => promoteMany(batch));
  }, [turns, deferredIds, promoteMany]);

  const isMounted = useCallback(
    (turn: NoteTurn, _index: number): boolean => !deferredIds.has(turn.id),
    [deferredIds],
  );

  return { deferredIds, isMounted, promote, promoteMany };
}

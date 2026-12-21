/**
 * Per-turn lifecycle for closest-places pre-seeding (#4854): starts local scoped search as the
 * request is sent (beside program start and file layout), never blocks delivery if the search is
 * still running when the program is ready, and logs only duration and counts (never query text).
 */
import type { Logger } from "../adapters";
import type { NoteRequestPurpose } from "../api";
import {
  type ClosestPlacesResolveDeps,
  type ClosestPlacesResult,
  type ClosestPlacesSearchDeps,
  type ClosestSearchSnapshot,
  MAX_CLOSEST_PLACES,
  resolveClosestPlaces,
  searchClosestCandidates,
} from "./closestPlaces";
import type { ConversationReachSnapshot } from "./conversationFilesGather";
import type { HeldLayout } from "./conversationFilesPublish";

export interface ClosestPlacesEligibility {
  readonly purpose?: NoteRequestPurpose;
  readonly quote: string;
  readonly hasSelection?: boolean;
  readonly hasNarrowCheck?: boolean;
  readonly hasQuoteCheck?: boolean;
  readonly wholeNoteCheck?: boolean;
  readonly reach: ConversationReachSnapshot;
  readonly mindId: string;
}

/**
 * Every request with files in reach qualifies, except Checks and requests about a selection.
 * Never inspects the request's wording.
 */
export function shouldSearchClosestPlaces(input: ClosestPlacesEligibility): boolean {
  if (input.purpose?.kind === "check") return false;
  if (input.hasNarrowCheck || input.hasQuoteCheck || input.wholeNoteCheck) return false;
  if (input.quote !== "" || input.hasSelection === true) return false;
  if (input.reach.documentIds.size > 0) return true;
  for (const id of input.reach.mindIds) {
    if (id !== input.mindId) return true;
  }
  return false;
}

export interface ClosestPlacesTurnHandle {
  /** Signals that file layout finished so ready candidates can resolve against `savedLayout`. */
  layoutReady(): void;
  /** Non-blocking read for prompt sizing/previews without closing delivery. */
  peekIfReady(): ClosestPlacesResult | null;
  /** Non-blocking final read at prompt delivery; returns null immediately if search is not done. */
  takeIfReady(): ClosestPlacesResult | null;
  cancel(): void;
}

const NOOP_HANDLE: ClosestPlacesTurnHandle = {
  layoutReady: () => undefined,
  peekIfReady: () => null,
  takeIfReady: () => null,
  cancel: () => undefined,
};

/**
 * Starts the local scoped search immediately without awaiting it, resolving lines synchronously
 * once both the search and file layout have completed. Never logs query or Document text.
 */
export function startClosestPlacesForTurn(
  input: ClosestPlacesEligibility & {
    readonly query: string;
    readonly limit?: number;
  },
  deps: ClosestPlacesSearchDeps &
    ClosestPlacesResolveDeps & {
      savedLayout(): HeldLayout | undefined;
      reachNow?(): ConversationReachSnapshot;
      log?: Logger;
    },
): ClosestPlacesTurnHandle {
  if (!shouldSearchClosestPlaces(input) || input.query.trim() === "") return NOOP_HANDLE;

  const now = deps.nowMs ?? (() => performance.now());
  const startedAt = now();
  const limit = input.limit ?? MAX_CLOSEST_PLACES;
  let cancelled = false;
  let delivered = false;
  let layoutDone = false;
  let logged = false;
  let snapshot: ClosestSearchSnapshot | null = null;
  let resolved: ClosestPlacesResult | null | undefined;

  const logOnce = (fields: Record<string, number | boolean | string>) => {
    if (logged) return;
    logged = true;
    deps.log?.info("agents.closestPlaces.done", fields);
  };

  const resolveNow = (): ClosestPlacesResult | null => {
    if (cancelled || !layoutDone || snapshot === null) return null;
    if (resolved !== undefined) return resolved;
    const saved = deps.savedLayout();
    const liveReach = deps.reachNow?.() ?? input.reach;
    const result = resolveClosestPlaces(snapshot, saved, liveReach, deps, limit);
    resolved = result.places.length > 0 ? result : null;
    return resolved;
  };

  void Promise.resolve()
    .then(() =>
      searchClosestCandidates(
        { query: input.query, mindId: input.mindId, reach: input.reach },
        deps,
      ),
    )
    .then(
      (result) => {
        if (cancelled || delivered) return;
        snapshot = result;
        if (layoutDone) resolveNow();
      },
      (error: unknown) => {
        if (cancelled) return;
        deps.log?.warn("agents.closestPlaces.failed", {
          error: error instanceof Error ? error.name : "unknown",
        });
        snapshot = {
          candidates: [],
          unsearchedCount: 0,
          durationMs: Math.max(0, now() - startedAt),
        };
      },
    );

  return {
    layoutReady() {
      layoutDone = true;
      if (snapshot !== null && !cancelled && !delivered) resolveNow();
    },

    peekIfReady() {
      return resolveNow();
    },

    takeIfReady() {
      if (cancelled) return null;
      delivered = true;
      if (snapshot === null || !layoutDone) {
        logOnce({
          ready: false,
          places: 0,
          durationMs: Math.round(Math.max(0, now() - startedAt)),
        });
        return null;
      }
      const result = resolveNow();
      logOnce({
        ready: true,
        places: result?.places.length ?? 0,
        unsearched: snapshot.unsearchedCount,
        durationMs: Math.round(snapshot.durationMs),
      });
      return result;
    },

    cancel() {
      cancelled = true;
    },
  };
}

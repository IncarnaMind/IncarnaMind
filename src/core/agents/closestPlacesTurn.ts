/**
 * Per-turn lifecycle for closest-places pre-seeding (#4854): starts local scoped search as the
 * request is sent (beside program start and file layout), never blocks delivery if the search is
 * still running when the program is ready, and logs only duration and counts (never query text).
 */
import type { Logger } from "../adapters";
import type { NoteRequestPurpose, SearchScope } from "../api";
import type { Database } from "../storage";
import {
  type ClosestPlacesResolveDeps,
  type ClosestPlacesResult,
  type ClosestPlacesSearchDeps,
  type ClosestSearchSnapshot,
  type NoteMarkdownCopy,
  resolveClosestPlaces,
  searchClosestCandidates,
} from "./closestPlaces";
import type { ConversationReachSnapshot } from "./conversationFilesGather";
import type { ConversationFilesSyncDeps, HeldLayout } from "./conversationFilesPublish";
import { looksLikeWholeNoteCheck } from "./noteRequestPrompt";

/** What the closest places are looked up for: a request, unless it is a Check or about a selection. */
interface ClosestPlacesAsked {
  readonly mindId: string;
  readonly purpose?: NoteRequestPurpose;
  readonly quote: string;
  readonly hasSelection?: boolean;
  readonly hasNarrowCheck?: boolean;
  readonly hasQuoteCheck?: boolean;
  readonly wholeNoteCheck?: boolean;
}

interface ClosestPlacesInReach extends ClosestPlacesAsked {
  readonly reach: ConversationReachSnapshot;
}

export interface ClosestPlacesTurnRequest extends ClosestPlacesAsked {
  readonly conversationId: string;
  readonly pairingId: string;
  readonly query: string;
  readonly scope?: SearchScope;
  readonly allDocuments?: boolean;
}

/** What a request sent while another runs asks for: it is about the whole Note, with no selection. */
export const sentPlacesRequest = (
  conversationId: string,
  pairingId: string,
  entry: Pick<ClosestPlacesTurnRequest, "mindId" | "scope" | "purpose"> & {
    readonly words?: string;
    readonly narrow?: unknown;
    readonly quoteCheck?: unknown;
  },
  allDocuments: boolean,
): ClosestPlacesTurnRequest => ({
  conversationId,
  pairingId,
  mindId: entry.mindId,
  query: entry.words ?? "",
  scope: entry.scope,
  allDocuments,
  purpose: entry.purpose,
  quote: "",
  hasNarrowCheck: Boolean(entry.narrow),
  hasQuoteCheck: Boolean(entry.quoteCheck),
  wholeNoteCheck: looksLikeWholeNoteCheck(entry.words ?? ""),
});

/**
 * Every request with files in reach qualifies, except Checks and requests about a selection.
 * Never inspects the request's wording.
 */
export function shouldSearchClosestPlaces(input: ClosestPlacesInReach): boolean {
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
 * against the live layout and reach at preview/delivery time. Never logs query or Document text.
 */
export function startClosestPlacesForTurn(
  input: ClosestPlacesInReach & { readonly query: string },
  deps: ClosestPlacesSearchDeps &
    ClosestPlacesResolveDeps & {
      savedLayout(): HeldLayout | undefined;
      reachNow?(): ConversationReachSnapshot;
      log?: Logger;
    },
): ClosestPlacesTurnHandle {
  if (!shouldSearchClosestPlaces(input) || input.query.trim() === "") return NOOP_HANDLE;

  const startedAt = performance.now();
  const elapsed = () => Math.max(0, performance.now() - startedAt);
  let cancelled = false;
  let delivered = false;
  let layoutDone = false;
  let logged = false;
  let snapshot: ClosestSearchSnapshot | null = null;

  const logOnce = (fields: Record<string, number | boolean | string>) => {
    if (logged) return;
    logged = true;
    deps.log?.info("agents.closestPlaces.done", fields);
  };

  // Always validate against the current saved layout, live reach, and live document hashes/note
  // text so a file that changed or left reach before prompt delivery is updated or omitted (#4854).
  const resolveNow = (): ClosestPlacesResult | null => {
    if (cancelled || !layoutDone || snapshot === null) return null;
    return resolveClosestPlaces(
      snapshot,
      deps.savedLayout(),
      deps.reachNow?.() ?? input.reach,
      deps,
    );
  };

  void Promise.resolve()
    .then(() => searchClosestCandidates(input, deps))
    .then(
      (result) => {
        if (cancelled || delivered) return;
        snapshot = result;
      },
      (error: unknown) => {
        if (cancelled) return;
        deps.log?.warn("agents.closestPlaces.failed", {
          error: error instanceof Error ? error.name : "unknown",
        });
        snapshot = {
          mindId: input.mindId,
          candidates: [],
          searchedDocumentIds: new Set(),
          searchedMindIds: new Set(),
          durationMs: elapsed(),
        };
      },
    );

  return {
    layoutReady() {
      layoutDone = true;
    },

    peekIfReady() {
      const result = resolveNow();
      return result && result.places.length > 0 ? result : null;
    },

    takeIfReady() {
      if (cancelled) return null;
      delivered = true;
      if (snapshot === null || !layoutDone) {
        logOnce({
          ready: false,
          places: 0,
          durationMs: Math.round(elapsed()),
        });
        return null;
      }
      const resolved = resolveNow();
      const result = resolved && resolved.places.length > 0 ? resolved : null;
      logOnce({
        ready: true,
        places: result?.places.length ?? 0,
        unsearched: resolved?.unsearchedCount ?? 0,
        durationMs: Math.round(snapshot.durationMs),
      });
      return result;
    },

    cancel() {
      cancelled = true;
    },
  };
}

export interface ClosestPlacesCoreDeps {
  documents: { closestPassages?: ClosestPlacesSearchDeps["searchDocuments"] };
  mindIndex?: { searchScoped?: ClosestPlacesSearchDeps["searchNotes"] };
}

/** Wires `startClosestPlaces` onto `createCoreConversationFilesHooks` (#4854). */
export function wireClosestPlaces(
  deps: { db: Database; adapters: { log?: Logger } } & ClosestPlacesCoreDeps,
  sync: { saved(conversationId: string): HeldLayout | undefined } | null,
  syncDeps: ConversationFilesSyncDeps | null,
  readNoteCopy: (mindId: string) => NoteMarkdownCopy,
) {
  const searchDocuments = deps.documents.closestPassages;
  if (!sync || !syncDeps || !searchDocuments) return undefined;
  return (request: ClosestPlacesTurnRequest): ClosestPlacesTurnHandle => {
    const { conversationId, pairingId, mindId, scope, allDocuments } = request;
    const reachNow = () => syncDeps.reach(pairingId, mindId, scope, allDocuments);
    return startClosestPlacesForTurn(
      { ...request, reach: reachNow() },
      {
        searchDocuments,
        searchNotes: deps.mindIndex?.searchScoped,
        readUnits: syncDeps.readUnits,
        speakersOf: syncDeps.speakersOf,
        readFallbackPassages: syncDeps.readFallbackPassages,
        currentDocumentHash: (documentId) =>
          deps.db.get<{ content_hash: string }>(
            "SELECT content_hash FROM documents WHERE id = ? AND deleted_at IS NULL AND file_status <> 'missing'",
            [documentId],
          )?.content_hash ?? null,
        readNoteCopy,
        savedLayout: () => sync.saved(conversationId),
        reachNow,
        log: deps.adapters.log,
      },
    );
  };
}

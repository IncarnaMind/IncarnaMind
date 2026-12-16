import { isListedMind } from "../../shared/listedMinds";
import type { Logger } from "../adapters";
import type { CoreEventListener, CoreEventName, SearchScope, Unsubscribe } from "../api";
import type { Database } from "../storage";
import {
  CONVERSATION_FILES_IDLE_MS,
  type ConversationFilesAdapter,
} from "./conversationFilesAdapter";
import { syncItemsOf } from "./conversationFilesAssemble";
import type { ConversationReachOptions } from "./conversationFilesReach";
import type {
  ConversationFilesSync,
  ConversationFilesSyncDeps,
  ConversationReachSnapshot,
} from "./conversationFilesSync";

/** How long changes are gathered before one pass per conversation (#4392). */
export const REACH_SETTLE_MS = 100;

/** How long a failed clear waits before it is tried once more and, failing, reported. */
export const CLEAR_RETRY_MS = 1_000;

/** A conversation laid out in an earlier run, as the next start finds it (#4392). */
export interface LaidOutConversation {
  readonly conversationId: string;
  /** The Note and program it belongs to; null once the conversation is gone. */
  readonly owner: { readonly pairingId: string; readonly mindId: string } | null;
  readonly lastUsedAt: number | undefined;
}

/**
 * Takes text the User took away from the connected AI out of every conversation's copies within
 * moments of the change, whether a request is running or not (#4392): after each change that can
 * narrow reach, one pass per laid-out conversation, behind any layout of it already running,
 * keeps only the copies its program may still read. Kept copies are neither renamed nor rewritten.
 */
export function createConversationFilesReachWatch(deps: {
  readonly sync: ConversationFilesSync;
  readonly source: ConversationFilesSyncDeps;
  readonly agents: {
    /**
     * What the program may read for this Note at all, with no Search scope given: a narrower
     * scope takes nothing away, so a running request keeps those copies until the next one.
     */
    conversationReach(
      pairingId: string,
      mindId: string,
      options?: ConversationReachOptions,
    ): ConversationReachSnapshot;
  };
  readonly resolveScope?: (scope: SearchScope, mindId: string) => readonly string[] | null;
  /** Conversations with a request running now: their copies are taken away first. */
  readonly activeConversationIds?: () => ReadonlySet<string>;
  /** Whether a program may hold copies now: consent given and Local mode off. */
  readonly mayHoldFiles?: (pairingId: string) => boolean;
  /**
   * Copies taken away stayed after a clear and its retry: the User is told. The pairing is
   * unknown for a conversation whose Note or program is gone.
   */
  readonly onClearFailed?: (pairingId: string | undefined, error: unknown) => void;
  readonly lifetime?: AbortSignal;
  readonly settleMs?: number;
  readonly adapters?: { readonly log?: Logger };
}) {
  const { sync, source } = deps;
  const lifetime = deps.lifetime ?? new AbortController().signal;
  const log = deps.adapters?.log;
  const queued = new Set<string>();
  let lane: Promise<void> = Promise.resolve();
  const chains = new Map<string, Promise<void>>();
  const atStart = new Map<string, Promise<void>>();
  let started: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Conversations whose copies a clear failed to remove, by pairing, cleared again each pass. */
  const failing = new Map<string, string | undefined>();

  const narrow = async (conversationId: string): Promise<void> => {
    await sync.whenPrepared(conversationId);
    const saved = sync.saved(conversationId);
    if (!saved || lifetime.aborted) return;
    // What may be read now, not what the change asked when the pass was queued: a change undone
    // meanwhile, such as a deletion restored at once or a Folder shared again, takes nothing (#4392).
    const reach = deps.agents.conversationReach(saved.pairingId, saved.mindId, {
      allDocuments: true,
      ...(deps.resolveScope && { resolveScopeDocs: deps.resolveScope }),
    });
    const liveDocuments = new Set(source.documents().map((doc) => doc.id));
    const listedNotes = new Set(
      source
        .minds()
        .filter(isListedMind)
        .map((mind) => mind.id),
    );
    const keep = ({ documentId, mindId }: { documentId?: string; mindId?: string }) =>
      documentId !== undefined
        ? liveDocuments.has(documentId) && reach.documentIds.has(documentId)
        : mindId !== undefined && listedNotes.has(mindId) && reach.mindIds.has(mindId);
    const kept = saved.plan.narrowed(keep);
    if (
      kept.entries.length === saved.plan.entries.length &&
      kept.indexText === saved.plan.indexText
    ) {
      return;
    }
    const next = saved.plan.narrowed(keep, reach);
    const renderIndex = (sizes: ReadonlyMap<string, number>) => next.renderIndex(sizes);
    if (source.store.remove) {
      const keptPaths = new Set([
        ...next.entries.map((entry) => entry.relPath),
        ...next.listings.map((listing) => listing.relPath),
      ]);
      const gone = [...saved.plan.entries, ...saved.plan.listings]
        .map((each) => each.relPath)
        .filter((relPath) => !keptPaths.has(relPath));
      await source.store.remove(
        conversationId,
        gone,
        next.listings,
        renderIndex,
        saved.libraryDir,
        saved.usedAt,
      );
    } else {
      const items = syncItemsOf(next, (entry) =>
        entry.kind === "document"
          ? sync.readDocumentText(entry.documentId)
          : source.readNoteText(entry.mindId, reach.documentIds),
      );
      await source.store.sync(conversationId, items, renderIndex, saved.libraryDir, saved.usedAt);
    }
    sync.replacePlan(conversationId, saved.plan, next);
  };

  /**
   * Clears what could not be narrowed. The clear is marked first so a quit or a failure leaves it
   * for the next start and the sweep; a failure is tried once more, then told to the User, and
   * the conversation is kept to be cleared again at each later pass (#4392).
   */
  const clearOrKeep = async (conversationId: string, pairingId: string | undefined) => {
    await source.store.markPendingClear?.(conversationId).catch((error: unknown) => {
      log?.warn("agents.conversationFiles.markPendingClearFailed", { error: nameOf(error) });
    });
    let error: unknown = null;
    for (let attempt = 0; attempt < 2 && !lifetime.aborted; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, CLEAR_RETRY_MS));
      try {
        await sync.clear(conversationId);
        failing.delete(conversationId);
        return;
      } catch (caught) {
        error = caught;
      }
    }
    if (lifetime.aborted) return;
    log?.warn("agents.conversationFiles.clearAfterNarrowFailed", { error: nameOf(error) });
    const known = failing.has(conversationId);
    failing.set(conversationId, pairingId ?? failing.get(conversationId));
    if (!known) deps.onClearFailed?.(pairingId, error);
  };

  const narrowOrClear = async (conversationId: string): Promise<void> => {
    if (failing.has(conversationId) && !sync.saved(conversationId)) {
      await clearOrKeep(conversationId, failing.get(conversationId));
      return;
    }
    failing.delete(conversationId);
    const pairingId = sync.saved(conversationId)?.pairingId;
    try {
      await narrow(conversationId);
    } catch (error) {
      log?.warn("agents.conversationFiles.narrowFailed", { error: nameOf(error) });
      // Copies we could not narrow are removed whole; the next request lays them out again.
      await clearOrKeep(conversationId, pairingId);
    }
  };

  const schedule = (conversationId: string): Promise<void> => {
    if (queued.has(conversationId)) return chains.get(conversationId) ?? Promise.resolve();
    queued.add(conversationId);
    const run = (chains.get(conversationId) ?? Promise.resolve()).then(() => {
      queued.delete(conversationId);
      return lifetime.aborted ? undefined : narrowOrClear(conversationId);
    });
    chains.set(conversationId, run);
    void run.then(() => {
      if (chains.get(conversationId) === run) chains.delete(conversationId);
    });
    return run;
  };

  /**
   * One conversation at a time, the conversation in use first: one with a request running or
   * being laid out, then the most recently used, so its copies go before the rest's (#4392). A
   * conversation still being laid out is not waited for; its pass follows its layout.
   */
  const passInOrder = (ids: readonly string[]) => {
    const active = deps.activeConversationIds?.() ?? new Set<string>();
    const inFlight = sync.inFlightIds();
    const inUse = (id: string) => active.has(id) || inFlight.has(id);
    const ordered = [...ids].sort(
      (a, b) =>
        Number(inUse(b)) - Number(inUse(a)) ||
        (sync.saved(b)?.usedAt ?? 0) - (sync.saved(a)?.usedAt ?? 0),
    );
    lane = lane
      .then(async () => {
        for (const id of ordered) {
          if (lifetime.aborted) return;
          const run = schedule(id);
          if (!inFlight.has(id)) await run;
        }
      })
      .catch((error: unknown) => {
        log?.warn("agents.conversationFiles.narrowFailed", { error: nameOf(error) });
      });
  };

  const startOne = async (laidOut: LaidOutConversation): Promise<void> => {
    const { conversationId, owner } = laidOut;
    const idleMs = source.store.bounds?.idleMs ?? CONVERSATION_FILES_IDLE_MS;
    const idle = (source.nowMs?.() ?? Date.now()) - (laidOut.lastUsedAt ?? 0) >= idleMs;
    // Idle copies are the sweep's; a conversation whose Note or program is gone keeps nothing.
    if (idle) return;
    if (!owner) {
      await clearOrKeep(conversationId, undefined);
      return;
    }
    try {
      if (deps.mayHoldFiles?.(owner.pairingId) ?? true) {
        await sync.prepare(conversationId, owner.pairingId, owner.mindId, undefined, undefined, {
          usedAt: laidOut.lastUsedAt,
        });
      } else {
        await clearOrKeep(conversationId, owner.pairingId);
      }
    } catch (error) {
      log?.warn("agents.conversationFiles.startPassFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  };

  return {
    /** Something that can narrow reach changed: Documents, Folders, Notes or a program's sharing. */
    changed(): void {
      if (lifetime.aborted || timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (lifetime.aborted) return;
        // A first layout still running has no plan yet; its pass waits for it.
        passInOrder([...new Set([...sync.plannedIds(), ...sync.inFlightIds(), ...failing.keys()])]);
      }, deps.settleMs ?? REACH_SETTLE_MS);
      (timer as { unref?: () => void }).unref?.();
    },

    /**
     * Brings the copies an earlier run left up to date before any request of theirs reads them,
     * so what was taken away while the app was closing is gone at the next start.
     */
    start(load: () => Promise<readonly LaidOutConversation[]>): void {
      started = load().then(
        (laidOut) => {
          for (const each of laidOut) atStart.set(each.conversationId, startOne(each));
        },
        (error: unknown) => {
          log?.warn("agents.conversationFiles.startPassFailed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        },
      );
    },

    /** Settles once the start pass for this conversation, if any, is done. */
    async ready(conversationId: string): Promise<void> {
      await started;
      await atStart.get(conversationId);
    },

    close(): void {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

export type ConversationFilesReachWatch = ReturnType<typeof createConversationFilesReachWatch>;

export interface ReachEvents {
  on<E extends CoreEventName>(event: E, listener: CoreEventListener<E>): Unsubscribe;
}

/** Changes after which a Document or Note may have left a conversation's reach (#4392). */
const NARROWING_EVENTS = [
  "documents.removed",
  "documents.moved",
  "documents.tagged",
  "library.changed",
  "library.assignments",
  "linkedFolders.changed",
  "minds.changed",
  "agents.changed",
] as const;

export async function laidOutConversations(
  db: Database,
  store: ConversationFilesAdapter | undefined,
): Promise<LaidOutConversation[]> {
  const records = (await store?.laidOut?.()) ?? [];
  return records.map((record) => {
    // Its Note, and every other Note it was asked from, must still be there: a deletion whose
    // clear was cut short leaves the conversation's row live (#4392).
    const row = record.pendingClear
      ? undefined
      : db.get<{ pairing_id: string; mind_id: string }>(
          `SELECT c.pairing_id, c.mind_id FROM own_ai_conversations c
           JOIN minds m ON m.id = c.mind_id AND m.deleted_at IS NULL
           WHERE c.id = ? AND c.deleted_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM own_ai_conversation_notes n
               LEFT JOIN minds o ON o.id = n.mind_id
               WHERE n.conversation_id = c.id AND n.deleted_at IS NULL
                 AND (o.id IS NULL OR o.deleted_at IS NOT NULL)
             )`,
          [record.key],
        );
    return {
      conversationId: record.key,
      owner: row ? { pairingId: row.pairing_id, mindId: row.mind_id } : null,
      lastUsedAt: record.lastUsedAt,
    };
  });
}

/** Starts the watch on the core's events and its pass over what an earlier run left. */
export function wireReachWatch(
  watch: ConversationFilesReachWatch,
  events: ReachEvents,
  lifetime: AbortSignal,
  load: () => Promise<readonly LaidOutConversation[]>,
): void {
  for (const name of NARROWING_EVENTS) events.on(name, () => watch.changed());
  lifetime.addEventListener("abort", () => watch.close(), { once: true });
  watch.start(load);
}

const nameOf = (error: unknown) => (error instanceof Error ? error.name : "unknown");

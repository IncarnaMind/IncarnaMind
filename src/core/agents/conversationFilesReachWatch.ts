import { isListedMind } from "../../shared/listedMinds";
import type { Logger } from "../adapters";
import type { CoreEventListener, CoreEventName, SearchScope, Unsubscribe } from "../api";
import type { Database } from "../storage";
import type { FilesWork } from "./conversationFilesWork";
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
  /** Whether a program may hold copies now: consent given and Local mode off. */
  readonly mayHoldFiles?: (pairingId: string) => boolean;
  /**
   * Copies taken away stayed after a clear and its retry: the User is told. The pairing is
   * unknown for a conversation whose Note or program is gone.
   */
  readonly onClearFailed?: (pairingId: string | undefined, error: unknown) => void;
  readonly lifetime?: AbortSignal;
  /** Aborted once the files start closing: a pass waiting on its timer runs at once (#1741). */
  readonly filesClosing?: AbortSignal;
  /** Where a pass is followed from the moment it is queued, so a quit waits for it (#1741). */
  readonly filesWork?: FilesWork;
  readonly settleMs?: number;
  readonly adapters?: { readonly log?: Logger };
}) {
  const { sync, source } = deps;
  const lifetime = deps.lifetime ?? new AbortController().signal;
  const log = deps.adapters?.log;
  /** What each queued pass must look at: reach again, or only Documents known to be deleted. */
  const queued = new Map<string, Pending>();
  let gathering: Pending | null = null;
  const chains = new Map<string, Promise<void>>();
  const atStart = new Map<string, Promise<void>>();
  let started: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let passQueued: (() => void) | null = null;
  /** Conversations whose copies a clear failed to remove, by pairing, cleared again each pass. */
  const failing = new Map<string, string | undefined>();

  const narrow = async (conversationId: string, pending: Pending): Promise<void> => {
    await sync.whenPrepared(conversationId);
    const saved = sync.saved(conversationId);
    if (!saved || lifetime.aborted) return;
    // Working reach out again takes tens of milliseconds a conversation; a deletion names its own.
    const reach = pending.reach
      ? deps.agents.conversationReach(saved.pairingId, saved.mindId, {
          allDocuments: true,
          ...(deps.resolveScope && { resolveScopeDocs: deps.resolveScope }),
        })
      : null;
    const liveDocuments = reach && new Set(source.documents().map((doc) => doc.id));
    const listedNotes =
      reach &&
      new Set(
        source
          .minds()
          .filter(isListedMind)
          .map((mind) => mind.id),
      );
    const keep = ({ documentId, mindId }: { documentId?: string; mindId?: string }) =>
      documentId !== undefined
        ? !pending.deleted.has(documentId) &&
          (!reach || (liveDocuments?.has(documentId) === true && reach.documentIds.has(documentId)))
        : !reach ||
          (mindId !== undefined && listedNotes?.has(mindId) === true && reach.mindIds.has(mindId));
    const kept = saved.plan.narrowed(keep);
    if (
      kept.entries.length === saved.plan.entries.length &&
      kept.indexText === saved.plan.indexText
    ) {
      return;
    }
    const next = reach ? saved.plan.narrowed(keep, reach) : kept;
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
          ? sync.readDocumentText(entry.documentId, entry.notRead)
          : source.readNoteText(entry.mindId, reach?.documentIds ?? new Set()),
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

  const narrowOrClear = async (conversationId: string, pending: Pending): Promise<void> => {
    if (failing.has(conversationId) && !sync.saved(conversationId)) {
      await clearOrKeep(conversationId, failing.get(conversationId));
      return;
    }
    failing.delete(conversationId);
    const pairingId = sync.saved(conversationId)?.pairingId;
    try {
      await narrow(conversationId, pending);
    } catch (error) {
      log?.warn("agents.conversationFiles.narrowFailed", { error: nameOf(error) });
      // Copies we could not narrow are removed whole; the next request lays them out again.
      await clearOrKeep(conversationId, pairingId);
    }
  };

  const schedule = (conversationId: string, pass: Pending): Promise<void> => {
    const waiting = queued.get(conversationId);
    if (waiting) {
      merge(waiting, pass);
      return chains.get(conversationId) ?? Promise.resolve();
    }
    queued.set(conversationId, { reach: pass.reach, deleted: new Set(pass.deleted) });
    const run = (chains.get(conversationId) ?? Promise.resolve()).then(() => {
      const pending = queued.get(conversationId);
      queued.delete(conversationId);
      return lifetime.aborted || !pending ? undefined : narrowOrClear(conversationId, pending);
    });
    chains.set(conversationId, run);
    void run.then(() => {
      if (chains.get(conversationId) === run) chains.delete(conversationId);
    });
    return run;
  };

  /** Runs the pass waiting on its timer now; each conversation's part is followed by its id. */
  const runQueued = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    const pass = gathering;
    gathering = null;
    const queuedDone = passQueued;
    passQueued = null;
    try {
      if (lifetime.aborted || !pass) return;
      // A first layout still running has no plan yet; its pass waits for it.
      const ids = [...sync.plannedIds(), ...sync.inFlightIds(), ...failing.keys()];
      for (const id of new Set(ids)) {
        const run = schedule(id, pass);
        if (deps.filesWork) void deps.filesWork.track(run, id);
      }
    } finally {
      queuedDone?.();
    }
  };
  deps.filesClosing?.addEventListener("abort", runQueued, { once: true });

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
    /**
     * Something that can narrow reach changed: Folders, Notes or a program's sharing, or only
     * these Documents were deleted.
     */
    changed(deletedDocumentIds?: readonly string[]): void {
      if (lifetime.aborted) return;
      gathering ??= { reach: false, deleted: new Set() };
      merge(gathering, { reach: !deletedDocumentIds, deleted: new Set(deletedDocumentIds) });
      if (deps.filesClosing?.aborted) {
        runQueued();
        return;
      }
      if (timer) return;
      if (deps.filesWork) {
        void deps.filesWork.track(
          new Promise<void>((done) => {
            passQueued = done;
          }),
        );
      }
      timer = setTimeout(runQueued, deps.settleMs ?? REACH_SETTLE_MS);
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
      passQueued?.();
      passQueued = null;
    },
  };
}

interface Pending {
  reach: boolean;
  readonly deleted: Set<string>;
}

const merge = (into: Pending, from: Pending) => {
  into.reach ||= from.reach;
  for (const id of from.deleted) into.deleted.add(id);
};

export type ConversationFilesReachWatch = ReturnType<typeof createConversationFilesReachWatch>;

export interface ReachEvents {
  on<E extends CoreEventName>(event: E, listener: CoreEventListener<E>): Unsubscribe;
}

/** Changes after which a Document or Note may have left a conversation's reach (#4392). */
const NARROWING_EVENTS = [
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
  lifetime?: AbortSignal,
): Promise<LaidOutConversation[]> {
  const records = (await store?.laidOut?.()) ?? [];
  // The database may have closed while the records were read (#1741).
  if (lifetime?.aborted) return [];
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
  events.on("documents.removed", (ids) => watch.changed(ids));
  lifetime.addEventListener("abort", () => watch.close(), { once: true });
  watch.start(load);
}

const nameOf = (error: unknown) => (error instanceof Error ? error.name : "unknown");

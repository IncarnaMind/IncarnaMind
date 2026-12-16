import { isListedMind } from "../../shared/listedMinds";
import type { Logger } from "../adapters";
import type { CoreEventListener, CoreEventName, Unsubscribe } from "../api";
import type { Database } from "../storage";
import {
  CONVERSATION_FILES_IDLE_MS,
  type ConversationFilesAdapter,
} from "./conversationFilesAdapter";
import { syncItemsOf } from "./conversationFilesAssemble";
import type {
  ConversationFilesSync,
  ConversationFilesSyncDeps,
  ConversationReachSnapshot,
} from "./conversationFilesSync";

/** How long changes are gathered before one pass per conversation (#4392). */
export const REACH_SETTLE_MS = 100;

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
      chosenScope: null,
      explicitScopeDocs: null,
    ): ConversationReachSnapshot;
  };
  /** Whether a program may hold copies now: consent given and Local mode off. */
  readonly mayHoldFiles?: (pairingId: string) => boolean;
  readonly lifetime?: AbortSignal;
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

  const narrow = async (conversationId: string, pending: Pending): Promise<void> => {
    await sync.whenPrepared(conversationId);
    const saved = sync.saved(conversationId);
    if (!saved || lifetime.aborted) return;
    // Working reach out again takes tens of milliseconds a conversation; a deletion names its own.
    const reach = pending.reach
      ? deps.agents.conversationReach(saved.pairingId, saved.mindId, null, null)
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
          ? sync.readDocumentText(entry.documentId)
          : source.readNoteText(entry.mindId, reach?.documentIds ?? new Set()),
      );
      await source.store.sync(conversationId, items, renderIndex, saved.libraryDir, saved.usedAt);
    }
    sync.replacePlan(conversationId, saved.plan, next);
  };

  const narrowOrClear = async (conversationId: string, pending: Pending): Promise<void> => {
    try {
      await narrow(conversationId, pending);
    } catch (error) {
      log?.warn("agents.conversationFiles.narrowFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      // Copies we could not narrow are removed whole; the next request lays them out again.
      await sync.clear(conversationId).catch((clearError: unknown) => {
        log?.warn("agents.conversationFiles.clearAfterNarrowFailed", {
          error: clearError instanceof Error ? clearError.name : "unknown",
        });
      });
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

  const startOne = async (laidOut: LaidOutConversation): Promise<void> => {
    const { conversationId, owner } = laidOut;
    const idleMs = source.store.bounds?.idleMs ?? CONVERSATION_FILES_IDLE_MS;
    const idle = (source.nowMs?.() ?? Date.now()) - (laidOut.lastUsedAt ?? 0) >= idleMs;
    // Gone conversations and idle copies are the start-up sweep's, which checks folders first.
    if (!owner || idle) return;
    try {
      if (deps.mayHoldFiles?.(owner.pairingId) ?? true) {
        await sync.prepare(
          conversationId,
          owner.pairingId,
          owner.mindId,
          undefined,
          undefined,
          laidOut.lastUsedAt,
        );
      } else {
        await sync.clear(conversationId);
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
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        const pass = gathering;
        gathering = null;
        if (lifetime.aborted || !pass) return;
        // A first layout still running has no plan yet; its pass waits for it.
        for (const id of new Set([...sync.plannedIds(), ...sync.inFlightIds()])) {
          void schedule(id, pass);
        }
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
): Promise<LaidOutConversation[]> {
  const records = (await store?.laidOut?.()) ?? [];
  return records.map((record) => {
    const row = record.pendingClear
      ? undefined
      : db.get<{ pairing_id: string; mind_id: string }>(
          "SELECT pairing_id, mind_id FROM own_ai_conversations WHERE id = ? AND deleted_at IS NULL",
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

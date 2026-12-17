import { isListedMind } from "../../shared/listedMinds";
import type { Logger } from "../adapters";
import type { CoreEventListener, CoreEventName, SearchScope, Unsubscribe } from "../api";
import { CONVERSATION_FILES_IDLE_MS } from "./conversationFilesAdapter";
import { syncItemsOf } from "./conversationFilesAssemble";
import type { LaidOutConversation } from "./conversationFilesLaidOut";
import { copyTextInPages } from "./conversationFilesPagedText";
import type { ConversationReachOptions } from "./conversationFilesReach";
import type { RunningLayout } from "./conversationFilesRegistry";
import type {
  ConversationFilesSync,
  ConversationFilesSyncDeps,
  ConversationReachSnapshot,
} from "./conversationFilesSync";
import type { FilesWork } from "./conversationFilesWork";

/** How long changes are gathered before one pass per conversation (#4392). */
export const REACH_SETTLE_MS = 100;

/** How long a failed clear waits before it is tried once more and, failing, reported. */
export const CLEAR_RETRY_MS = 1_000;

/**
 * Takes text the User took away from the connected AI out of every conversation's copies within
 * moments of the change, whether a request is running or not (#4392): after each change that can
 * narrow reach, one pass per laid-out conversation, in its lane behind every layout and clear
 * asked for before, keeps only the copies its program may still read. Kept copies are neither
 * renamed nor rewritten.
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
  const queued = new Set<string>();
  let lane: Promise<void> = Promise.resolve();
  const chains = new Map<string, Promise<void>>();
  const atStart = new Map<string, Promise<void>>();
  let started: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let passQueued: (() => void) | null = null;
  /** Conversations whose copies a clear failed to remove, by pairing, cleared again each pass. */
  const failing = new Map<string, string | undefined>();

  /**
   * What the program may read now, not what the change asked when the pass was queued: a change
   * undone meanwhile, such as a deletion restored at once or a Folder shared again, takes nothing
   * (#4392).
   */
  const readableNow = (pairingId: string, mindId: string) => {
    const reach = deps.agents.conversationReach(pairingId, mindId, {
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
    return { reach, keep };
  };

  /** What the program may read of the copies on disk now, and whether that is less than they hold. */
  const narrowing = (saved: Saved) => {
    const { reach, keep } = readableNow(saved.pairingId, saved.mindId);
    const kept = saved.plan.narrowed(keep);
    const changes =
      kept.entries.length !== saved.plan.entries.length || kept.indexText !== saved.plan.indexText;
    return { reach, keep, changes };
  };

  /**
   * Whether the change takes away a copy on disk, which the layout running now would leave until
   * it ends, or something that layout lays out (#4392).
   */
  const takesAway =
    (conversationId: string) =>
    (layout: RunningLayout): boolean => {
      const saved = sync.saved(conversationId);
      if (saved && narrowing(saved).changes) return true;
      const { keep } = readableNow(layout.pairingId, layout.mindId);
      return (
        [...(layout.documentIds ?? [])].some((documentId) => !keep({ documentId })) ||
        [...(layout.mindIds ?? [])].some((mindId) => !keep({ mindId }))
      );
    };

  const narrow = async (conversationId: string): Promise<void> => {
    const saved = sync.saved(conversationId);
    if (!saved || lifetime.aborted) return;
    const { reach, keep, changes } = narrowing(saved);
    if (!changes) return;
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
      const items = syncItemsOf(
        next,
        (entry) =>
          entry.kind === "document"
            ? sync.readDocumentText(entry.documentId, entry.notRead)
            : source.readNoteText(entry.mindId, reach.documentIds),
        (entry, pace) => copyTextInPages(source, entry, pace),
      );
      await source.store.sync(conversationId, items, renderIndex, saved.libraryDir, saved.usedAt);
    }
    sync.replacePlan(conversationId, saved.plan, next);
  };

  /**
   * Clears what could not be narrowed, marked first by the clear so a quit or a failure leaves it
   * for the next start and the sweep; a failure is tried once more, then told to the User, and
   * the conversation is kept to be cleared again at each later pass (#4392).
   */
  const clearOrKeep = async (
    conversationId: string,
    pairingId: string | undefined,
    inTurn = false,
  ) => {
    let error: unknown = null;
    for (let attempt = 0; attempt < 2 && !lifetime.aborted; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, CLEAR_RETRY_MS));
      try {
        await (inTurn ? sync.clearInTurn(conversationId) : sync.clear(conversationId));
        failing.delete(conversationId);
        return;
      } catch (caught) {
        error = caught;
      }
    }
    if (lifetime.aborted) return;
    log?.warn("agents.conversationFiles.clearAfterNarrowFailed", { error: nameOf(error) });
    // Copies that may not be read are left: what waits behind lays out none among them.
    if (inTurn) sync.cancelAsked(conversationId);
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
    const before = sync.saved(conversationId)?.pairingId;
    // A layout ahead in the lane would hold it until it ends; it stops instead, and runs again
    // after the narrowing, keeping what it wrote that may still be read (#4392).
    const turnCame = sync.removalWaits(conversationId, { takesAway: takesAway(conversationId) });
    try {
      await sync.inLane(conversationId, async () => {
        turnCame();
        try {
          await sync.inSlot(() => narrow(conversationId));
        } catch (error) {
          log?.warn("agents.conversationFiles.narrowFailed", { error: nameOf(error) });
          // Copies we could not narrow are removed whole, in this turn: a layout waiting behind
          // lays them out again after the clear. A first layout has its pairing only once done.
          await clearOrKeep(conversationId, sync.saved(conversationId)?.pairingId ?? before, true);
        }
      });
    } finally {
      turnCame();
    }
  };

  const schedule = (conversationId: string): Promise<void> => {
    // A pass already waiting for the lane holds this one back; the layout ahead is asked now.
    sync.changedMeanwhile(conversationId);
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
   * A conversation in use, with a request running or being laid out, is passed over at once, so
   * its copies never wait behind a pass over the rest; the rest go one at a time, the most recently
   * used first (#4392). A conversation being laid out has its pass after its layout.
   */
  const passInOrder = (ids: readonly string[]) => {
    const rest: string[] = [];
    for (const id of sync.byUse(ids)) {
      if (sync.inUse(id)) void deps.filesWork?.track(schedule(id), id);
      else rest.push(id);
    }
    lane = lane
      .then(async () => {
        for (const id of rest) {
          if (lifetime.aborted) return;
          await schedule(id);
        }
      })
      .catch((error: unknown) => {
        log?.warn("agents.conversationFiles.narrowFailed", { error: nameOf(error) });
      });
    for (const id of rest) void deps.filesWork?.track(lane, id);
  };

  /** Runs the pass waiting on its timer now. */
  const runQueued = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    const queuedDone = passQueued;
    passQueued = null;
    // A first layout still running has no plan yet; its pass waits for it.
    const ids = () => [...sync.plannedIds(), ...sync.inFlightIds(), ...failing.keys()];
    try {
      if (!lifetime.aborted && queuedDone) passInOrder([...new Set(ids())]);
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
    /** Something that can narrow reach changed: Documents, Folders, Notes or a program's sharing. */
    changed(): void {
      if (lifetime.aborted || timer) return;
      const queuedPass = new Promise<void>((done) => {
        passQueued = done;
      });
      void deps.filesWork?.track(queuedPass);
      if (deps.filesClosing?.aborted) {
        runQueued();
        return;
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

export type ConversationFilesReachWatch = ReturnType<typeof createConversationFilesReachWatch>;

type Saved = NonNullable<ReturnType<ConversationFilesSync["saved"]>>;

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

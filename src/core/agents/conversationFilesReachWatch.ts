import { isListedMind } from "../../shared/listedMinds";
import type { Logger } from "../adapters";
import type { SearchScope } from "../api";
import { CONVERSATION_FILES_IDLE_MS } from "./conversationFilesAdapter";
import { gonePathsOf, syncItemsOf } from "./conversationFilesAssemble";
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
  const [queued, pendingRest] = [new Set<string>(), new Set<string>()];
  let drainingRest: Promise<void> | null = null;
  const [chains, atStart] = [new Map<string, Promise<void>>(), new Map<string, Promise<void>>()];
  let started: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let passQueued: (() => void) | null = null;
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
    let liveDocs: Set<string> | null = null;
    let listedNotes: Set<string> | null = null;
    const keep = ({ documentId, mindId }: { documentId?: string; mindId?: string }) => {
      if (documentId !== undefined) {
        if (!reach.documentIds.has(documentId)) return false;
        liveDocs ??= new Set(source.documents().map((doc) => doc.id));
        return liveDocs.has(documentId);
      }
      if (mindId === undefined || !reach.mindIds.has(mindId)) return false;
      if (!listedNotes) {
        listedNotes = new Set(
          source
            .minds()
            .filter(isListedMind)
            .map((mind) => mind.id),
        );
      }
      return listedNotes.has(mindId);
    };
    return { reach, keep };
  };

  /** What the program may read of the copies on disk now, and whether that is less than they hold. */
  const narrowing = (saved: Saved) => {
    const { reach, keep } = readableNow(saved.pairingId, saved.mindId);
    const kept = saved.plan.narrowed(keep);
    return {
      reach,
      keep,
      changes:
        kept.entries.length !== saved.plan.entries.length ||
        kept.indexText !== saved.plan.indexText,
    };
  };

  /** Whether the change takes away a copy on disk or something that layout lays out (#4392). */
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
    const { store } = source;
    if (store.remove) {
      const gone = gonePathsOf(saved.plan, next);
      await store.remove(
        conversationId,
        gone,
        next.listings,
        renderIndex,
        saved.libraryDir,
        saved.usedAt,
      );
    } else {
      const readEntry = (entry: (typeof next.entries)[number]) =>
        entry.kind === "document"
          ? sync.readDocumentText(entry.documentId, entry.notRead)
          : source.readNoteText(entry.mindId, reach.documentIds);
      const items = syncItemsOf(next, readEntry, (entry, pace) =>
        copyTextInPages(source, entry, pace),
      );
      await store.sync(conversationId, items, renderIndex, saved.libraryDir, saved.usedAt);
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
    void run.then(() => chains.get(conversationId) === run && chains.delete(conversationId));
    return run;
  };

  /**
   * A conversation in use, with a request running or being laid out, is passed over at once, so
   * its copies never wait behind a pass over the rest; the rest go one at a time, the most recently
   * used first (#4392). A conversation being laid out has its pass after its layout.
   */
  const drainRest = (): Promise<void> => {
    if (drainingRest) return drainingRest;
    let run: Promise<void> | null = null;
    run = (async () => {
      try {
        while (!lifetime.aborted && pendingRest.size > 0) {
          const next = sync.byUse([...pendingRest])[0];
          if (!next) break;
          pendingRest.delete(next);
          await schedule(next);
        }
      } catch (error) {
        log?.warn("agents.conversationFiles.narrowFailed", { error: nameOf(error) });
      } finally {
        if (drainingRest === run) drainingRest = null;
        if (!lifetime.aborted && pendingRest.size > 0) void drainRest();
      }
    })();
    drainingRest = run;
    return run;
  };

  const passInOrder = (ids: readonly string[]) => {
    const rest: string[] = [];
    for (const id of sync.byUse(ids)) {
      if (sync.inUse(id)) void deps.filesWork?.track(schedule(id), id);
      else rest.push(id);
    }
    if (rest.length === 0) return;
    for (const id of rest) {
      pendingRest.add(id);
    }
    const drain = drainRest();
    for (const id of rest) void deps.filesWork?.track(drain, id);
  };

  /** Runs the pass waiting on its timer now. */
  const runQueued = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    const queuedDone = passQueued;
    passQueued = null;
    // A first layout still running has no plan yet; its pass waits for it.
    try {
      if (!lifetime.aborted && queuedDone) {
        passInOrder([...new Set([...sync.plannedIds(), ...sync.inFlightIds(), ...failing.keys()])]);
      }
    } finally {
      queuedDone?.();
    }
  };
  deps.filesClosing?.addEventListener("abort", runQueued, { once: true });

  const startOne = async (laidOut: LaidOutConversation): Promise<void> => {
    const { conversationId, owner } = laidOut;
    const idleMs = source.store.bounds?.idleMs ?? CONVERSATION_FILES_IDLE_MS;
    if ((source.nowMs?.() ?? Date.now()) - (laidOut.lastUsedAt ?? 0) >= idleMs) return;
    if (!owner) return clearOrKeep(conversationId, undefined);
    try {
      if (deps.mayHoldFiles?.(owner.pairingId) ?? true) {
        await sync.prepare(conversationId, owner.pairingId, owner.mindId, undefined, undefined, {
          usedAt: laidOut.lastUsedAt,
        });
      } else await clearOrKeep(conversationId, owner.pairingId);
    } catch (error) {
      log?.warn("agents.conversationFiles.startPassFailed", { error: nameOf(error) });
    }
  };

  const close = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    passQueued?.();
    passQueued = null;
  };
  return {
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
    start(load: () => Promise<readonly LaidOutConversation[]>): void {
      started = load().then(
        (laidOut) => {
          for (const each of laidOut) atStart.set(each.conversationId, startOne(each));
        },
        (error: unknown) =>
          log?.warn("agents.conversationFiles.startPassFailed", { error: nameOf(error) }),
      );
    },
    async ready(conversationId: string): Promise<void> {
      await started;
      await atStart.get(conversationId);
    },
    close,
  };
}

export type ConversationFilesReachWatch = ReturnType<typeof createConversationFilesReachWatch>;
export { type ReachEvents, wireReachWatch } from "./conversationFilesReachEvents";

type Saved = NonNullable<ReturnType<ConversationFilesSync["saved"]>>;

const nameOf = (error: unknown) => (error instanceof Error ? error.name : "unknown");

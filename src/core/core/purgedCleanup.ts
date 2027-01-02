import { forgetGonePlaces } from "../forgetPurged";
import type { Stage35 } from "./setupOwnAiConversations";

const DAY_MS = 24 * 60 * 60 * 1000;
const HELD_CLOCK_RETRY_MS = 60_000;

export type PurgedCleanupContext = Pick<
  Stage35,
  | "adapters"
  | "agents"
  | "aiUse"
  | "canvases"
  | "citedIn"
  | "citedPages"
  | "closingWork"
  | "db"
  | "documentLive"
  | "documents"
  | "events"
  | "keptDecks"
  | "layouts"
  | "lifetime"
  | "meetings"
  | "mindsChanged"
  | "now"
  | "ownAiConversations"
  | "recentlyDeleted"
  | "retention"
  | "sources"
  | "transcripts"
  | "webPages"
  | "wordImports"
>;

/**
 * Removes on-disk files and working state for items deleted permanently, shared by user-triggered
 * `deletePermanently` and the daily 30-day expiry cleanup. Returns the Mind ids whose Meeting
 * files could not be removed yet.
 */
export async function dropPurgedFiles(
  ctx: PurgedCleanupContext,
  purgedMindIds: readonly string[],
  options?: { ignoreErrors?: boolean; reportError?: (error: unknown) => void },
): Promise<string[]> {
  const {
    adapters,
    canvases,
    closingWork,
    db,
    documentLive,
    documents,
    keptDecks,
    lifetime,
    meetings,
    now,
    ownAiConversations,
    sources,
    transcripts,
    webPages,
    wordImports,
  } = ctx;
  const reportError =
    options?.reportError ??
    ((error: unknown) => console.error("Removing files of deleted items failed.", error));
  const attempt = <T>(step: () => T, fallback: T): T => {
    if (!options?.ignoreErrors) return step();
    try {
      return step();
    } catch (error) {
      reportError(error);
      return fallback;
    }
  };
  const settle = (step: () => Promise<unknown> | undefined) => {
    const promise = attempt(step, undefined);
    return promise && options?.ignoreErrors ? promise.catch(reportError) : promise;
  };
  const notRemoved = attempt(() => meetings.dropPurged(), []);
  const removals: (Promise<unknown> | undefined)[] = [
    settle(() => webPages.dropPurged()),
    settle(() => sources.dropPurged()),
    settle(() => wordImports.dropPurged()),
    settle(() => documents.dropPurged()),
    settle(() => canvases.dropPurged()),
    settle(() => ownAiConversations.dropPurged()),
    ...purgedMindIds.map((mindId) => settle(() => adapters.requestTraces?.remove(mindId))),
  ];
  for (const removal of removals) {
    if (removal) closingWork.track(removal);
  }
  await Promise.all(removals);
  const decks = settle(() => keptDecks.dropGone(documentLive, undefined, lifetime.signal));
  if (decks) await closingWork.track(decks);
  if (!lifetime.signal.aborted) {
    attempt(() => transcripts?.dropPurged(), undefined);
    attempt(() => forgetGonePlaces(db, now()), undefined);
  }
  return notRemoved;
}

/**
 * Runs the same 30-day Recently deleted expiry that startup runs once a day while the app stays
 * open and on system wake, then cleans up purged files on disk without forcing an immediate
 * Library copy.
 */
export function createDailyPurgeCleanup(ctx: PurgedCleanupContext) {
  const {
    agents,
    aiUse,
    citedIn,
    citedPages,
    events,
    layouts,
    lifetime,
    mindsChanged,
    now,
    recentlyDeleted,
    retention,
  } = ctx;
  const reportError = (error: unknown) =>
    console.error("Deleting what waited 30 days in Recently deleted failed.", error);

  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | null = null;
  let rerun = false;
  let nextRunAt = Date.parse(now()) + DAY_MS;

  const clampNext = (nowMs: number) => {
    if (nextRunAt - nowMs > DAY_MS) nextRunAt = nowMs + DAY_MS;
  };

  const runNow = () => {
    if (closed || lifetime.signal.aborted) return;
    if (inFlight) {
      rerun = true;
      return;
    }
    let purgedMinds: string[] = [];
    try {
      const purged = recentlyDeleted.expire();
      purgedMinds = purged.mind;
      const withTabs = [...purged.mind, ...purged.canvas];
      if (withTabs.length > 0) {
        layouts.forgetClosed(withTabs);
        aiUse.forget(withTabs);
        citedIn.forget(withTabs);
      }
      if (purged.document.length > 0) mindsChanged();
      if (Object.values(purged).some((ids) => ids.length > 0)) {
        events.emit("deleted.changed", null);
      }
    } catch (error) {
      reportError(error);
    }
    for (const step of [agents.forgetGone, retention.forgetReleased, citedPages.forgetGone]) {
      try {
        step();
      } catch (error) {
        reportError(error);
      }
    }
    inFlight = dropPurgedFiles(ctx, purgedMinds, { ignoreErrors: true, reportError })
      .then(() => undefined, reportError)
      .finally(() => {
        inFlight = null;
        if (rerun && !closed && !lifetime.signal.aborted) {
          rerun = false;
          runNow();
        }
      });
  };

  const runIfDue = () => {
    const nowMs = Date.parse(now());
    clampNext(nowMs);
    if (nowMs < nextRunAt) return;
    nextRunAt = nowMs + DAY_MS;
    runNow();
  };

  const schedule = (fromTimer = false) => {
    clearTimeout(timer);
    if (closed || lifetime.signal.aborted) return;
    const nowMs = Date.parse(now());
    clampNext(nowMs);
    const remaining = nextRunAt - nowMs;
    const delay =
      fromTimer && remaining > 0
        ? Math.max(remaining, HELD_CLOCK_RETRY_MS)
        : Math.max(1, remaining);
    timer = setTimeout(() => {
      runIfDue();
      schedule(true);
    }, delay);
    timer.unref?.();
  };

  schedule();

  return {
    awake(): void {
      if (closed || lifetime.signal.aborted) return;
      runIfDue();
      schedule();
    },
    close(): void {
      closed = true;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

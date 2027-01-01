/** The whole checks going on now, whoever runs them, and what each was asked for (#5063). */
import type { CheckItemStart, OwnAiCheckStart } from "../../api";
import type { CheckItemsOptions } from "./checkItemsOptions";
import type { AskedOfCheck, CheckGoingOn } from "./itemTypes";

const PLAIN: AskedOfCheck = { again: false, added: false, allDocuments: false };
const EVERYTHING: AskedOfCheck = { again: true, added: true, allDocuments: true };

/** Whether a check asked for `going` also does what `asked` asks. */
const covers = (going: AskedOfCheck, asked: AskedOfCheck): boolean =>
  (going.again || !asked.again) &&
  (going.again || going.added || !asked.added) &&
  (going.allDocuments || !asked.allDocuments);

export const abortOf = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });

export function createChecksGoingOn(
  options: Pick<
    CheckItemsOptions,
    "cancel" | "ownAi" | "inConversation" | "runningBuiltIn" | "noModelSetUp"
  >,
) {
  /** The app's runs of files' checks, by target: Stop finds them by the item. */
  const inApp = new Map<string, CheckGoingOn & { requestId: string }>();
  /** What a press asked of the User's own AI, by its run; one asked in a conversation is a plain one. */
  const askedOwnAi = new WeakMap<object, AskedOfCheck>();

  const goingOn = (targetId: string): CheckGoingOn | undefined => {
    const own = options.ownAi.checkInProgress(targetId);
    if (own) return { asked: askedOwnAi.get(own) ?? PLAIN, ended: own.result };
    const run = inApp.get(targetId) ?? options.inConversation()?.wholeInProgress(targetId);
    if (run) return run;
    // A Note's check on IncarnaMind's model, which the window follows and says is running.
    const inWindow = options.runningBuiltIn().some((each) => each.mindId === targetId);
    return inWindow ? { asked: EVERYTHING, ended: Promise.resolve() } : undefined;
  };

  return {
    /**
     * Whether a check that goes on does what the press asks. One that was asked for less, or is
     * being stopped, is waited out first, with the presses before this one, so its own can start.
     */
    async does(
      targetId: string,
      asked: AskedOfCheck,
      stop: AbortSignal,
      earlierOver: () => Promise<void>,
    ): Promise<boolean> {
      for (;;) {
        const going = stop.aborted ? undefined : goingOn(targetId);
        if (!going) return false;
        if (!going.isStopping?.() && covers(going.asked, asked)) return true;
        // One that couldn't start is over too; the press that asked for it says why.
        await Promise.race([going.ended.catch(() => undefined), abortOf(stop)]);
        await earlierOver();
      }
    },

    /** Presses the target's check on the User's own AI: a new one, or the one that goes on. */
    onOwnAi(
      targetId: string,
      pairingId: string | undefined,
      asked: AskedOfCheck,
    ): Promise<OwnAiCheckStart> {
      const before = options.ownAi.checkInProgress(targetId);
      const start = options.ownAi.check(targetId, pairingId, asked.again, asked.allDocuments);
      const run = options.ownAi.checkInProgress(targetId);
      if (run && run !== before) askedOwnAi.set(run, asked);
      return start;
    },

    /** Follows the app's run of a file's check to its end. */
    async onApp<T>(
      targetId: string,
      { requestId, ...asked }: AskedOfCheck & { requestId: string },
      stop: AbortSignal,
      check: () => Promise<T>,
    ): Promise<T> {
      const { promise: ended, resolve: end } = Promise.withResolvers<void>();
      const run = { requestId, asked, ended, isStopping: () => stop.aborted };
      inApp.set(targetId, run);
      try {
        return await check();
      } finally {
        if (inApp.get(targetId) === run) inApp.delete(targetId);
        end();
      }
    },

    appRunOf: (targetId: string): string | undefined => inApp.get(targetId)?.requestId,

    /** Stops every check running on `targetId`, built-in or on the User's own AI. */
    stopTarget(targetId: string, stopOptions?: { keepQueued?: boolean }): void {
      const app = inApp.get(targetId)?.requestId;
      if (app !== undefined) options.cancel(app);
      for (const run of options.runningBuiltIn()) {
        if (run.mindId === targetId) options.cancel(run.requestId);
      }
      options.ownAi.stop(targetId);
      options.inConversation()?.stopWhole(targetId, stopOptions);
    },

    /** Returns the cancelled/stopped `CheckItemStart` matching whether the built-in model runs. */
    async cancelledStart(targetId: string | null, pairingId?: string): Promise<CheckItemStart> {
      let inApp = pairingId === undefined;
      if (inApp) {
        try {
          inApp = !(await options.noModelSetUp());
        } catch {
          inApp = true;
        }
      }
      return inApp
        ? { kind: "app", targetId: targetId ?? "", result: { kind: "cancelled" } }
        : { kind: "own-ai", targetId: targetId ?? "", start: { kind: "stopped" } };
    },

    /** The targets IncarnaMind's own model checks now. */
    targetsOnApp: (): string[] => [
      ...inApp.keys(),
      ...options.runningBuiltIn().map((run) => run.mindId),
    ],
  };
}

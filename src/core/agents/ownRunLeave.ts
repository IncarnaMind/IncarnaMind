import type { OwnAiEnd, OwnAiRunner } from "../adapters";
import { type CheckShare, hasUnlanded } from "../answers/checks/judgedOutside";

/** Why a run's signal aborted, when its check has all it needs of it: no stop, and no failure. */
export const LAST_REPORT_IN = new DOMException("The run's last report is in.", "AbortError");

/**
 * Ends a check's run at a report that leaves it nothing to do (#4036): answered, its program would
 * send its AI the whole session once more, for one closing line nobody reads.
 */
export function createRunLeave(options: {
  /** Aborted when the check, or this run of it, is stopped. */
  stopped: AbortSignal;
  /** Whether the run's program can be ended while it waits for its report's answer. */
  endable: boolean;
  share: CheckShare | undefined;
  /** The tasks this run drew. */
  tasks: ReadonlySet<string>;
}) {
  const left = new AbortController();
  let over: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    over = resolve;
  });
  return {
    left: () => left.signal.aborted,
    /** Resolves once the program has ended, or at once where the report is to be answered. */
    async nothingAsked(): Promise<void> {
      if (!options.endable || !options.share || options.stopped.aborted) return;
      if (hasUnlanded(options.share, options.tasks)) return;
      left.abort(LAST_REPORT_IN);
      await ended;
    },
    async run(
      runner: OwnAiRunner,
      request: Omit<Parameters<OwnAiRunner["run"]>[0], "signal">,
    ): Promise<OwnAiEnd> {
      const finished: OwnAiEnd = { kind: "finished", reply: "" };
      try {
        const end = await runner.run({
          ...request,
          signal: AbortSignal.any([options.stopped, left.signal]),
        });
        return left.signal.aborted ? finished : end;
      } catch (error) {
        if (left.signal.aborted) return finished;
        throw error;
      } finally {
        over();
      }
    },
  };
}

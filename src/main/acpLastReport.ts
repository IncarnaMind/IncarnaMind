import { LAST_REPORT_IN } from "../core/agents/ownRunLeave";

/**
 * What ends a sealed check's program: `run` aborting, at once. But at the end of its last report
 * a program that keeps its sessions only has its turn cancelled, which sends its AI nothing, and
 * has `withinMs` to delete the session itself: a second start of it to do that takes seconds
 * (#4036). `cancelTurn`: whether there is such a turn, now cancelled.
 */
export function endingOf(
  run: AbortSignal,
  over: AbortSignal,
  withinMs: number,
  cancelTurn: () => boolean,
): AbortSignal {
  const ending = new AbortController();
  const end = () => ending.abort(run.reason);
  const onAbort = () => {
    if (run.reason !== LAST_REPORT_IN || !cancelTurn()) {
      end();
      return;
    }
    const timer = setTimeout(end, withinMs);
    timer.unref?.();
    over.addEventListener("abort", () => clearTimeout(timer), { once: true });
  };
  if (run.aborted) end();
  else run.addEventListener("abort", onAbort, { once: true, signal: over });
  return ending.signal;
}

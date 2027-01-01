import { object } from "./agentCommand";
import { entryBytes, type KeptBytes } from "./keptBytes";

/**
 * What Claude Code 2.1.332 says of the work it puts in the background (#3897): `task_started` with
 * `is_backgrounded` for a helper agent or a command it started so, `background_tasks_changed` with
 * every task running now, and `task_notification` once one has ended. It answers an ended task's
 * result in a turn of its own in the same process, begun by `system/init`, or in the turn going,
 * where it comes in as a replayed message; either way with that task's run as the `origin`. A task
 * it stopped itself is never answered. Two tasks that end together are both told before it takes
 * either up: it answers the first with an empty result, then both in one turn, named for the second.
 */
export function backgroundWork(kept: KeptBytes) {
  const running = new Set<string>();
  const started = new Set<string>();
  // Each ended task's run not yet answered, and those brought into the turn going.
  const unanswered = new Set<string>();
  let replayed = new Set<string>();
  // Kept from messages that don't count whole: each id counts as it is kept (#3955).
  const keep = (into: Set<string>, id: string) => {
    if (into.has(id)) return;
    into.add(id);
    kept.add(id);
  };
  const runOf = (origin: Record<string, unknown>) =>
    origin.kind === "task-notification" && typeof origin.runId === "string" ? origin.runId : null;
  return {
    hear(msg: Record<string, unknown>) {
      if (msg.type !== "system") return;
      if (msg.subtype === "background_tasks_changed" && Array.isArray(msg.tasks)) {
        running.clear();
        let bytes = 0;
        for (const task of msg.tasks.map(object)) {
          if (typeof task.task_id !== "string" || running.has(task.task_id)) continue;
          running.add(task.task_id);
          bytes += entryBytes(task.task_id);
        }
        kept.hold("background tasks", bytes);
      } else if (
        msg.subtype === "task_started" &&
        msg.is_backgrounded === true &&
        msg.owned_by_subagent !== true &&
        typeof msg.task_id === "string"
      ) {
        keep(started, msg.task_id);
      } else if (
        msg.subtype === "task_notification" &&
        typeof msg.task_id === "string" &&
        started.has(msg.task_id) &&
        typeof msg.run_id === "string" &&
        msg.status !== "stopped"
      ) {
        keep(unanswered, msg.run_id);
      } else if (msg.subtype === "init") {
        replayed = new Set();
      }
    },
    /** A replayed message that brings an ended task's result into the turn going. */
    taken(origin: Record<string, unknown>) {
      const run = runOf(origin);
      if (run !== null) keep(replayed, run);
    },
    /** A result answers the run it names, and those brought into its turn. */
    answered(origin: Record<string, unknown>) {
      const run = runOf(origin);
      if (run !== null) unanswered.delete(run);
      for (const each of replayed) unanswered.delete(each);
      replayed = new Set();
    },
    running: () => running.size > 0,
    /** Whether a result is still to come for what it started: one runs, or one ended unanswered. */
    goesOn: () => running.size > 0 || unanswered.size > 0,
  };
}

/**
 * A result with the words of those before it that were read on past (#3897). One whose own words
 * can't be read stays as it came, for its reader to fall back on what the User watched (#5179).
 */
export const joinedResult = (
  result: Record<string, unknown>,
  replies: string[],
): Record<string, unknown> =>
  replies.length === 0 && typeof result.result !== "string"
    ? result
    : { ...result, result: replies.join("\n\n"), replies };

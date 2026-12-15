import type { WorkerJob } from "./processing";

/**
 * Picks the next job from the processor's queue: a text job (#2216), a web page's (#128), or a
 * live or just-saved meeting Transcript's (`priority`, #462) first; while held, those or any other
 * Transcript's (#136, #3055) only; otherwise the first job in line.
 */
export function takeNextJob(queue: WorkerJob[], held: boolean): WorkerJob | undefined {
  const urgent = queue.findIndex(
    (job) =>
      job.task === "text" ||
      (job.task === "process" && (job.kind === "web" || job.priority === true)),
  );
  if (urgent !== -1) return queue.splice(urgent, 1)[0];
  if (held) {
    const transcript = queue.findIndex(
      (job) => job.task === "process" && job.kind === "transcript",
    );
    return transcript === -1 ? undefined : queue.splice(transcript, 1)[0];
  }
  return queue.shift();
}

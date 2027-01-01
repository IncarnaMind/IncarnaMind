import type { ProcessingJob, WorkerJob } from "./processing";

const isAlone = (job: WorkerJob) =>
  (job.task === "process" || job.task === "metadata") && job.alone === true;

/**
 * Picks the next job from the processor's queue: a text job (#2216), a web page's (#128), or a
 * live or just-saved meeting Transcript's (`priority`, #462) first; while held, or while one of
 * `under` way is read `alone`, those or any other Transcript's (#136, #3055) only; otherwise the
 * first job in line, one read `alone` last and only while no other is read.
 */
export function takeNextJob(
  queue: WorkerJob[],
  held: boolean,
  under: readonly { job: WorkerJob }[],
): WorkerJob | undefined {
  const urgent = queue.findIndex(
    (job) =>
      job.task === "text" ||
      (job.task === "process" && (job.kind === "web" || job.priority === true)),
  );
  if (urgent !== -1) return queue.splice(urgent, 1)[0];
  if (held || under.some(({ job }) => isAlone(job))) {
    const transcript = queue.findIndex(
      (job) => job.task === "process" && job.kind === "transcript",
    );
    return transcript === -1 ? undefined : queue.splice(transcript, 1)[0];
  }
  const next = queue.findIndex((job) => !isAlone(job));
  if (next !== -1) return queue.splice(next, 1)[0];
  return under.some(({ job }) => job.task !== "table") ? undefined : queue.shift();
}

/** Picks the next job that writes nothing: a text the User waits for. */
export function takeTextJob(queue: WorkerJob[]): WorkerJob | undefined {
  const at = queue.findIndex((job) => job.task === "text");
  return at === -1 ? undefined : queue.splice(at, 1)[0];
}

/** Upgrades an already-queued processing job for `documentId` to priority in place (#462). */
export function prioritizeQueuedJob(queue: WorkerJob[], documentId: string): boolean {
  const job = queue.find((each) => each.task === "process" && each.documentId === documentId);
  if (job?.task !== "process") return false;
  job.priority = true;
  return true;
}

/** Reports whether `documentId` has a running, queued, or absent processing job (#462). */
export function jobStateOf(
  queue: readonly WorkerJob[],
  scansWaiting: ReadonlyArray<{ readonly job: WorkerJob }>,
  running: Iterable<{ readonly job: WorkerJob; readonly cancelled: boolean }>,
  documentId: string,
): "idle" | "queued" | "running" {
  const its = (job: WorkerJob) => job.task === "process" && job.documentId === documentId;
  for (const run of running) {
    if (its(run.job) && !run.cancelled) return "running";
  }
  if (queue.some(its) || scansWaiting.some((each) => its(each.job))) return "queued";
  return "idle";
}

/** Whether a Document's job is on a worker and not waiting its turn in the scan lane. */
export function isReading(
  running: Iterable<{
    readonly job: WorkerJob;
    readonly cancelled: boolean;
    readonly lane: string;
  }>,
  documentId: string,
): boolean {
  for (const run of running) {
    const its = run.job.task === "process" && run.job.documentId === documentId;
    if (its && !run.cancelled && run.lane !== "waiting") return true;
  }
  return false;
}

/** Inserts a waiting scan ahead of those that already read their first pages. */
export function insertScanWaiting(
  scansWaiting: { job: ProcessingJob; stopping: boolean; headRead: boolean }[],
  entry: { job: ProcessingJob; stopping: boolean; headRead: boolean },
): void {
  const after = entry.headRead ? -1 : scansWaiting.findIndex((each) => each.headRead);
  if (after === -1) scansWaiting.push(entry);
  else scansWaiting.splice(after, 0, entry);
}

/** Removes a waiting processing job for `documentId` from `queue`, if present. */
export function removeQueuedJob(queue: WorkerJob[], documentId: string): void {
  const index = queue.findIndex((job) => job.task === "process" && job.documentId === documentId);
  if (index !== -1) queue.splice(index, 1);
}

/** Removes a paused scan waiting for the scan lane, returning its entry if found. */
export function removeWaitingScan<
  T extends { readonly job: ProcessingJob; readonly stopping: boolean },
>(scansWaiting: T[], documentId: string): T | undefined {
  const index = scansWaiting.findIndex(
    (each) => !each.stopping && each.job.documentId === documentId,
  );
  return index === -1 ? undefined : scansWaiting.splice(index, 1)[0];
}

const GIB = 2 ** 30;

/**
 * How many scans are read at once: two where the computer has the cores and memory, so one
 * scan's next page is drawn while another's is read, and one elsewhere. The model reads one
 * page at a time either way.
 */
export function scansAtOnce(cores: number, memoryBytes: number): number {
  return cores >= 8 && memoryBytes >= 16 * GIB ? 2 : 1;
}

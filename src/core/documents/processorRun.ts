import type { Worker } from "node:worker_threads";
import type { DocumentKind } from "../api";
import type { WorkerJob } from "./processing";

/** A reading worker thread, as the processor keeps it. */
export interface WorkerHandle {
  thread: Worker;
  /** False once it has died: its job is failed, and it takes no other. */
  alive: boolean;
  kinds: Set<DocumentKind>;
}

/** A job under way. */
export interface Run {
  id: number;
  job: WorkerJob;
  worker: WorkerHandle;
  lane: "queue" | "scan" | "table" | "waiting";
  posted: boolean;
  stopped: boolean;
  /** Cancelled: it ends with its result, even if it was stopping to wait for the scan lane. */
  cancelled: boolean;
  /** It has read the first pages of its version (`onHead`), in this run or one before. */
  headRead: boolean;
}

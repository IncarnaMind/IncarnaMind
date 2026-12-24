import type { Database } from "../storage";
import {
  type FileIdentity,
  fileIdentity,
  hashFile,
  isGone,
  type StatIdentity,
  statFile,
} from "./files";
import { IDENTITY_COLUMNS, identityValues } from "./library";
import type { ProcessingJob, ProcessingResult } from "./processing";

export type SnapshotRead =
  | {
      ok: true;
      size: number;
      contentHash: string;
      mtimeMs: number;
      identity: FileIdentity | null;
    }
  | {
      ok: false;
      fileStatus: "missing" | "unavailable";
    };

export interface SnapshotRow {
  path: string;
  size: number;
  file_mtime_ms: number | null;
  file_status: string;
  content_hash: string;
  status: string;
  failure_reason: string | null;
}

export interface SnapshotRefreshDeps {
  db: Database;
  now: () => string;
  stat: StatIdentity;
  find: (id: string) => SnapshotRow | undefined;
  hasJob: (id: string) => boolean;
  /** As the tracker's `toRead`, below. */
  toReadObserved: (id: string, contentHash: string, priority: boolean) => () => void;
  noteInFlight: (id: string, contentHash: string, priority: boolean) => void;
  noteHashed?: (id: string, atMs: number) => void;
  announce: (id: string) => void;
}

export interface ObservedVersionDeps {
  stateOf: (id: string) => "idle" | "queued" | "running";
  prioritize: (id: string) => boolean;
  /** Both write now, and return what to do once that is saved (#4961). */
  toQueued: (id: string) => () => void;
  toProcess: (id: string, priority: boolean, keepObserved?: boolean) => () => void;
}

/**
 * Coordinates observed file versions across `library.checkKnown`, `refreshSnapshot`, and worker
 * completions (#462): merges duplicate queued reads into one, cancels a running read at once when
 * a different version arrives (keeping a running read of the same version), and prevents stale
 * versions from settling ready.
 */
export function createObservedVersionTracker(deps: ObservedVersionDeps) {
  const observed = new Map<string, { hash: string; priority: boolean; seq: number }>();
  const started = new Map<string, { seq: number; hash: string | null }>();
  let nextSeq = 0;

  return {
    noteStart(documentId: string, initialHash?: string | null): void {
      const current = observed.get(documentId);
      started.set(documentId, {
        seq: current?.seq ?? 0,
        hash: current?.hash ?? initialHash ?? null,
      });
    },
    forget(documentId: string): void {
      observed.delete(documentId);
      started.delete(documentId);
    },
    /** Writes that the version is to be read; what it returns queues the reading, once that is saved. */
    toRead(documentId: string, contentHash: string, priority: boolean): () => void {
      const nextPriority = priority || observed.get(documentId)?.priority === true;
      const observe = () =>
        observed.set(documentId, { hash: contentHash, priority: nextPriority, seq: ++nextSeq });
      const state = deps.stateOf(documentId);
      if (state === "running" && started.get(documentId)?.hash === contentHash) return observe;
      const queue =
        state === "queued"
          ? deps.toQueued(documentId)
          : deps.toProcess(documentId, nextPriority, true);
      return () => {
        observe();
        if (state === "queued" && nextPriority) deps.prioritize(documentId);
        queue();
      };
    },
    noteInFlight(documentId: string, contentHash: string, priority: boolean): void {
      const state = deps.stateOf(documentId);
      if (state === "idle") return;
      const prev = observed.get(documentId);
      const nextPriority = priority || prev?.priority === true;
      observed.set(documentId, { hash: contentHash, priority: nextPriority, seq: ++nextSeq });
      if (state === "running" && started.get(documentId)?.hash !== contentHash) {
        deps.toProcess(documentId, nextPriority, true)();
      }
    },
    rereadPriority(
      job: ProcessingJob,
      result: ProcessingResult,
      timedByWriter = false,
    ): boolean | null {
      const startSeq = started.get(job.documentId)?.seq ?? 0;
      started.delete(job.documentId);
      if (result.outcome === "stopped") return null;
      if (result.outcome === "file-unreadable") {
        observed.delete(job.documentId);
        return null;
      }
      const expected = observed.get(job.documentId);
      const changedDuring =
        !timedByWriter && result.outcome !== "crashed" && result.changedWhileReading === true;
      const hashBehind =
        expected !== undefined &&
        expected.seq > startSeq &&
        (result.outcome === "crashed" || expected.hash !== result.contentHash);
      if (changedDuring || hashBehind) {
        return expected?.priority ?? job.priority ?? false;
      }
      observed.delete(job.documentId);
      return null;
    },
  };
}

/**
 * Stats and hashes one known snapshot file for `refreshSnapshot` (#462), distinguishing a missing
 * file from an unreadable one so a deleted live Transcript is marked behind rather than left
 * appearing available.
 */
export async function readSnapshotFile(path: string, stat: StatIdentity): Promise<SnapshotRead> {
  let statError: unknown = null;
  const stats = await stat(path).catch((error: unknown) => {
    statError = error;
    return null;
  });
  let mtimeMs: number | undefined;
  if (
    stats &&
    "mtimeMs" in stats &&
    (typeof stats.mtimeMs === "bigint" || typeof stats.mtimeMs === "number")
  ) {
    mtimeMs = Number(stats.mtimeMs);
  } else {
    try {
      mtimeMs = (await statFile(path))?.mtimeMs;
    } catch (error) {
      statError ??= error;
    }
  }
  if (mtimeMs === undefined) {
    return {
      ok: false,
      fileStatus: statError === null || isGone(statError) ? "missing" : "unavailable",
    };
  }
  try {
    const hashed = await hashFile(path);
    return {
      ok: true,
      size: hashed.size,
      contentHash: hashed.contentHash,
      mtimeMs,
      identity: stats ? fileIdentity(stats) : null,
    };
  } catch (error) {
    return { ok: false, fileStatus: isGone(error) ? "missing" : "unavailable" };
  }
}

/**
 * Checks one known snapshot file directly, bypassing `library`'s pass lock (#462). Marks the row
 * missing/unavailable when the file cannot be read, or queues a priority read when the file
 * differs from its indexed version and returns the superseded `contentHash`.
 */
export async function refreshDocumentSnapshot(
  deps: SnapshotRefreshDeps,
  id: string,
  path: string,
): Promise<string | null> {
  const row = deps.find(id);
  if (!row || row.path !== path) return null;
  const hashStartMs = Date.now();
  const read = await readSnapshotFile(path, deps.stat);
  const current = deps.find(id);
  if (!current || current.path !== path) return null;
  if (!read.ok) {
    if (current.file_status !== read.fileStatus) {
      deps.db.run("UPDATE documents SET file_status = ?, updated_at = ? WHERE id = ?", [
        read.fileStatus,
        deps.now(),
        id,
      ]);
      deps.announce(id);
    }
    return null;
  }
  deps.noteHashed?.(id, hashStartMs);
  const stored = deps.db.get<{
    file_device: string | null;
    file_number: string | null;
    file_created_ns: string | null;
  }>("SELECT file_device, file_number, file_created_ns FROM documents WHERE id = ?", [id]);
  const fileStatusChanged = current.file_status !== "available";
  const sameVersion = read.contentHash === current.content_hash;
  // One write, as in the library's `checkKnown` (#4952).
  const queue = deps.db.transaction(() => {
    if (
      current.size !== read.size ||
      current.file_mtime_ms !== read.mtimeMs ||
      fileStatusChanged ||
      stored?.file_device !== (read.identity?.device ?? null) ||
      stored?.file_number !== (read.identity?.number ?? null) ||
      stored?.file_created_ns !== (read.identity?.createdNs ?? null)
    ) {
      deps.db.run(
        `UPDATE documents SET size = ?, file_mtime_ms = ?, file_status = 'available',
           ${IDENTITY_COLUMNS}, updated_at = ?
         WHERE id = ?`,
        [read.size, read.mtimeMs, ...identityValues(read.identity), deps.now(), id],
      );
    }
    return sameVersion ? undefined : deps.toReadObserved(id, read.contentHash, true);
  });
  queue?.();
  const willAnnounce = current.status !== "queued" || current.failure_reason !== null;
  if (!sameVersion) {
    if (fileStatusChanged && !willAnnounce) deps.announce(id);
    return current.content_hash;
  }
  if (current.status === "extracting") {
    deps.noteInFlight(id, read.contentHash, true);
    if (fileStatusChanged) deps.announce(id);
  } else if (current.status === "queued" && !deps.hasJob(id)) {
    deps.toReadObserved(id, read.contentHash, true)();
    if (fileStatusChanged && !willAnnounce) deps.announce(id);
  } else if (fileStatusChanged) {
    deps.announce(id);
  }
  return null;
}

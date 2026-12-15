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
  queuedHash: Map<string, string>;
  process: (id: string, priority?: boolean) => void;
  announce: (id: string) => void;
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
  const stored = deps.db.get<{
    file_device: string | null;
    file_number: string | null;
    file_created_ns: string | null;
  }>("SELECT file_device, file_number, file_created_ns FROM documents WHERE id = ?", [id]);
  const fileStatusChanged = current.file_status !== "available";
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
  const sameVersion = read.contentHash === current.content_hash;
  const inFlight =
    (current.status === "queued" || current.status === "extracting") && deps.hasJob(id);
  const willAnnounce = current.status !== "queued" || current.failure_reason !== null;
  if (!sameVersion) {
    if (!inFlight || deps.queuedHash.get(id) !== read.contentHash) {
      deps.queuedHash.set(id, read.contentHash);
      deps.process(id, true);
      if (fileStatusChanged && !willAnnounce) deps.announce(id);
    } else if (fileStatusChanged) {
      deps.announce(id);
    }
    return current.content_hash;
  }
  if (current.status === "queued" && !deps.hasJob(id)) {
    deps.queuedHash.set(id, read.contentHash);
    deps.process(id, true);
    if (fileStatusChanged && !willAnnounce) deps.announce(id);
  } else if (fileStatusChanged) {
    deps.announce(id);
  }
  return null;
}

import type { Database } from "../storage";
import { type CheckpointMetaRow, writtenFingerprint } from "./mindQueries";

export function createCheckpointFingerprints(db: Database) {
  const cache = new Map<string, { updatedAt: string; value: string }>();
  return (rows: readonly CheckpointMetaRow[]): Map<string, string> => {
    const fingerprints = new Map<string, string>();
    for (const row of rows) {
      if (row.actor_kind !== null && row.actor_kind !== "ai") continue;
      const cached = cache.get(row.id);
      if (cached?.updatedAt === row.updated_at) {
        fingerprints.set(row.id, cached.value);
        continue;
      }
      const data = db.get<{ data: Uint8Array }>(
        "SELECT data FROM mind_checkpoints WHERE id = ? AND deleted_at IS NULL",
        [row.id],
      )?.data;
      if (!data?.byteLength) continue;
      const value = writtenFingerprint(data);
      fingerprints.set(row.id, value);
      cache.delete(row.id);
      cache.set(row.id, { updatedAt: row.updated_at, value });
      if (cache.size > 2048) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
    }
    return fingerprints;
  };
}

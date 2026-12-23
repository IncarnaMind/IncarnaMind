/**
 * The User's own edit of a handed-over file, once a version from outside stands over it (#5002):
 * the version that replaced it says which it was, until the User has seen the line that says so.
 */
import type { Database } from "../storage";
import type { StoredHandedVersion } from "./rows";

const isUsers = (version: Pick<StoredHandedVersion, "agent" | "fromDisk">): boolean =>
  version.agent === "" && !version.fromDisk;

/**
 * The number of the User's version that `next` takes out of view; null when that isn't one, or
 * holds what a version from outside held first, as an edit undone or an earlier version put back does.
 */
export function editReplacedBy(
  next: Pick<StoredHandedVersion, "agent" | "fromDisk">,
  before: readonly StoredHandedVersion[],
): number | null {
  const last = before.at(-1);
  if (isUsers(next) || !last || !isUsers(last)) return null;
  const first = before.find((each) => each.contentHash === last.contentHash);
  return first && isUsers(first) ? last.number : null;
}

export function createReplacedEdits({ db, now }: { db: Database; now(): string }) {
  return {
    /** The User's version not yet told of as replaced; null for none. */
    of(fileId: string): number | null {
      const row = db.get<{ replaced_edit: number | bigint }>(
        `SELECT replaced_edit FROM agent_file_versions
         WHERE file_id = ? AND deleted_at IS NULL AND replaced_edit IS NOT NULL
         ORDER BY number DESC LIMIT 1`,
        [fileId],
      );
      return row ? Number(row.replaced_edit) : null;
    },

    seen(fileId: string): void {
      db.run(
        `UPDATE agent_file_versions SET replaced_edit = NULL, updated_at = ?
         WHERE file_id = ? AND replaced_edit IS NOT NULL`,
        [now(), fileId],
      );
    },
  };
}

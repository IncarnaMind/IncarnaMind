import type { Database } from "../storage";

/** Coalesces progress announcements to `intervalMs`, with `flush` for immediate completion updates. */
export function createProgressThrottle(announce: () => void, intervalMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    schedule(): void {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        announce();
      }, intervalMs);
      timer.unref?.();
    },
    flush(): void {
      cancel();
      announce();
    },
    cancel,
  };
}

/** Whether a Linked folder still has files pending addition or unprocessed Documents. */
export function hasPendingInLinkedFolder(
  db: Database,
  linkedFolderId: string,
  pendingNewCount: number,
  processedSql: string,
): boolean {
  if (pendingNewCount > 0) return true;
  return (
    db.get(
      `SELECT 1 FROM documents WHERE linked_folder_id = ? AND deleted_at IS NULL AND file_status <> 'missing' AND status NOT IN ${processedSql} LIMIT 1`,
      [linkedFolderId],
    ) !== undefined
  );
}

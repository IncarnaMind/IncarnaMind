import type { Migration } from "./types";

export const migration: Migration = {
  version: 205,
  description: "Compare once more the files whose newest version may never have been read (#4952)",
  sql: `
      -- Stopped between noting a file's new time and queueing its reading, the app kept the old
      -- words and never compared the file again. A version's Units keep the file's time when it was
      -- read, but 0116 filled that in from the row for older ones, so a file changed after they
      -- were stored counts too. With its time moved by a microsecond, the next look compares the
      -- file: one with the same bytes isn't read again. The time itself is kept, since it also
      -- tells which Document a file moved and edited meanwhile is. Times are compared to 2 ms,
      -- since 0116 rounded them and JavaScript cuts them off. A reading that stopped the app still
      -- waits for Retry.
      UPDATE documents SET file_mtime_ms = file_mtime_ms + 0.001
      WHERE deleted_at IS NULL AND file_mtime_ms > 0
        AND status IN ('ready', 'embedding', 'waiting-for-model', 'no-text', 'failed')
        AND failure_reason IS NOT 'app-stopped'
        AND NOT EXISTS (
          SELECT 1 FROM document_pages dp
          WHERE dp.document_id = documents.id AND dp.content_hash = documents.content_hash
            AND dp.deleted_at IS NULL
            AND abs((julianday(dp.version_at) - 2440587.5) * 86400000.0 - documents.file_mtime_ms) <= 2
            AND (julianday(dp.created_at) - 2440587.5) * 86400000.0 >= documents.file_mtime_ms - 2
        );
    `,
};

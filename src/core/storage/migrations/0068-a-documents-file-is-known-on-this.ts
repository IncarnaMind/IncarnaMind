import type { Migration } from "./types";

export const migration: Migration = {
  version: 68,
  description:
    "A Document's file is known on this computer's disk, so moved and edited it stays the same Document (#389)",
  sql: `
      -- Which file a Document's is on this computer's disks, from stat: its device, file number
      -- and creation time in nanoseconds, as decimal text (src/core/documents/files.ts). A file
      -- moved and edited on the same disk while IncarnaMind didn't see it keeps all three. Like
      -- path, file_mtime_ms and file_status, they are this computer's (ADR-0020): seen here,
      -- different on another computer, and never synced. NULL until the file is next seen;
      -- file_number and file_created_ns stay NULL where the file system gives none.
      ALTER TABLE documents ADD COLUMN file_device TEXT;
      ALTER TABLE documents ADD COLUMN file_number TEXT;
      ALTER TABLE documents ADD COLUMN file_created_ns TEXT;
      CREATE INDEX documents_by_file_number ON documents (file_number)
        WHERE deleted_at IS NULL AND file_number IS NOT NULL;
    `,
};

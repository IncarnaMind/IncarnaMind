import type { Migration } from "./types";

export const migration: Migration = {
  version: 208,
  description:
    "Mark a handed-over file's version read again from its path and the User's edit a version replaced, and keep an agent's file from being taken for one IncarnaMind wrote (#5002)",
  sql: `
    ALTER TABLE agent_file_versions ADD COLUMN from_disk INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE agent_file_versions ADD COLUMN replaced_edit INTEGER;

    -- "Save a copy" records an agent's file's bytes in own_files, so the copy is never evidence
    -- (migration 50). The agent's own Document holds the same bytes, and stays the agent's.
    CREATE TRIGGER documents_handed_not_own
    AFTER UPDATE OF own_file, own_file_folder_id ON documents
    WHEN old.own_file IS NULL
      AND (new.own_file IS NOT NULL OR new.own_file_folder_id IS NOT old.own_file_folder_id)
      AND EXISTS (
        SELECT 1 FROM agent_files WHERE document_id = new.id AND deleted_at IS NULL
          AND path NOT LIKE 'incarnamind:%'
      ) BEGIN
      UPDATE documents SET own_file = NULL, own_file_folder_id = old.own_file_folder_id
      WHERE id = new.id;
    END;
  `,
};

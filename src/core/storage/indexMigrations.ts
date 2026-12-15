import type { Migration } from "./migrations";

export const indexMigrations: readonly Migration[] = [
  {
    version: 191,
    description: "Index documents.own_file_folder_id and agent_files.document_id (#4411)",
    sql: `
      CREATE INDEX documents_by_own_file_folder
        ON documents (own_file_folder_id)
        WHERE deleted_at IS NULL AND own_file_folder_id IS NOT NULL;
      CREATE INDEX agent_files_by_document
        ON agent_files (document_id)
        WHERE deleted_at IS NULL AND document_id IS NOT NULL;
    `,
  },
];

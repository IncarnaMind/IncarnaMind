import type { Migration } from "./types";

export const migration: Migration = {
  version: 210,
  description: "Keep which versions of a file read the same",
  // read_digest: everything read of the version, as one value (documents/readDigest.ts); null for
  // one read before this, and where it can't be told. read_as: the content_hash of the earliest
  // version of the Document it reads the same as.
  sql: `
      ALTER TABLE text_fingerprints ADD COLUMN read_digest TEXT;
      ALTER TABLE text_fingerprints ADD COLUMN read_as TEXT;
      CREATE INDEX text_fingerprints_read_as ON text_fingerprints (document_id)
        WHERE read_as IS NOT NULL;
    `,
};

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DATABASE_FILE, type TagSource } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import type { TagColour } from "../../src/shared/tagColours";

const DEFAULT_AT = "2026-10-06T09:00:00.000Z";

/** Inserts a pre-existing Tag row directly into SQLite, as an earlier version of the app stored it. */
export function seedTag(
  dataDir: string,
  input: {
    id?: string;
    name: string;
    description?: string;
    kind?: string | null;
    madeByUser?: boolean;
    colour?: TagColour;
    deletedAt?: string | null;
    at?: string;
  },
): { id: string; name: string } {
  const id = input.id ?? randomUUID();
  const at = input.at ?? DEFAULT_AT;
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run(
      `INSERT INTO tags (id, name, description, preset, kind, made_by_user, colour, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.name,
        input.description ?? "",
        input.kind ?? null,
        input.madeByUser === false ? 0 : 1,
        input.colour ?? "blue",
        at,
        input.deletedAt ?? at,
        input.deletedAt ?? null,
      ],
    );
  } finally {
    db.close();
  }
  return { id, name: input.name };
}

/** Inserts a pre-existing Document-Tag link directly into SQLite. */
export function seedDocumentTag(
  dataDir: string,
  documentId: string,
  tagId: string,
  options: { source?: TagSource; deletedAt?: string | null; at?: string } = {},
): void {
  const at = options.at ?? DEFAULT_AT;
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run(
      `INSERT INTO document_tags (id, document_id, tag_id, source, confidence, needs_review, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, NULL, 0, ?, ?, ?)`,
      [
        randomUUID(),
        documentId,
        tagId,
        options.source ?? "user",
        at,
        options.deletedAt ?? at,
        options.deletedAt ?? null,
      ],
    );
  } finally {
    db.close();
  }
}

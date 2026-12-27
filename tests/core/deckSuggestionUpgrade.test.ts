import { join } from "node:path";
import { expect, test } from "vitest";
import { migrate, openDatabase } from "../../src/core/storage";
import { migrations } from "../../src/core/storage/migrations";
import { createTempDataFolder } from "../helpers/core";

test("an existing Library gains waiting Deck suggestions without losing Documents", async () => {
  const db = openDatabase(join(await createTempDataFolder(), "old-library.db"));
  try {
    migrate(
      db,
      migrations.filter((migration) => migration.version < 218),
    );
    db.exec(`INSERT INTO documents
      (id, content_hash, name, kind, size, status, created_at, updated_at)
      VALUES ('document', 'hash', 'Harbour', 'pptx', 1, 'ready',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
    migrate(db);
    expect(db.get("SELECT name FROM documents WHERE id = 'document'")).toEqual({ name: "Harbour" });
    expect(db.all("SELECT * FROM deck_proposals")).toEqual([]);
    expect(db.get("SELECT version FROM schema_migrations WHERE version = 218")).toEqual({
      version: 218,
    });
  } finally {
    db.close();
  }
});

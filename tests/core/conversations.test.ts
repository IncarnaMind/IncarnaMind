import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  
  
  
  
  
  
  
  
  DATABASE_FILE,
  
  
  
} from "../../src/core";
import { migrate, migrations, openDatabase } from "../../src/core/storage";
import {
  createTempDataFolder,
  
  
  
  queryDatabase,
  startCore,
} from "../helpers/core";

/**
 * Conversations (ADR-0017): the assistant's own history, through the core's
 * public interface, as the assistant (#253, #201) and its History (#258) use it.
 */


















describe("The migration", () => {
  test("adds the conversation tables, ready to sync, and turns any Mind of kind chat into a plain one", async () => {
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 45),
    );
    db.run(
      "INSERT INTO minds (id, title, kind, created_at, updated_at) VALUES (?, ?, 'chat', ?, ?)",
      ["old-chat", "Asked before", "2026-10-01T00:00:00Z", "2026-10-01T00:00:00Z"],
    );
    db.close();

    const core = startCore(dataDir);

    expect(await core.listMinds()).toEqual([
      expect.objectContaining({ id: "old-chat", title: "Asked before", kind: "mind" }),
    ]);
    expect(await core.listConversations()).toEqual([]);
    for (const table of ["conversations", "conversation_messages"]) {
      const columns = queryDatabase<{ name: string; type: string; notnull: number }>(
        dataDir,
        `PRAGMA table_info(${table})`,
      );
      expect(columns).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "id", type: "TEXT", notnull: 1 }),
          expect.objectContaining({ name: "created_at", type: "TEXT", notnull: 1 }),
          expect.objectContaining({ name: "updated_at", type: "TEXT", notnull: 1 }),
          expect.objectContaining({ name: "deleted_at", type: "TEXT", notnull: 0 }),
        ]),
      );
    }
  });

});

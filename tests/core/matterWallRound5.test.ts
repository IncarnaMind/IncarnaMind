import { describe, expect, test } from "vitest";






describe("probe #2167 round 5", { timeout: 60_000 }, () => {
  test("R10 backfill SQL: a no-Folder Note's Question in a Conversation filed in A", async () => {
    const { openDatabase } = await import("../../src/core/storage");
    const { migrate } = await import("../../src/core/storage");
    const { migrations } = await import("../../src/core/storage/migrations");
    const { join } = await import("node:path");
    const { createTempDataFolder } = await import("../helpers/core");
    const db = openDatabase(join(await createTempDataFolder(), "t.db"));
    migrate(
      db,
      migrations.filter((m) => m.version < 115),
    );
    const at = "2026-10-01T00:00:00.000Z";
    db.run(
      "INSERT INTO minds (id, title, auto_title, folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["mind-n", "N", "N", null, at, at],
    );
    db.run(
      "INSERT INTO conversations (seq, id, title, auto_title, folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [1, "conv-a", "", "", "folder-a", at, at],
    );
    db.run(
      "INSERT INTO conversation_messages (seq, id, conversation_id, position, kind, text, asked_from_mind_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [1, "qn", "conv-a", 1, "question", "From N", "mind-n", at, at],
    );
    migrate(db);
    const rows = db.all<{ folder_asked_in: string | null }>(
      "SELECT folder_asked_in FROM conversation_messages",
    );
    migrate(db);
    console.log("R10 backfilled folder_asked_in for N's Question:", rows[0]?.folder_asked_in);
    db.close();
    expect(rows[0]?.folder_asked_in).not.toBe("folder-a");
  });




});

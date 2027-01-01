import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";

const time = "2026-10-06T09:00:00.000Z";
const deleted = "2099-10-06T09:00:00.000Z";

function seed(dataDir: string, gone: string, kept: string) {
  const db = new DatabaseSync(join(dataDir, DATABASE_FILE));
  db.prepare(`INSERT INTO agent_pairings (id, name, folder_ids, created_at, updated_at)
    VALUES ('pair', 'Agent', '[]', ?, ?)`).run(time, time);
  const insert = db.prepare(`INSERT INTO agent_activity
    (id, pairing_id, tool, summary, outcome, result_count, effects, duration_ms, created_at, updated_at, deleted_at)
    VALUES (?, 'pair', 'read_mind', ?, 'done', 2, ?, 10, ?, ?, ?)`);
  const effect = (id: string, title: string) =>
    JSON.stringify([
      { action: "read", scope: { kind: "mind", mindId: id, title } },
      { action: "read", scope: { kind: "documents" } },
    ]);
  insert.run("live", "Gone words", effect(gone, "Gone title"), time, time, null);
  insert.run("old", "Gone words", effect(gone, "Gone title"), time, time, deleted);
  insert.run("other", "Kept words", effect(kept, "Kept title"), time, time, null);
  insert.run("malformed", "Other words", "[", time, time, null);
  db.close();
}

function rows(dataDir: string) {
  const db = new DatabaseSync(join(dataDir, DATABASE_FILE));
  try {
    return db
      .prepare(
        "SELECT id, summary, effects, outcome, result_count, deleted_at, updated_at FROM agent_activity ORDER BY id",
      )
      .all();
  } finally {
    db.close();
  }
}

test.each(["delete", "restart"])(
  "permanent deletion clears Note words from activity on %s",
  async (way) => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const core = startCore(dataDir, { now: clock.now });
    const gone = await core.createMind({ title: "Gone title" });
    const kept = await core.createMind({ title: "Kept title" });
    seed(dataDir, gone.id, kept.id);
    await core.deleteMind(gone.id);
    clock.advance(1000);
    if (way === "delete") {
      await core.deletePermanently([{ kind: "mind", id: gone.id }]);
    } else {
      await core.close();
      const db = new DatabaseSync(join(dataDir, DATABASE_FILE));
      db.prepare("UPDATE minds SET purged_at = deleted_at WHERE id = ?").run(gone.id);
      db.close();
    }
    const reopened = way === "restart" ? startCore(dataDir, { now: clock.now }) : core;
    const activity = await reopened.listAgentActivity("pair");
    const entry = activity.find((item) => item.id === "live");
    expect(entry).toMatchObject({ summary: "", outcome: "done", count: 2, at: time });
    expect(entry?.effects).toEqual([
      { action: "read", scope: { kind: "mind", mindId: gone.id } },
      { action: "read", scope: { kind: "documents" } },
    ]);
    const stored = rows(dataDir);
    expect(JSON.stringify(stored)).not.toContain("Gone words");
    expect(JSON.stringify(stored)).not.toContain("Gone title");
    expect(stored.find((row) => row.id === "old")).toMatchObject({
      summary: "",
      deleted_at: deleted,
      updated_at: clock.now().toISOString(),
    });
    expect(stored.find((row) => row.id === "live")).toMatchObject({
      updated_at: clock.now().toISOString(),
    });
    expect(stored.find((row) => row.id === "other")).toMatchObject({
      summary: "Kept words",
      updated_at: time,
    });
    await reopened.close();
  },
);

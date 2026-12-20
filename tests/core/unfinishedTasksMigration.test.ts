/**
 * Migration 196 (#4689): nothing runs a Task any more, so a research or comparison Task an
 * earlier version left running or paused is stopped, and the Document versions it kept are
 * released. Finished Tasks, and Tasks of a kind this version doesn't know, are left as they are.
 */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { migrate, openDatabase } from "../../src/core/storage";
import { migrations } from "../../src/core/storage/migrations";
import { createTempDataFolder } from "../helpers/core";

const AT = "2026-10-01T09:00:00.000Z";
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

type Database = ReturnType<typeof openDatabase>;

function insert(db: Database, table: string, values: Record<string, string | number | null>) {
  const names = Object.keys(values);
  db.run(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    names.map((name) => values[name] ?? null),
  );
}

const task = (db: Database, id: string, values: Record<string, string | number | null>) =>
  insert(db, "runs", {
    id,
    kind: "comparison",
    status: "running",
    started_at: AT,
    created_at: AT,
    updated_at: AT,
    ...values,
  });

const kept = (db: Database, id: string, kind: string, ownerId: string) =>
  insert(db, "retained_versions", {
    id,
    kind,
    owner_id: ownerId,
    document_id: "d1",
    content_hash: "hash",
    created_at: AT,
    updated_at: AT,
  });

/** A database as version 195 left it, then migrated, with what the test put in first. */
async function migrated(setup: (db: Database) => void) {
  const db = openDatabase(join(await createTempDataFolder(), "test.db"));
  migrate(
    db,
    migrations.filter((each) => each.version <= 195),
  );
  setup(db);
  migrate(db);
  return db;
}

const taskRow = (db: Database, id: string) =>
  db.get<{
    status: string;
    paused_reason: string | null;
    ask: string | null;
    finished_at: string | null;
    updated_at: string;
    deleted_at: string | null;
  }>(
    "SELECT status, paused_reason, ask, finished_at, updated_at, deleted_at FROM runs WHERE id = ?",
    [id],
  );

const released = (db: Database, id: string) =>
  db.get<{ deleted_at: string | null }>("SELECT deleted_at FROM retained_versions WHERE id = ?", [
    id,
  ])?.deleted_at;

describe("Migration 196: Tasks an earlier version left unfinished are stopped", () => {
  // protects=a Task nothing can run again doesn't stay running for ever, holding the Document versions it kept; fails_when=a running or paused research or comparison Task keeps its status, its question or its kept versions after the upgrade; no_claim=a Task the earlier version already settled at its own start.
  test("a running comparison and a research Task paused on a question are stopped, with their kept versions released", async () => {
    const db = await migrated((each) => {
      task(each, "filling", {});
      task(each, "asking", {
        kind: "research",
        status: "paused",
        paused_reason: "closed",
        ask: JSON.stringify({ kind: "approval" }),
      });
      kept(each, "v1", "task", "filling");
      kept(each, "v2", "task", "asking");
    });

    for (const id of ["filling", "asking"]) {
      const row = taskRow(db, id);
      expect(row).toMatchObject({
        status: "stopped",
        paused_reason: null,
        ask: null,
        deleted_at: null,
      });
      expect(row?.finished_at).toMatch(ISO);
      expect(row?.updated_at).toBe(row?.finished_at);
    }
    expect(released(db, "v1")).toMatch(ISO);
    expect(released(db, "v2")).toMatch(ISO);
  });

  // protects=the upgrade changes only what it must: a finished Task keeps how it ended, a kind a newer version wrote is left to that version, and what a check result or a saved page keeps stays kept; fails_when=a done Task turns stopped, an unknown kind is stopped, or another owner's kept version is released; no_claim=rows already deleted.
  test("a finished Task, a Task of a kind this version doesn't know, and versions other owners keep are left alone", async () => {
    const db = await migrated((each) => {
      task(each, "done", { status: "done", finished_at: AT });
      task(each, "filling", {});
      task(each, "newer", { kind: "from-a-newer-version" });
      kept(each, "v3", "task", "done");
      kept(each, "v4", "task", "newer");
      kept(each, "v5", "check-result", "filling");
    });

    expect(taskRow(db, "done")).toMatchObject({ status: "done", finished_at: AT, updated_at: AT });
    expect(taskRow(db, "newer")).toMatchObject({ status: "running", finished_at: null });
    expect(released(db, "v3")).toBeNull();
    expect(released(db, "v4")).toBeNull();
    expect(released(db, "v5")).toBeNull();
  });
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { openNodeSqlite } from "../../src/core/storage/node-sqlite";
import { unsavedReason } from "../../src/core/unsavedChanges";

/**
 * A full disk inside a transaction, as the storage port sees it: SQLite has already rolled the
 * transaction back, so the error that reaches the User is the disk's, not one about rolling back.
 * A page limit stands in for the disk.
 */

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function smallDatabase() {
  const folder = await mkdtemp(join(tmpdir(), "incarnamind-full-"));
  folders.push(folder);
  const db = openNodeSqlite(join(folder, "incarnamind.db"));
  db.exec("CREATE TABLE notes (body BLOB)");
  db.exec("PRAGMA max_page_count = 20");
  return db;
}

test("a write that fills the disk says the disk is full, and the next write still works", async () => {
  const db = await smallDatabase();
  const fill = () =>
    db.transaction(() => {
      for (let each = 0; each < 100; each++)
        db.run("INSERT INTO notes VALUES (?)", [Buffer.alloc(4000, 1)]);
    });

  let failure: unknown;
  try {
    fill();
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toMatch(/database or disk is full/);
  expect(unsavedReason(failure)).toBe("full");
  expect(db.get<{ count: number }>("SELECT count(*) AS count FROM notes")?.count).toBe(0);

  db.exec("PRAGMA max_page_count = 1000");
  db.transaction(() => db.run("INSERT INTO notes VALUES (?)", [Buffer.from("after")]));
  expect(db.get<{ count: number }>("SELECT count(*) AS count FROM notes")?.count).toBe(1);
  db.close();
});

test("an error thrown inside a transaction still rolls its writes back", async () => {
  const db = await smallDatabase();
  expect(() =>
    db.transaction(() => {
      db.run("INSERT INTO notes VALUES (?)", [Buffer.from("half")]);
      throw new Error("stopped halfway");
    }),
  ).toThrow("stopped halfway");
  expect(db.get<{ count: number }>("SELECT count(*) AS count FROM notes")?.count).toBe(0);
  db.close();
});

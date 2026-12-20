/**
 * The text kept of one version, and when that version was made (#2159): what
 * the viewer reads to show a Citation's version after its Document changed,
 * marked "As cited, {date}".
 */
import { utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { migrate, openDatabase } from "../../src/core/storage";
import { migrations } from "../../src/core/storage/migrations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder } from "../helpers/documents";

const OLD = "For the Supplier, the notice period is sixty (60) days.";
const OTHER = "Either party may end it in writing.";

const V1 = ["# Notice", "", OLD, "", "# Termination", "", OTHER, ""].join("\n");

/** When each version was made: the files' own dates, weeks apart. */
const MADE_A = new Date("2026-09-14T09:30:00Z");



describe("The text kept of a Document's version", { timeout: 30_000 }, () => {

  test("a file dated 0 is read as kept when its text was, not as made in 1970", async () => {
    const core = startCore(await createTempDataFolder());
    const path = join(await createSourceFolder(), "Undated.md");
    await writeFile(path, V1);
    await utimes(path, 0, 0);
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("Nothing was added.");
    const version = await core.readVersionText({
      documentId: document.id,
      contentHash: document.contentHash,
      pageFrom: null,
      pageTo: null,
    });
    expect(version?.versionAt).not.toBe(new Date(0).toISOString());
    expect(Date.parse(version?.versionAt ?? "")).toBeGreaterThan(Date.UTC(2024, 0, 1));
    core.close();
  });


  test("text kept before versions had a date of their own dates a current version from its file", async () => {
    const at = "2026-10-01T08:00:00.000Z";
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    try {
      migrate(
        db,
        migrations.filter((each) => each.version <= 115),
      );
      db.run(
        `INSERT INTO documents (id, content_hash, name, kind, size, status, file_mtime_ms, created_at, updated_at)
         VALUES ('d1', 'current', 'Deed.md', 'markdown', 12, 'ready', ?, ?, ?)`,
        [MADE_A.getTime(), at, at],
      );
      // Two versions of its text: the current one, and one it left before this migration.
      for (const [id, hash] of [
        ["p1", "current"],
        ["p2", "older"],
      ] as const) {
        db.run(
          `INSERT INTO document_pages (id, document_id, content_hash, page, text, created_at, updated_at)
           VALUES (?, 'd1', ?, 1, 'Words of the deed', ?, ?)`,
          [id, hash, at, at],
        );
      }
      // A file the file system dates 0 has no date the app can use.
      db.run(
        `INSERT INTO documents (id, content_hash, name, kind, size, status, file_mtime_ms, created_at, updated_at)
         VALUES ('d2', 'zeroed', 'Undated.md', 'markdown', 12, 'ready', 0, ?, ?)`,
        [at, at],
      );
      db.run(
        `INSERT INTO document_pages (id, document_id, content_hash, page, text, created_at, updated_at)
         VALUES ('p3', 'd2', 'zeroed', 1, 'Words with no date', ?, ?)`,
        [at, at],
      );
      migrate(db);
      // The current version's date is its file's modified time, already kept for it.
      expect(db.get("SELECT version_at FROM document_pages WHERE id = 'p1'")).toEqual({
        version_at: MADE_A.toISOString(),
      });
      // A version the file has left knows none of its own: as close as the app can say is when it kept it.
      expect(db.get("SELECT version_at FROM document_pages WHERE id = 'p2'")).toEqual({
        version_at: null,
      });
      expect(
        db.get(
          "SELECT COALESCE(version_at, created_at) AS version_at FROM document_pages WHERE id = 'p2'",
        ),
      ).toEqual({ version_at: at });
      expect(db.get("SELECT version_at FROM document_pages WHERE id = 'p3'")).toEqual({
        version_at: null,
      });
    } finally {
      db.close();
    }
  });
});

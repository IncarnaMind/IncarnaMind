import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { type StatementSync as Statement, StatementSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";

/**
 * Every 30 s the Library tries again the Documents whose files it can't reach, by asking for a
 * pass over each of their paths. Each path was looked up with a query that read the whole path
 * index, so 2,000 such Documents (a drive unplugged) held the main thread for about half a second
 * every time (#4453).
 */

const UNREACHABLE = 2000;
const RETRY_SQL = "file_status = 'unavailable'";

function addUnreachableDocuments(dataDir: string, count: number): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const at = new Date().toISOString();
  const drive = join(dataDir, "Unplugged drive");
  try {
    db.transaction(() => {
      for (let i = 0; i < count; i += 1) {
        db.run(
          `INSERT INTO documents (id, name, path, kind, size, file_mtime_ms, status, file_status, source_kind, content_hash, created_at, updated_at)
           VALUES (?, ?, ?, 'markdown', 10, 0, 'ready', 'unavailable', 'file', ?, ?, ?)`,
          [randomUUID(), `Survey ${i}`, join(drive, `Survey ${i}.md`), `retry-${i}`, at, at],
        );
      }
    });
  } finally {
    db.close();
  }
}

/** Whether SQLite reads every row of `documents` (or all of one of its indexes) for `sql`. */
function scansDocuments(dataDir: string): (sql: string) => boolean {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const known = new Map<string, boolean>();
  return (sql) => {
    const cached = known.get(sql);
    if (cached !== undefined) return cached;
    const params = Array.from(sql.matchAll(/\?/g), () => null);
    const plan = db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
    const scans = plan.some((step) => /^SCAN documents\b/.test(step.detail));
    known.set(sql, scans);
    return scans;
  };
}

test("trying 2,000 unreachable files again reads the documents table once a pass, not once a file", async () => {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, { linkedFolders: { retryMs: 200 } });
  await core.listDocuments();
  addUnreachableDocuments(dataDir, UNREACHABLE);
  const scans = scansDocuments(dataDir);

  const ran: string[] = [];
  const record = (original: typeof StatementSync.prototype.all) =>
    function (this: Statement, ...args: Parameters<typeof original>) {
      ran.push(this.sourceSQL);
      return original.apply(this, args);
    };
  const all = StatementSync.prototype.all;
  const get = StatementSync.prototype.get;
  const allSpy = vi.spyOn(StatementSync.prototype, "all").mockImplementation(record(all));
  const getSpy = vi
    .spyOn(StatementSync.prototype, "get")
    .mockImplementation(record(get as typeof all) as unknown as typeof get);
  const blocked = monitorEventLoopDelay({ resolution: 1 });
  blocked.enable();
  try {
    await vi.waitFor(() => expect(ran.filter((sql) => sql.includes(RETRY_SQL)).length).toBe(4), {
      timeout: 20_000,
      interval: 20,
    });
  } finally {
    blocked.disable();
    allSpy.mockRestore();
    getSpy.mockRestore();
  }

  const passes = ran.filter((sql) => sql.includes(RETRY_SQL)).length;
  const fullScans = ran.filter(scans).length;
  console.log(
    `[library-retry] ${JSON.stringify({
      unreachable: UNREACHABLE,
      passes,
      fullScans,
      longestBlockMs: Math.round(blocked.max / 1e6),
    })}`,
  );
  // The retry's own query reads the table once; a path's lookup must not.
  expect(fullScans).toBeLessThanOrEqual(passes * 2);
});

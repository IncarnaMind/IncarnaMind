import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import {
  pendingMigrations,
  pendingRereads,
  unknownMigrations,
} from "../../e2e/upgrade/pendingWork";
import {
  inspectWalCommit,
  migrationKillMoments,
  needsSeededMigrationWork,
  seedPendingTaskRuns,
} from "../../e2e/upgrade/walInspect";
import { CURRENT_SINCE, PROCESSING_VERSION } from "../../src/core/documents/processing";
import { migrations } from "../../src/core/storage/migrations";
import { startCore } from "../helpers/core";
import { waitForProcessing } from "../helpers/documents";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "incarnamind-wal-inspect-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createSchema190Db(dir: string): string {
  const dbPath = join(dir, "incarnamind.db");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
  db.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL) STRICT;
    INSERT INTO schema_migrations VALUES (190, '2026-01-01T00:00:00.000Z');
    PRAGMA user_version = 190;
    CREATE TABLE retained_versions (
      id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, owner_id TEXT NOT NULL,
      document_id TEXT NOT NULL, content_hash TEXT NOT NULL,
      page_from INTEGER, page_to INTEGER, location TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    ) STRICT;
    CREATE TABLE runs (
      id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, mind_id TEXT,
      input TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL,
      paused_reason TEXT, resets_at TEXT, ask TEXT, asks INTEGER NOT NULL DEFAULT 0,
      progress TEXT, problem TEXT, schedule_id TEXT,
      started_at TEXT NOT NULL, finished_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    ) STRICT;
    CREATE INDEX runs_unfinished ON runs (status) WHERE deleted_at IS NULL AND finished_at IS NULL;
    CREATE INDEX runs_by_finished_at ON runs (finished_at) WHERE deleted_at IS NULL AND finished_at IS NOT NULL;
  `);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return dbPath;
}

describe("upgrade WAL inspection and migration workload seeding", () => {
  test("inspectWalCommit distinguishes spilled uncommitted WAL frames from committed frames", () => {
    const dir = tempDir();
    const dbPath = createSchema190Db(dir);
    const walPath = `${dbPath}-wal`;

    const seeded = seedPendingTaskRuns(dir, 196, 1_500);
    expect(seeded).toEqual({ table: "runs", rows: 1_500 });

    const migration196 = migrations.find((m) => m.version === 196);
    if (!migration196) throw new Error("Migration 196 missing.");

    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
      db.exec("BEGIN IMMEDIATE");
      db.exec(migration196.sql);

      // Before COMMIT, SQLite has spilled megabytes of uncommitted frames (dbSize === 0).
      const beforeCommit = inspectWalCommit(walPath, 0);
      expect(beforeCommit).not.toBeNull();
      expect(beforeCommit?.size).toBeGreaterThan(2_000_000);
      expect(beforeCommit?.frames).toBeGreaterThan(400);
      expect(beforeCommit?.committedFrame).toBe(-1);

      db.exec(
        "INSERT INTO schema_migrations VALUES (196, '2026-01-01T00:00:01.000Z'); PRAGMA user_version = 196;",
      );
      db.exec("COMMIT");

      // After COMMIT, scanning forward from the previously checked frames finds the commit frame.
      const afterCommit = inspectWalCommit(walPath, beforeCommit?.frames ?? 0);
      expect(afterCommit).not.toBeNull();
      expect(afterCommit?.committedFrame).toBeGreaterThanOrEqual(beforeCommit?.frames ?? 0);

      const unfinished = db
        .prepare(
          "SELECT COUNT(*) AS n FROM runs WHERE kind IN ('research', 'comparison') AND finished_at IS NULL AND deleted_at IS NULL",
        )
        .get() as { n: number };
      expect(unfinished.n).toBe(0);
    } finally {
      db.close();
    }
  });

  test("seedPendingTaskRuns keeps schema version unchanged and skips once version 196 is applied", () => {
    const dir = tempDir();
    const dbPath = createSchema190Db(dir);

    expect(seedPendingTaskRuns(dir, 195, 10)).toBeNull();
    expect(seedPendingTaskRuns(dir, 196, 25)).toEqual({ table: "runs", rows: 25 });

    const walSize = (() => {
      try {
        return statSync(`${dbPath}-wal`).size;
      } catch {
        return 0;
      }
    })();
    expect(walSize).toBe(0);

    const db = new DatabaseSync(dbPath);
    try {
      const version = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as {
        v: number;
      };
      const userVersion = db.prepare("PRAGMA user_version").get() as { user_version: number };
      expect(version.v).toBe(190);
      expect(userVersion.user_version).toBe(190);
      db.exec("INSERT INTO schema_migrations VALUES (196, '2026-01-01T00:00:01.000Z')");
    } finally {
      db.close();
    }

    expect(seedPendingTaskRuns(dir, 196, 25)).toBeNull();
  });

  test("needsSeededMigrationWork requires both sufficient span and real uncommitted WAL spill", () => {
    expect(needsSeededMigrationWork(null, 0)).toBe(true);
    expect(needsSeededMigrationWork(1, 24_776)).toBe(true);
    // Windows 15.6 ms timer jitter can report 32 ms across a 10-page commit with only 56 B uncommitted.
    expect(needsSeededMigrationWork(32, 56)).toBe(true);
    expect(needsSeededMigrationWork(24, 5_000_000)).toBe(true);
    expect(needsSeededMigrationWork(25, 1_000_000)).toBe(false);
    expect(needsSeededMigrationWork(120, 15_000_000)).toBe(false);
  });

  test("migrationKillMoments spreads delays strictly inside preCommitMs without overshooting tiny spans", () => {
    expect(migrationKillMoments(120)).toEqual([
      { name: "first-wal", delayMs: 0 },
      { name: "quarter", delayMs: 30 },
      { name: "half", delayMs: 60 },
      { name: "three-quarters", delayMs: 90 },
    ]);
    expect(migrationKillMoments(4)).toEqual([
      { name: "first-wal", delayMs: 0 },
      { name: "quarter", delayMs: 1 },
      { name: "half", delayMs: 2 },
      { name: "three-quarters", delayMs: 3 },
    ]);
    expect(migrationKillMoments(1)).toEqual([
      { name: "first-wal", delayMs: 0 },
      { name: "quarter", delayMs: 0 },
      { name: "half", delayMs: 0 },
      { name: "three-quarters", delayMs: 0 },
    ]);
    expect(migrationKillMoments(0)).toEqual([
      { name: "first-wal", delayMs: 0 },
      { name: "quarter", delayMs: 0 },
      { name: "half", delayMs: 0 },
      { name: "three-quarters", delayMs: 0 },
    ]);
  });

  test("pendingMigrations and unknownMigrations derive due work from schema_migrations directly", async () => {
    const latestDir = tempDir();
    const latestDb = new DatabaseSync(join(latestDir, "incarnamind.db"));
    latestDb.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL) STRICT;",
    );
    const insertLatest = latestDb.prepare(
      "INSERT INTO schema_migrations VALUES (?, '2026-12-29T00:00:00.000Z')",
    );
    for (const m of migrations) insertLatest.run(m.version);
    latestDb.close();

    const latestMax = migrations.at(-1)?.version ?? 0;
    expect(await pendingMigrations(latestDir)).toEqual({
      due: false,
      appliedMax: latestMax,
      targetMax: latestMax,
      pending: [],
    });
    expect(await unknownMigrations(latestDir)).toEqual({
      shouldRefuse: false,
      appliedMax: latestMax,
      knownMax: latestMax,
      unknown: [],
    });

    const olderDir = tempDir();
    createSchema190Db(olderDir);
    const olderPending = await pendingMigrations(olderDir);
    expect(olderPending.due).toBe(true);
    expect(olderPending.appliedMax).toBe(190);
    expect(olderPending.targetMax).toBe(latestMax);
    expect(olderPending.pending).toContain(latestMax);

    const newerDir = tempDir();
    const newerDb = new DatabaseSync(join(newerDir, "incarnamind.db"));
    newerDb.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL) STRICT;",
    );
    const insertNewer = newerDb.prepare(
      "INSERT INTO schema_migrations VALUES (?, '2026-12-29T00:00:00.000Z')",
    );
    for (const m of migrations) insertNewer.run(m.version);
    insertNewer.run(latestMax + 1);
    newerDb.close();

    expect(await unknownMigrations(newerDir)).toEqual({
      shouldRefuse: true,
      appliedMax: latestMax + 1,
      knownMax: latestMax,
      unknown: [latestMax + 1],
    });
  });

  test("pendingRereads detects when Documents are current vs due for re-read (including keepScannedPdfs)", async () => {
    const makeDocDb = (
      rows: {
        id: string;
        kind: string;
        status: string;
        version: number;
        failureReason?: string | null;
        allScanned?: boolean;
      }[],
    ) => {
      const dir = tempDir();
      const db = new DatabaseSync(join(dir, "incarnamind.db"));
      db.exec(`
        CREATE TABLE documents (
          id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
          status TEXT NOT NULL, failure_reason TEXT, content_hash TEXT NOT NULL,
          processing_version INTEGER NOT NULL, deleted_at TEXT
        ) STRICT;
        CREATE TABLE document_pages (
          id TEXT PRIMARY KEY NOT NULL, document_id TEXT NOT NULL, content_hash TEXT NOT NULL,
          text TEXT NOT NULL, label TEXT, deleted_at TEXT
        ) STRICT;
        CREATE TABLE passages (
          id TEXT PRIMARY KEY NOT NULL, document_id TEXT NOT NULL, text TEXT NOT NULL, deleted_at TEXT
        ) STRICT;
      `);
      const insertDoc = db.prepare(
        "INSERT INTO documents VALUES (?, ?, ?, ?, ?, 'hash-1', ?, NULL)",
      );
      const insertPage = db.prepare(
        "INSERT INTO document_pages VALUES (?, ?, 'hash-1', ?, ?, NULL)",
      );
      for (const row of rows) {
        insertDoc.run(
          row.id,
          `${row.id}.${row.kind}`,
          row.kind,
          row.status,
          row.failureReason ?? null,
          row.version,
        );
        if (row.kind === "pdf") {
          insertPage.run(
            `page-${row.id}`,
            row.id,
            "Sample page text ".repeat(20),
            row.allScanned ? JSON.stringify({ scan: "ocr" }) : JSON.stringify({}),
          );
        }
      }
      db.close();
      return dir;
    };

    // All documents already at PROCESSING_VERSION -> no re-read due.
    const currentDir = makeDocDb([
      { id: "d1", kind: "pdf", status: "ready", version: PROCESSING_VERSION },
      { id: "d2", kind: "docx", status: "ready", version: PROCESSING_VERSION },
      { id: "d3", kind: "pptx", status: "ready", version: PROCESSING_VERSION },
    ]);
    const currentResult = await pendingRereads(currentDir);
    expect(currentResult.due).toBe(false);
    expect(currentResult.count).toBe(0);
    expect(currentResult.targetProcessingVersion).toBe(PROCESSING_VERSION);

    // Older docx (< CURRENT_SINCE.docx) IS due; a scanned-only PDF at 42 is kept in place (not queued);
    // a queued Document left behind by an earlier quit is also due.
    const olderDir = makeDocDb([
      { id: "d-old-docx", kind: "docx", status: "ready", version: CURRENT_SINCE.docx - 1 },
      { id: "d-queued", kind: "pdf", status: "queued", version: CURRENT_SINCE.pdf - 1 },
      { id: "d-kept-scan", kind: "pdf", status: "ready", version: 42, allScanned: true },
      { id: "d-current", kind: "pdf", status: "ready", version: PROCESSING_VERSION },
    ]);
    const olderResult = await pendingRereads(olderDir);
    expect(olderResult.due).toBe(true);
    expect(olderResult.dueIds).toEqual(["d-queued", "d-old-docx"]);
    expect(olderResult.byReason).toEqual({ unfinished: 1, currentSince: 1 });
  });

  test("pendingRereads requires startup re-reading when an older Document needs it and stays quiet when current", async () => {
    const dataDir = tempDir();
    const sourceDir = tempDir();
    const mdPath = join(sourceDir, "Tides.md");
    writeFileSync(mdPath, "# Tides\n\nSpring tides happen at new moon and full moon.\n");

    const first = startCore(dataDir);
    let docId = "";
    try {
      const { documents } = await first.addDocuments([mdPath]);
      docId = documents[0]?.id ?? "";
      expect(docId).not.toBe("");
      await waitForProcessing(first, [docId]);
    } finally {
      await first.close();
    }

    // Current snapshot: no migration or re-read is due.
    expect((await pendingMigrations(dataDir)).due).toBe(false);
    expect((await pendingRereads(dataDir)).due).toBe(false);

    // Lower the stored processing_version below CURRENT_SINCE.markdown to simulate an older release.
    const db = new DatabaseSync(join(dataDir, "incarnamind.db"));
    try {
      db.prepare("UPDATE documents SET processing_version = ? WHERE id = ?").run(
        CURRENT_SINCE.markdown - 1,
        docId,
      );
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }

    const reread = await pendingRereads(dataDir);
    expect(reread.due).toBe(true);
    expect(reread.dueIds).toEqual([docId]);

    // Reopening with reading held must still queue the Document for re-read; if startup re-reading
    // regresses, `unread.length` drops to 0 and this assertion fails red.
    const held = Promise.withResolvers<void>();
    const reopened = startCore(dataDir, { readingHeldUntil: held.promise });
    try {
      const unread = (await reopened.listDocuments()).filter(
        (each) => !["ready", "failed", "no-text", "unreadable"].includes(each.status),
      );
      if (reread.due) expect(unread.length).toBeGreaterThan(0);
      held.resolve();
      await waitForProcessing(reopened, [docId]);
    } finally {
      held.resolve();
      await reopened.close();
    }
  });
});

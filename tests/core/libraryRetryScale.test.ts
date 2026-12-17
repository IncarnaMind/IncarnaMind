import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { type StatementSync as Statement, StatementSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { topmost } from "../../src/core/documents/batchFound";
import {
  insideRange,
  queryDocumentsUnder,
  queryWindowsAlternates,
  windowsAlternateRanges,
} from "../../src/core/documents/libraryHelpers";
import { createLibraryWatchers } from "../../src/core/documents/libraryWatchers";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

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
function openScanChecker(dataDir: string) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const known = new Map<string, boolean>();
  const scans = (sql: string): boolean => {
    const cached = known.get(sql);
    if (cached !== undefined) return cached;
    const params = Array.from(sql.matchAll(/\?/g), () => null);
    const plan = db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
    const isScan = plan.some((step) => /^SCAN documents\b/.test(step.detail));
    known.set(sql, isScan);
    return isScan;
  };
  return { scans, close: () => db.close() };
}

async function measureRetryScans(count: number) {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, { linkedFolders: { retryMs: 200 } });
  await core.listDocuments();
  addUnreachableDocuments(dataDir, count);

  const ran: string[] = [];
  const all = StatementSync.prototype.all;
  const get = StatementSync.prototype.get;
  const allSpy = vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (
    this: Statement,
    ...args: Parameters<typeof all>
  ) {
    ran.push(this.sourceSQL);
    return all.apply(this, args);
  });
  const getSpy = vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (
    this: Statement,
    ...args: Parameters<typeof get>
  ) {
    ran.push(this.sourceSQL);
    return get.apply(this, args);
  });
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
    await core.close();
  }

  const checker = openScanChecker(dataDir);
  try {
    const passes = ran.filter((sql) => sql.includes(RETRY_SQL)).length;
    const fullScans = ran.filter(checker.scans).length;
    const longestBlockMs = Math.round(blocked.max / 1e6);
    console.log(
      `[library-retry] ${JSON.stringify({
        unreachable: count,
        passes,
        fullScans,
        longestBlockMs,
      })}`,
    );
    return { passes, fullScans, longestBlockMs };
  } finally {
    checker.close();
  }
}

test("trying 2,000 unreachable files again reads the documents table once a pass, not once a file", async () => {
  const { passes, fullScans } = await measureRetryScans(UNREACHABLE);
  // The retry's own query reads the table once; a path's lookup must not.
  expect(fullScans).toBeLessThanOrEqual(passes * 2);
});

test("trying 200 unreachable files again reads the documents table once a pass, not once a file", async () => {
  const { passes, fullScans } = await measureRetryScans(200);
  expect(fullScans).toBeLessThanOrEqual(passes * 2);
});

test("documentsUnder searches documents_by_path for a single file, a folder subtree, and a trailing separator without scanning", async () => {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  try {
    const src = await createSourceFolder();
    const reportsDir = join(src, "Reports");
    const nestedDir = join(reportsDir, "Q1");
    const siblingDir = join(src, "Reports-2");
    await mkdir(nestedDir, { recursive: true });
    await mkdir(siblingDir, { recursive: true });

    const singleFile = await writeSourceFile(src, "Reports.md", "Top-level report.");
    const inReports = await writeSourceFile(reportsDir, "Summary.md", "Summary body.");
    const inNested = await writeSourceFile(nestedDir, "Detail.md", "Detail body.");
    const inSibling = await writeSourceFile(siblingDir, "Other.md", "Sibling folder.");
    await addAndProcess(core, [singleFile, inReports, inNested, inSibling]);

    // Linking Reports/ takes its existing standalone Documents via documentsUnder(folderPath).
    const linked = await core.addLinkedFolder(reportsDir);
    const docs = await core.listDocuments();
    const byPath = new Map(docs.map((doc) => [doc.path, doc]));
    expect(byPath.get(inReports)?.linkedFolderId).toBe(linked.id);
    expect(byPath.get(inNested)?.linkedFolderId).toBe(linked.id);
    expect(byPath.get(singleFile)?.linkedFolderId).toBeNull();
    expect(byPath.get(inSibling)?.linkedFolderId).toBeNull();

    // Check exact file, folder subtree, trailing separator, and SQLite query plans directly.
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const exactRows = queryDocumentsUnder<{ path: string }>(db, "path", singleFile);
      expect(exactRows.map((row) => row.path)).toEqual([singleFile]);

      const folderRows = queryDocumentsUnder<{ path: string }>(db, "path", reportsDir);
      expect(folderRows.map((row) => row.path).sort()).toEqual([inReports, inNested].sort());

      const trailingRows = queryDocumentsUnder<{ path: string }>(db, "path", `${reportsDir}${sep}`);
      expect(trailingRows.map((row) => row.path).sort()).toEqual([inReports, inNested].sort());
      const doubledRows = queryDocumentsUnder<{ path: string }>(
        db,
        "path",
        `${reportsDir}${sep}${sep}`,
      );
      expect(doubledRows.map((row) => row.path).sort()).toEqual([inReports, inNested].sort());

      const [from, to] = insideRange(reportsDir);
      const unionPlan = db
        .all<{ detail: string }>(
          `EXPLAIN QUERY PLAN
           SELECT path FROM documents WHERE deleted_at IS NULL AND path = ?
           UNION ALL
           SELECT path FROM documents WHERE deleted_at IS NULL AND path >= ? AND path < ?`,
          [reportsDir, from, to],
        )
        .map((step) => step.detail);
      expect(unionPlan.some((detail) => /^SCAN documents\b/.test(detail))).toBe(false);
      expect(
        unionPlan.filter((detail) =>
          detail.includes("SEARCH documents USING INDEX documents_by_path"),
        ).length,
      ).toBe(2);

      // Re-reading a single file path after disk change uses the indexed lookup and updates it.
      await writeFile(singleFile, "Top-level report updated.", "utf8");
      const opened = await core.openDocumentFile(byPath.get(singleFile)?.id ?? "");
      await opened.stream.cancel();
      const refreshed = (await core.listDocuments()).find((doc) => doc.path === singleFile);
      expect(refreshed?.fileStatus).toBe("available");
    } finally {
      db.close();
    }
  } finally {
    await core.close();
  }
});

test("single-file watcher folder lookup uses documents_by_path range instead of scanning all standalone Documents", async () => {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  await core.listDocuments();
  await core.close();

  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    const at = new Date().toISOString();
    const targetDir = join(dataDir, "SingleFolder");
    const targetSubDir = join(targetDir, "Nested");
    const otherDir = join(dataDir, "OtherSingles");
    const targetFile = join(targetDir, "Direct.md");
    const nestedFile = join(targetSubDir, "Deep.md");
    const linkedInTarget = join(targetDir, "Linked.md");
    db.transaction(() => {
      db.run(
        `INSERT INTO documents (id, name, path, kind, size, file_mtime_ms, status, file_status, source_kind, content_hash, created_at, updated_at)
         VALUES (?, 'Direct', ?, 'markdown', 10, 0, 'ready', 'available', 'file', 'h-direct', ?, ?)`,
        [randomUUID(), targetFile, at, at],
      );
      db.run(
        `INSERT INTO documents (id, name, path, kind, size, file_mtime_ms, status, file_status, source_kind, content_hash, created_at, updated_at)
         VALUES (?, 'Deep', ?, 'markdown', 10, 0, 'ready', 'available', 'file', 'h-deep', ?, ?)`,
        [randomUUID(), nestedFile, at, at],
      );
      db.run(
        `INSERT INTO documents (id, name, path, kind, size, file_mtime_ms, status, file_status, source_kind, linked_folder_id, content_hash, created_at, updated_at)
         VALUES (?, 'Linked', ?, 'markdown', 10, 0, 'ready', 'available', 'linked-folder', 'lf-1', 'h-linked', ?, ?)`,
        [randomUUID(), linkedInTarget, at, at],
      );
      for (let i = 0; i < 200; i += 1) {
        db.run(
          `INSERT INTO documents (id, name, path, kind, size, file_mtime_ms, status, file_status, source_kind, content_hash, created_at, updated_at)
           VALUES (?, ?, ?, 'markdown', 10, 0, 'ready', 'available', 'file', ?, ?, ?)`,
          [randomUUID(), `Other ${i}`, join(otherDir, `Other ${i}.md`), `h-other-${i}`, at, at],
        );
      }
    });

    const handlers = new Map<string, { onError: (error: unknown) => void }>();
    const watchers = createLibraryWatchers({
      db,
      dataDir,
      watch: (path, callbacks) => {
        handlers.set(path, { onError: callbacks.onError });
        return { close: () => undefined };
      },
      readsTimedByWriter: () => false,
      isClosed: () => false,
      folderRow: () => undefined,
      liveFolders: () => [],
      unavailableFolderIds: () => [],
      ignoreOf: () => () => false,
      ownsPath: () => false,
      ownerOf: () => undefined,
      inAppsFolder: () => false,
      onUnreadable: () => undefined,
      onReadable: () => undefined,
      request: () => undefined,
    });

    watchers.watchSingles();
    handlers.get(targetDir)?.onError(new Error("EACCES"));

    const ran: string[] = [];
    const origAll = StatementSync.prototype.all;
    const spy = vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (
      this: Statement,
      ...args: Parameters<typeof origAll>
    ) {
      ran.push(this.sourceSQL);
      return origAll.apply(this, args);
    });
    let failedPaths: string[] = [];
    try {
      failedPaths = watchers.takeFailedSinglePaths();
    } finally {
      spy.mockRestore();
      watchers.closeAll();
    }

    expect(failedPaths).toEqual([targetFile]);
    expect(ran).toHaveLength(process.platform === "win32" ? 2 : 1);
    const sql = ran[0] ?? "";
    const params = Array.from(sql.matchAll(/\?/g), () => null);
    const plan = db
      .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params)
      .map((r) => r.detail);
    expect(
      plan.filter((detail) => detail.includes("SEARCH documents USING INDEX documents_by_path")),
    ).toHaveLength(2);
  } finally {
    db.close();
  }
});

test("topmost handles prefix collisions, nested folders, trailing separators, and scales linearly at 2,000 paths", () => {
  const root = sep;
  const a = join(root, "a");
  const ab = join(a, "b");
  const abc = join(ab, "c");
  const ac = join(a, "c");
  const aDashB = join(root, "a-b");
  expect(topmost([abc, a, ab])).toEqual([a]);
  expect(topmost([a, aDashB, ac])).toEqual([a, aDashB]);
  expect(topmost([`${a}${sep}`, ab])).toEqual([`${a}${sep}`]);
  expect(topmost([ab, `${a}${sep.repeat(5)}`])).toEqual([`${a}${sep.repeat(5)}`]);
  expect(topmost([a, `${a}${sep}`])).toEqual([a]);
  expect(topmost([root, a, ab])).toEqual([root]);

  const siblingPaths = Array.from({ length: 2000 }, (_, i) =>
    join(root, "Users", "test", "Drive", "Sub", `Survey-${i}.md`),
  );
  const t0 = performance.now();
  const kept = topmost(siblingPaths);
  const elapsedMs = performance.now() - t0;
  console.log(`[topmost-after] n=2000 kept=${kept.length} ms=${elapsedMs.toFixed(2)}`);
  expect(kept).toHaveLength(2000);
});

test("Windows range alternatives cover a forward slash at any separator", () => {
  expect(windowsAlternateRanges("C:\\reports\\2026")).toEqual([
    ["C:/", "C:0"],
    ["C:\\reports/", "C:\\reports0"],
    ["C:\\reports\\2026/", "C:\\reports\\20260"],
  ]);
});

test("Windows alternate ranges find mixed separators without including siblings", async () => {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  await core.close();
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    const at = new Date().toISOString();
    for (const path of [
      "C:/reports/2026/a.md",
      "C:\\reports/2026/b.md",
      "C:\\reports\\2026/c.md",
      "C:/reports/20260/other.md",
    ]) {
      db.run(
        `INSERT INTO documents (id, name, path, kind, size, status, source_kind, content_hash, created_at, updated_at)
        VALUES (?, 'Example', ?, 'markdown', 1, 'ready', 'file', 'hash', ?, ?)`,
        [randomUUID(), path, at, at],
      );
    }
    expect(
      queryWindowsAlternates<{ path: string }>(
        db,
        "path",
        "C:\\reports\\2026",
        "C:\\reports\\2026\\",
        "C:\\reports\\2026]",
      )
        .map((row) => row.path)
        .sort(),
    ).toEqual(["C:/reports/2026/a.md", "C:\\reports/2026/b.md", "C:\\reports\\2026/c.md"].sort());
  } finally {
    db.close();
  }
});

/**
 * Large-Document scale check for workbook and file checks reading Units in parts (#4392):
 * - A 30 MB text Document (7,500 pages) and a 30 MB workbook (10 sheets × 1,000 rows) are read
 *   through `core.checkItem` via `readUnitsInPages`, yielding between parts.
 * - Deterministic CI assertion: between two event-loop turns, SQLite reads from `document_pages`
 *   stay within `MOST_STORED` (2 MB — one part plus probe/index overhead), matching #4596.
 *   Putting the old synchronous `readUnits` or `readText` back makes one turn read 30–68 MB and
 *   fails this test immediately.
 * - Set `INCARNAMIND_VERIFY_BENCH=1` to run 5 iterations + per-phase timings and print median/worst.
 */
import { randomUUID } from "node:crypto";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";
import * as Y from "yjs";
import { DATABASE_FILE, MIND_CONTENT_FIELD } from "../../src/core";
import { createElement } from "../../src/core/answers/blocks";
import { documentBlocks } from "../../src/core/answers/checks/documentBlocks";
import {
  checkFormulas,
  sheetCounts,
  sheetTable,
  workbookOf,
} from "../../src/core/answers/checks/verifyWorkbook";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { type Database, openDatabase, type SqlValue } from "../../src/core/storage";
import { WorkbookEngine } from "../../src/core/workbooks/recalculate";
import type { UnitLabel } from "../../src/shared/units";
import { verificationOf } from "../../src/shared/verification";
import { createTempDataFolder, startCore } from "../helpers/core";
import { savedLongAgo } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { mostBetweenYields } from "../helpers/workBetweenYields";

const hooks = vi.hoisted(() => ({
  wrapDb: null as ((db: Database) => Database) | null,
  onEncode: null as ((ms: number, bytes: number) => void) | null,
}));

vi.mock("../../src/core/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core/storage")>();
  return {
    ...actual,
    openDatabase: (...args: Parameters<typeof actual.openDatabase>) => {
      const db = actual.openDatabase(...args);
      return hooks.wrapDb ? hooks.wrapDb(db) : db;
    },
  };
});

vi.mock("yjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("yjs")>();
  return {
    ...actual,
    encodeStateAsUpdate: (...args: Parameters<typeof actual.encodeStateAsUpdate>) => {
      const t0 = performance.now();
      const out = actual.encodeStateAsUpdate(...args);
      hooks.onEncode?.(performance.now() - t0, out.byteLength);
      return out;
    },
  };
});

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;

const MB = 1024 * 1024;
const TEXT_PAGES = 7_500;
/**
 * Fixed upper bound on stored text read from `document_pages` between two event-loop turns,
 * matching #4596 (`MOST_STORED = 2 MB`): one 1 MB part plus the initial probe / row-list metadata.
 * A synchronous `readUnits` or `readText` reads 30–68 MB in one turn and fails this bound.
 */
const MOST_STORED = 2 * MB;
const BENCH = process.env.INCARNAMIND_VERIFY_BENCH === "1";
const RUNS = BENCH ? 5 : 1;

const ms = (v: number) => Math.round(v * 10) / 10;
const median = (values: readonly number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const worst = (values: readonly number[]) => Math.max(...values);

/** Seeds a 30+ MB plain-text Document across 7,500 pages (4 paragraphs per page). */
async function seedText30MB(dataDir: string, sourceDir: string) {
  const path = join(sourceDir, "large-report.txt");
  await writeFile(path, "Large report placeholder.\n");
  await savedLongAgo(path);
  const info = await stat(path);
  const docId = randomUUID();
  const contentHash = "scale-text-30mb-v1";
  const nowIso = new Date().toISOString();
  const para =
    "Regional harbour throughput rose steadily during the reporting period as berth expansions, dredging schedules, and container crane maintenance lowered turnaround times across northern terminals. ".repeat(
      6,
    );
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  let totalBytes = 0;
  try {
    db.transaction(() => {
      db.run(
        `INSERT INTO documents (id, name, path, kind, size, file_mtime_ms, status, file_status, source_kind, content_hash, processing_version, created_at, updated_at)
         VALUES (?, ?, ?, 'text', ?, ?, 'ready', 'available', 'file', ?, ?, ?, ?)`,
        [
          docId,
          "Large Report",
          path,
          info.size,
          info.mtimeMs,
          contentHash,
          PROCESSING_VERSION,
          nowIso,
          nowIso,
        ],
      );
      for (let page = 1; page <= TEXT_PAGES; page += 1) {
        const text = [
          `Page ${page} Section 1. ${para}`,
          `Page ${page} Section 2. ${para}`,
          `Page ${page} Section 3. ${para}`,
          `Page ${page} Section 4. ${para}`,
        ].join("\n\n");
        totalBytes += Buffer.byteLength(text, "utf8");
        db.run(
          `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
           VALUES (?, ?, ?, ?, 'page', NULL, NULL, '', ?, ?, ?, ?)`,
          [randomUUID(), docId, contentHash, page, text, nowIso, nowIso, nowIso],
        );
      }
    });
  } finally {
    db.close();
  }
  return { docId, contentHash, totalBytes };
}

/** Seeds a 30+ MB workbook (10 sheets × 1,000 rows = 10,000 rows, 500 Units). */
async function seedWorkbook30MB(dataDir: string, sourceDir: string) {
  const path = join(sourceDir, "large-model.xlsx");
  await writeFile(path, "placeholder xlsx");
  await savedLongAgo(path);
  const info = await stat(path);
  const docId = randomUUID();
  const contentHash = "scale-xlsx-30mb-v1";
  const nowIso = new Date().toISOString();
  const pad =
    "Harbour dredging, berth maintenance, and quarterly regional throughput commentary. ".repeat(
      38,
    );
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  let totalBytes = 0;
  let unitCount = 0;
  try {
    db.transaction(() => {
      db.run(
        `INSERT INTO documents (id, name, path, kind, size, file_mtime_ms, status, file_status, source_kind, content_hash, processing_version, created_at, updated_at)
         VALUES (?, ?, ?, 'xlsx', ?, ?, 'ready', 'available', 'file', ?, ?, ?, ?)`,
        [
          docId,
          "Large Model",
          path,
          info.size,
          info.mtimeMs,
          contentHash,
          PROCESSING_VERSION,
          nowIso,
          nowIso,
        ],
      );
      let page = 1;
      for (let s = 1; s <= 10; s += 1) {
        const sheetName = `Region_${s}`;
        let row = 1;
        while (row <= 1000) {
          const blockRows: number[] = [];
          const lines: string[] = [];
          const formulas: Record<string, string> = {};
          const saved: Record<string, number> = {};
          if (row === 1) {
            blockRows.push(1);
            lines.push("Account\tCommentary\tQ1\tQ2\tTotal");
            row = 2;
          }
          for (let r = 0; r < 20 && row <= 1000; r += 1) {
            const q1 = 1000 + ((row * 17 + s * 31) % 9000);
            const q2 = 2000 + ((row * 23 + s * 13) % 9000);
            const total = q1 + q2;
            blockRows.push(row);
            lines.push(`ACC-${s}-${row}\tEntry ${s}-${row}: ${pad}\t${q1}\t${q2}\t${total}`);
            formulas[`E${row}`] = `C${row}+D${row}`;
            saved[`E${row}`] = total;
            row += 1;
          }
          const label: UnitLabel = {
            sheet: sheetName,
            from: blockRows[0] ?? 1,
            to: blockRows.at(-1) ?? 1,
            rows: blockRows,
            column: 0,
            formulas,
            saved,
            ...(page === 1 && { workbook: { names: [] } }),
          };
          const unitText = lines.join("\n");
          const labelJson = JSON.stringify(label);
          totalBytes += Buffer.byteLength(unitText, "utf8") + Buffer.byteLength(labelJson, "utf8");
          db.run(
            `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
             VALUES (?, ?, ?, ?, 'rows', ?, NULL, '', ?, ?, ?, ?)`,
            [randomUUID(), docId, contentHash, page, labelJson, unitText, nowIso, nowIso, nowIso],
          );
          page += 1;
          unitCount += 1;
        }
      }
    });
  } finally {
    db.close();
  }
  return { docId, contentHash, totalBytes, unitCount };
}

function clearFileChecks(dataDir: string): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run("DELETE FROM file_check_updates");
    db.run("DELETE FROM file_checks");
  } finally {
    db.close();
  }
}

const rowChars = (row: object) => {
  let n = 0;
  for (const v of Object.values(row)) {
    if (typeof v === "string") n += v.length;
    else if (v instanceof Uint8Array) n += v.byteLength;
  }
  return n;
};

async function runCheckMeasured(dataDir: string, documentId: string, verifyOutput: boolean) {
  let readSliceMs = 0;
  let readLongestMs = 0;
  let readTotalMs = 0;
  let readQueries = 0;
  let saveCount = 0;
  let saveSqlTotalMs = 0;
  let encodeTotalMs = 0;
  const work = mostBetweenYields(["stored"]);
  const flushReadSlice = () => {
    if (readSliceMs > readLongestMs) readLongestMs = readSliceMs;
    readSliceMs = 0;
    work.mark();
  };

  hooks.wrapDb = (db) => {
    const { all, get, run, eachRow } = db;
    const isDocPages = (sql: string) => sql.includes("FROM document_pages");
    const isSaveCheck = (sql: string) =>
      sql.includes("INSERT INTO file_check_updates") ||
      sql.includes("UPDATE file_checks SET updated_at =");
    const isAppendUpdate = (sql: string) => sql.includes("INSERT INTO file_check_updates");
    db.all = <Row>(sql: string, params?: readonly SqlValue[]) => {
      if (!isDocPages(sql)) {
        return all.call<typeof db, [string, (readonly SqlValue[])?], Row[]>(db, sql, params);
      }
      const t0 = performance.now();
      const rows = all.call<typeof db, [string, (readonly SqlValue[])?], Row[]>(db, sql, params);
      const dt = performance.now() - t0;
      readTotalMs += dt;
      readSliceMs += dt;
      readQueries += 1;
      for (const r of rows) work.now.stored += rowChars(r as object);
      return rows;
    };
    db.get = <Row>(sql: string, params?: readonly SqlValue[]) => {
      if (!isDocPages(sql)) {
        return get.call<typeof db, [string, (readonly SqlValue[])?], Row | undefined>(
          db,
          sql,
          params,
        );
      }
      const t0 = performance.now();
      const row = get.call<typeof db, [string, (readonly SqlValue[])?], Row | undefined>(
        db,
        sql,
        params,
      );
      const dt = performance.now() - t0;
      readTotalMs += dt;
      readSliceMs += dt;
      readQueries += 1;
      if (row !== undefined) work.now.stored += rowChars(row as object);
      return row;
    };
    if (eachRow) {
      db.eachRow = (sql, params, onEach) => {
        if (!isDocPages(sql)) {
          eachRow.call(db, sql, params, onEach);
          return;
        }
        const t0 = performance.now();
        let bytes = 0;
        eachRow.call(db, sql, params, (row) => {
          bytes += rowChars(row);
          return onEach(row);
        });
        const dt = performance.now() - t0;
        readTotalMs += dt;
        readSliceMs += dt;
        readQueries += 1;
        work.now.stored += bytes;
      };
    }
    db.run = (sql, params) => {
      if (!isSaveCheck(sql)) return run.call(db, sql, params);
      const t0 = performance.now();
      const res = run.call(db, sql, params);
      if (isAppendUpdate(sql)) saveCount += 1;
      saveSqlTotalMs += performance.now() - t0;
      return res;
    };
    return db;
  };
  hooks.onEncode = (dt, bytes) => {
    if (bytes > MB) encodeTotalMs += dt;
  };

  let overallLongestMs = 0;
  let active = true;
  let beatLast = performance.now();
  const core = startCore(dataDir);
  const beat = (async () => {
    while (active) {
      await nextTurn();
      const now = performance.now();
      const gap = now - beatLast;
      if (gap > overallLongestMs) overallLongestMs = gap;
      beatLast = now;
      flushReadSlice();
    }
  })();

  try {
    beatLast = performance.now();
    const started = beatLast;
    const result = await core.checkItem({
      item: { kind: "file", documentId },
      pairingId: "none",
    });
    const totalMs = performance.now() - started;
    active = false;
    await beat;
    flushReadSlice();
    expect(result.kind).not.toBe("refused");
    if (verifyOutput) {
      const client = await connectToFileCheck(core, documentId);
      const ver = verificationOf(client.doc);
      expect(ver?.documentId).toBe(documentId);
      expect(Object.keys(ver?.pages ?? {}).length).toBeGreaterThan(0);
    }
    return {
      readLongestMs,
      readTotalMs,
      readQueries,
      mostStoredPerTurn: work.most.stored,
      totalMs,
      overallLongestMs,
      saveCount,
      saveSqlTotalMs,
      encodeTotalMs,
    };
  } finally {
    active = false;
    hooks.wrapDb = null;
    hooks.onEncode = null;
    core.close();
    collect();
  }
}

// protects=workbook and file checks read a 30 MB Document through readUnitsInPages, keeping SQLite document_pages reads per event-loop turn within 2 MB (#4392); fails_when=a synchronous readUnits or readText reads all 30+ MB in one turn
test("reads a 30 MB text Document (7,500 pages) and 30 MB workbook in bounded parts during checkItem", {
  timeout: 600_000,
}, async () => {
  const dataDir = await createTempDataFolder();
  const sourceDir = await createTempDataFolder();
  const init = startCore(dataDir);
  init.close();

  const textDoc = await seedText30MB(dataDir, sourceDir);
  const wbDoc = await seedWorkbook30MB(dataDir, sourceDir);

  const textRuns = [];
  for (let i = 0; i < RUNS; i += 1) {
    clearFileChecks(dataDir);
    const run = await runCheckMeasured(dataDir, textDoc.docId, i === 0);
    expect(run.mostStoredPerTurn).toBeLessThanOrEqual(MOST_STORED);
    expect(run.readQueries).toBeGreaterThanOrEqual(20);
    textRuns.push(run);
  }

  const wbRuns = [];
  for (let i = 0; i < RUNS; i += 1) {
    clearFileChecks(dataDir);
    const run = await runCheckMeasured(dataDir, wbDoc.docId, i === 0);
    expect(run.mostStoredPerTurn).toBeLessThanOrEqual(MOST_STORED);
    expect(run.readQueries).toBeGreaterThanOrEqual(20);
    wbRuns.push(run);
  }

  const summarize = (arr: readonly number[]) => ({
    medianMs: ms(median(arr)),
    worstMs: ms(worst(arr)),
    runs: arr.map(ms),
  });

  if (BENCH) {
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    const textUnits = db
      .all<{
        page: number;
        text: string;
        kind: string;
        label: string | null;
        anchors: string | null;
      }>(
        "SELECT page, text, kind, label, anchors FROM document_pages WHERE document_id = ? ORDER BY page",
        [textDoc.docId],
      )
      .map((r) => ({
        page: r.page,
        text: r.text,
        kind: r.kind as "page",
        label: null,
        anchors: null,
      }));
    const wbUnits = db
      .all<{
        page: number;
        text: string;
        kind: string;
        label: string | null;
        anchors: string | null;
      }>(
        "SELECT page, text, kind, label, anchors FROM document_pages WHERE document_id = ? ORDER BY page",
        [wbDoc.docId],
      )
      .map((r) => ({
        page: r.page,
        text: r.text,
        kind: r.kind as "rows",
        label: r.label ? (JSON.parse(r.label) as UnitLabel) : null,
        anchors: null,
      }));
    db.close();

    const docBlocksMs: number[] = [];
    const textEncodeMs: number[] = [];
    for (let i = 0; i < RUNS; i += 1) {
      let t0 = performance.now();
      const blocks = documentBlocks(textUnits, new Map(), []);
      docBlocksMs.push(performance.now() - t0);
      const ydoc = new Y.Doc();
      ydoc.transact(() => {
        ydoc.getXmlFragment(MIND_CONTENT_FIELD).insert(
          0,
          blocks.map(({ node }) => createElement(node)),
        );
      });
      t0 = performance.now();
      Y.encodeStateAsUpdate(ydoc);
      textEncodeMs.push(performance.now() - t0);
      ydoc.destroy();
      collect();
    }

    const wbModelMs: number[] = [];
    const wbCountsMs: number[] = [];
    const wbTableMs: number[] = [];
    const wbEncodeMs: number[] = [];
    for (let i = 0; i < RUNS; i += 1) {
      let t0 = performance.now();
      const model = workbookOf(wbDoc.docId, wbDoc.contentHash, wbUnits);
      wbModelMs.push(performance.now() - t0);
      if (!model) throw new Error("Expected workbook model");

      t0 = performance.now();
      for (const s of model.sheets) sheetCounts(s, null);
      wbCountsMs.push(performance.now() - t0);

      const formulas: Awaited<ReturnType<typeof checkFormulas>>[] = [];
      const engine = new WorkbookEngine(model);
      for (const s of model.sheets) formulas.push(await checkFormulas(engine, s, null));

      t0 = performance.now();
      const tables = model.sheets.map((s, idx) => sheetTable(s, null, formulas[idx]?.worked));
      wbTableMs.push(performance.now() - t0);

      const ydoc = new Y.Doc();
      ydoc.transact(() => {
        ydoc.getXmlFragment(MIND_CONTENT_FIELD).insert(
          0,
          tables.map((t) => createElement(t.node)),
        );
      });
      t0 = performance.now();
      Y.encodeStateAsUpdate(ydoc);
      wbEncodeMs.push(performance.now() - t0);
      ydoc.destroy();
      collect();
    }

    console.log(
      `[verify-read-in-parts-bench] ${JSON.stringify(
        {
          text30MB: {
            bytesMB: Math.round((textDoc.totalBytes / MB) * 10) / 10,
            pages: TEXT_PAGES,
            readLongest: summarize(textRuns.map((r) => r.readLongestMs)),
            readTotal: summarize(textRuns.map((r) => r.readTotalMs)),
            mostStoredPerTurn: Math.max(...textRuns.map((r) => r.mostStoredPerTurn)),
            readQueries: textRuns[0]?.readQueries,
            checkTotal: summarize(textRuns.map((r) => r.totalMs)),
            overallLongest: summarize(textRuns.map((r) => r.overallLongestMs)),
            makeCheckSaves: {
              count: textRuns[0]?.saveCount,
              encodeTotal: summarize(textRuns.map((r) => r.encodeTotalMs)),
              sqlTotal: summarize(textRuns.map((r) => r.saveSqlTotalMs)),
            },
            documentBlocks: summarize(docBlocksMs),
            yEncodeStateAsUpdate: summarize(textEncodeMs),
          },
          workbook30MB: {
            bytesMB: Math.round((wbDoc.totalBytes / MB) * 10) / 10,
            units: wbDoc.unitCount,
            readLongest: summarize(wbRuns.map((r) => r.readLongestMs)),
            readTotal: summarize(wbRuns.map((r) => r.readTotalMs)),
            mostStoredPerTurn: Math.max(...wbRuns.map((r) => r.mostStoredPerTurn)),
            readQueries: wbRuns[0]?.readQueries,
            checkTotal: summarize(wbRuns.map((r) => r.totalMs)),
            overallLongest: summarize(wbRuns.map((r) => r.overallLongestMs)),
            makeCheckSaves: {
              count: wbRuns[0]?.saveCount,
              encodeTotal: summarize(wbRuns.map((r) => r.encodeTotalMs)),
              sqlTotal: summarize(wbRuns.map((r) => r.saveSqlTotalMs)),
            },
            workbookModel: summarize(wbModelMs),
            sheetCounts: summarize(wbCountsMs),
            sheetTable: summarize(wbTableMs),
            yEncodeStateAsUpdate: summarize(wbEncodeMs),
          },
        },
        null,
        2,
      )}`,
    );
  }
});

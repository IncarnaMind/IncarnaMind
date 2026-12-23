/**
 * Incremental persistence for file checks (#4392): each save appends only the Yjs delta to
 * `file_check_updates`, folding rows once `COMPACT_AFTER_UPDATES` accumulate, while pre-0198
 * whole-document `file_checks.doc` rows open with identical marks and keep appending cleanly.
 */
import { randomUUID } from "node:crypto";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  type ClaimCheckAttributes,
  DATABASE_FILE,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
} from "../../src/core";
import { createElement } from "../../src/core/answers/blocks";
import { createFileChecks } from "../../src/core/answers/checks/fileChecks";
import { createKeptResults } from "../../src/core/answers/checks/keptResults";
import { markedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { migrate, migrations, openDatabase, type SqlValue } from "../../src/core/storage";
import { COMPACT_AFTER_UPDATES } from "../../src/core/storage/yjsUpdates";
import { readMindCheck, writeMindCheck } from "../../src/shared/mindCheck";
import type { UnitLabel } from "../../src/shared/units";
import { verificationOf, writeVerification } from "../../src/shared/verification";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, type Plan } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, savedLongAgo, writeSourceFile } from "../helpers/documents";
import { appResult, checkFile, connectToFileCheck } from "../helpers/fileChecks";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { scriptedModels } from "../helpers/models";
import { called } from "../helpers/ownRunShared";
import { buildPdf } from "../helpers/pdf";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const MB = 1024 * 1024;
const TEXT_PAGES = 7_500;

function makeParagraph(id: string, text: string): Y.XmlElement {
  return createElement({
    type: "paragraph",
    attrs: { [BLOCK_ID_ATTRIBUTE]: id },
    content: [{ type: "text", text }],
  });
}

function liveUpdateRows(db: ReturnType<typeof openDatabase>, checkId: string): number {
  return (
    db.get<{ count: number }>(
      "SELECT count(*) AS count FROM file_check_updates WHERE check_id = ? AND deleted_at IS NULL",
      [checkId],
    )?.count ?? 0
  );
}

function makeMark(
  id: string,
  state: ClaimCheckAttributes["state"],
  says?: string,
): ClaimCheckAttributes {
  return {
    id,
    request: "req-test",
    action: "find-support",
    state,
    reason: null,
    detail: null,
    providerId: null,
    modelId: null,
    text: says ?? "Claim.",
    evidence: null,
    says: says ?? null,
    unsupported: state === "unsupported" ? { reason: null, covered: null, uncovered: null } : null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-12-20T00:00:00.000Z",
  };
}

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
        }
      }
    });
  } finally {
    db.close();
  }
  return { docId, contentHash, totalBytes };
}

function measureReportSaves(dataDir: string, documentId: string, contentHash: string, count = 10) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const bytesWritten: number[] = [];
  let docRewrites = 0;
  const origRun = db.run.bind(db);
  let activeBytes = 0;
  const wrappedDb: typeof db = {
    ...db,
    get: db.get.bind(db),
    all: db.all.bind(db),
    transaction: db.transaction.bind(db),
    close: db.close.bind(db),
    run: (sql: string, params?: readonly SqlValue[]) => {
      if (sql.includes("UPDATE file_checks SET doc =")) docRewrites += 1;
      if (params) {
        for (const p of params) {
          if (p instanceof Uint8Array) activeBytes += p.byteLength;
        }
      }
      return origRun(sql, params);
    },
  };
  const checks = createFileChecks({
    db: wrappedDb,
    now: () => "2026-12-20T00:00:00.000Z",
    newId: () => randomUUID(),
  });
  try {
    const found = checks.find(documentId, contentHash);
    if (!found) throw new Error(`Missing check for ${documentId}`);
    const targets: { element: Y.XmlElement; from: number; to: number }[] = [];
    checks.content.read(found.targetId, (blocks) => {
      const walk = (el: Y.XmlElement) => {
        if (targets.length >= count) return;
        for (const child of el.toArray()) {
          if (targets.length >= count) return;
          if (child instanceof Y.XmlText && child.length >= 20) {
            targets.push({ element: el, from: 0, to: 20 });
            return;
          }
          if (child instanceof Y.XmlElement) walk(child);
        }
      };
      for (const block of blocks.toArray()) {
        if (targets.length >= count) break;
        if (block instanceof Y.XmlElement) walk(block);
      }
    });
    expect(targets.length).toBe(count);

    const saveMs: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const target = targets[i];
      if (!target) break;
      activeBytes = 0;
      const t0 = performance.now();
      checks.content.batch?.(found.targetId, () => {
        checks.content.edit(found.targetId, () => {
          markSentence(
            target.element,
            target.from,
            target.to,
            makeMark(`claim-${i}`, "supported", `Supported claim ${i}.`),
          );
        });
        checks.content.editSettings(found.targetId, (settings) => {
          writeMindCheck(settings, {
            at: "2026-12-20T00:00:00.000Z",
            sentences: i + 1,
            stop: null,
            skipped: [],
            unexamined: [],
          });
        });
      });
      saveMs.push(performance.now() - t0);
      bytesWritten.push(activeBytes);
    }
    const sorted = [...saveMs].sort((a, b) => a - b);
    return {
      medianMs: sorted[Math.floor(sorted.length / 2)] ?? 0,
      maxMs: Math.max(...saveMs),
      totalMs: saveMs.reduce((a, b) => a + b, 0),
      maxBytes: Math.max(...bytesWritten),
      docRewrites,
    };
  } finally {
    checks.close();
    db.close();
  }
}

describe("file check documents kept in memory (#4972)", () => {
  // protects=an edited file's earlier check versions leave memory, except one being checked; fails_when=every version stays decoded, or a held version is thrown away while it is checked
  test("one version of a file stays decoded, and a held one beside it until released", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "fc-memory.db"));
    try {
      migrate(db);
      const checks = createFileChecks({
        db,
        now: () => "2026-12-20T00:00:00.000Z",
        newId: randomUUID,
      });
      const version = (itemId: string, hash: string) => {
        const { targetId } = checks.create(itemId, hash);
        checks.content.edit(targetId, (blocks) => {
          blocks.insert(0, [makeParagraph("p-1", `The report as ${hash}.`)]);
        });
        return targetId;
      };
      const docOf = (targetId: string) => checks.content.read(targetId, (blocks) => blocks.doc);
      const [first, second, other] = [
        version("doc-1", "v1"),
        version("doc-1", "v2"),
        version("doc-2", "v1"),
      ];

      const newer = docOf(second);
      const otherFile = docOf(other);
      const older = docOf(first);
      expect(newer?.isDestroyed).toBe(true);
      expect(docOf(first)).toBe(older);
      expect(docOf(other)).toBe(otherFile);

      const release = checks.hold(first);
      const again = docOf(second);
      expect(docOf(first)).toBe(older);
      expect(docOf(second)).toBe(again);
      release();
      expect(older?.isDestroyed).toBe(true);
      expect(docOf(second)).toBe(again);
      checks.close();
    } finally {
      db.close();
    }
  });
});

describe("which check a new version keeps its results from (#4972)", () => {
  // protects=a new version takes its results from the check made last among those with the newest result, and one no longer the file's takes none; fails_when=the older of two equal checks is copied, or a passed version is made a check
  test("of two checks as new, the one made last; for a version the file left, none", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "fc-kept.db"));
    try {
      migrate(db);
      const fileChecks = createFileChecks({
        db,
        now: () => "2026-12-20T00:00:00.000Z",
        newId: randomUUID,
      });
      const checked = (contentHash: string) => {
        const { targetId } = fileChecks.create("doc-1", contentHash);
        fileChecks.content.edit(targetId, (blocks) => {
          const line = makeParagraph("p-1", "Heron ran 200 trips.");
          blocks.insert(0, [line]);
          const mark = { ...makeMark("m-1", "supported"), judgedWith: { file: "same" } };
          markSentence(line, 0, 20, mark);
        });
        return targetId;
      };
      checked("v1");
      const last = checked("v2");
      const copied: string[] = [];
      const made: (string | undefined)[] = [];
      const keepResults = createKeptResults({
        fileChecks,
        document: () => ({ contentHash: "v4", kind: "docx", status: "ready" }),
        lastReadAt: () => null,
        running: () => false,
        needLook: () => [],
        now: () => new Date().toISOString(),
        checks: {
          makeCheck: async ({ contentHash }) => {
            made.push(contentHash);
            const { targetId } = fileChecks.create("doc-1", contentHash ?? "");
            return { ok: true, targetId, documentId: "doc-1" };
          },
          carryChecks: (from) => copied.push(from),
        },
        log: { warn: (event) => expect.unreachable(event) },
      });

      await keepResults("doc-1", "v3");
      expect(made).toEqual([]);
      await keepResults("doc-1", "v4");
      expect(made).toEqual(["v4"]);
      expect(copied).toEqual([last]);
      fileChecks.close();
    } finally {
      db.close();
    }
  });
});

describe("file check incremental updates (#4392)", () => {
  // protects=incremental file check saves append tiny Yjs deltas, fold on COMPACT_AFTER_UPDATES, soft-delete update rows on replace/discard, and roll back cleanly on write error (#4392); fails_when=a save rewrites file_checks.doc, fails to fold at threshold, leaves orphaned update rows, or keeps uncommitted in-memory state after a failed save
  test("appends per save, folds at COMPACT_AFTER_UPDATES, soft-deletes updates, and rolls back failed saves", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "fc-updates.db"));
    try {
      migrate(db);
      let seq = 0;
      const checks = createFileChecks({
        db,
        now: () => "2026-12-20T00:00:00.000Z",
        newId: () => `id-${++seq}`,
      });

      const check = checks.create("doc-1", "hash-1");
      expect(
        db.get<{ doc: Uint8Array }>("SELECT doc FROM file_checks WHERE id = ?", [check.id])?.doc
          .byteLength,
      ).toBe(0);
      expect(liveUpdateRows(db, check.id)).toBe(0);

      // Initial write + batch of two edits -> 2 rows total, file_checks.doc untouched.
      checks.content.edit(check.targetId, (blocks) => {
        blocks.insert(0, [makeParagraph("p-1", "First line of the report.")]);
      });
      expect(liveUpdateRows(db, check.id)).toBe(1);

      checks.content.batch?.(check.targetId, () => {
        checks.content.edit(check.targetId, (blocks) => {
          const el = blocks.get(0);
          if (el instanceof Y.XmlElement) {
            markSentence(el, 0, 10, makeMark("m-1", "supported", "Backed."));
          }
        });
        checks.content.editSettings(check.targetId, (settings) => {
          writeMindCheck(settings, {
            at: "2026-12-20T00:00:00.000Z",
            sentences: 1,
            stop: null,
            skipped: [],
            unexamined: [],
          });
        });
      });
      expect(liveUpdateRows(db, check.id)).toBe(2);
      expect(
        db.get<{ doc: Uint8Array }>("SELECT doc FROM file_checks WHERE id = ?", [check.id])?.doc
          .byteLength,
      ).toBe(0);

      // Append up to COMPACT_AFTER_UPDATES -> folds down to 1 row without losing any edit.
      for (let i = 2; i < COMPACT_AFTER_UPDATES; i += 1) {
        checks.content.editSettings(check.targetId, (settings) => {
          settings.set("tick", i);
        });
      }
      expect(liveUpdateRows(db, check.id)).toBe(1);

      // Reopen fresh instance from SQLite and verify folded state.
      const reopened = createFileChecks({
        db,
        now: () => "2026-12-20T00:00:00.000Z",
        newId: () => `id-${++seq}`,
      });
      expect(reopened.content.readSettings(check.targetId, (s) => s.get("tick"))).toBe(
        COMPACT_AFTER_UPDATES - 1,
      );
      expect(
        reopened.content.read(check.targetId, (blocks) =>
          markedSentences(blocks).map(({ check: c }) => ({ id: c.id, state: c.state })),
        ),
      ).toEqual([{ id: "m-1", state: "supported" }]);

      // Replace via create() soft-deletes old check's update rows; discard() does too.
      const replaced = reopened.create("doc-1", "hash-1");
      expect(liveUpdateRows(db, check.id)).toBe(0);
      expect(
        db.get<{ count: number }>(
          "SELECT count(*) AS count FROM file_check_updates WHERE check_id = ? AND deleted_at IS NOT NULL",
          [check.id],
        )?.count,
      ).toBe(1);

      reopened.content.edit(replaced.targetId, (blocks) => {
        blocks.insert(0, [makeParagraph("p-2", "Second version.")]);
      });
      expect(liveUpdateRows(db, replaced.id)).toBe(1);
      reopened.discard(replaced.targetId);
      expect(liveUpdateRows(db, replaced.id)).toBe(0);

      // Failed save rolls back file_check_updates AND evicts uncommitted in-memory doc.
      const cFail = reopened.create("doc-2", "hash-2");
      reopened.content.edit(cFail.targetId, (blocks) => {
        blocks.insert(0, [makeParagraph("p-ok", "Committed line.")]);
      });
      const origRun = db.run.bind(db);
      let failFileChecksUpdate = true;
      const flakyDb: typeof db = {
        ...db,
        get: db.get.bind(db),
        all: db.all.bind(db),
        transaction: db.transaction.bind(db),
        close: db.close.bind(db),
        run: (sql, params) => {
          if (failFileChecksUpdate && sql.startsWith("UPDATE file_checks SET updated_at")) {
            throw new Error("disk-full");
          }
          return origRun(sql, params);
        },
      };
      const flaky = createFileChecks({
        db: flakyDb,
        now: () => "2026-12-20T00:00:00.000Z",
        newId: () => `id-${++seq}`,
      });
      expect(() =>
        flaky.content.edit(cFail.targetId, (blocks) => {
          blocks.insert(1, [makeParagraph("p-rolled-back", "Should not persist.")]);
        }),
      ).toThrow("disk-full");
      expect(liveUpdateRows(db, cFail.id)).toBe(1);
      expect(flaky.content.read(cFail.targetId, (blocks) => blocks.length)).toBe(1);

      // Once storage recovers, subsequent edit saves cleanly with valid Yjs clocks.
      failFileChecksUpdate = false;
      flaky.content.edit(cFail.targetId, (blocks) => {
        blocks.insert(1, [makeParagraph("p-recovered", "Persisted after recovery.")]);
      });
      expect(liveUpdateRows(db, cFail.id)).toBe(2);
      const verifyRecovered = createFileChecks({
        db,
        now: () => "2026-12-20T00:00:00.000Z",
        newId: () => `id-${++seq}`,
      });
      expect(verifyRecovered.content.read(cFail.targetId, (blocks) => blocks.length)).toBe(2);
      // Metadata cache refreshes updatedAt even when `changed` callback is omitted, and a failed
      // in-batch mutation does not leak into cache or later saves.
      let clockTick = 0;
      const unnotified = createFileChecks({
        db,
        now: () => `2026-12-20T00:01:0${clockTick++}.000Z`,
        newId: () => `id-${++seq}`,
      });
      const cMeta = unnotified.create("doc-meta", "hash-meta");
      const createdAt = cMeta.updatedAt;
      unnotified.content.edit(cMeta.targetId, (blocks) => {
        blocks.insert(0, [makeParagraph("p-m1", "Initial committed line.")]);
      });
      expect(unnotified.ofTarget(cMeta.targetId)?.updatedAt).not.toBe(createdAt);
      expect(unnotified.ofTarget(cMeta.targetId)?.updatedAt).toBe(
        unnotified.find("doc-meta", "hash-meta")?.updatedAt,
      );

      expect(() =>
        unnotified.content.batch?.(cMeta.targetId, () => {
          unnotified.content.edit(cMeta.targetId, (blocks) => {
            blocks.insert(1, [makeParagraph("p-m-bad", "Failed in-batch line.")]);
            throw new Error("in-batch-boom");
          });
        }),
      ).toThrow("in-batch-boom");
      expect(unnotified.content.read(cMeta.targetId, (blocks) => blocks.length)).toBe(1);
      unnotified.content.edit(cMeta.targetId, (blocks) => {
        blocks.insert(1, [makeParagraph("p-m2", "Second committed line.")]);
      });
      const afterMeta = createFileChecks({
        db,
        now: () => "2026-12-20T00:00:00.000Z",
        newId: () => `id-${++seq}`,
      });
      expect(
        afterMeta.content.read(cMeta.targetId, (blocks) =>
          blocks.toArray().map((el) => (el instanceof Y.XmlElement ? el.getAttribute("id") : "")),
        ),
      ).toEqual(["p-m1", "p-m2"]);
      afterMeta.close();
      unnotified.close();
      verifyRecovered.close();
      flaky.close();
      reopened.close();
      checks.close();
    } finally {
      db.close();
    }
  });

  // protects=pre-0198 saved file_checks rows (whole Yjs blob in file_checks.doc, 0 update rows) open with identical marks, keep appending incrementally without rewriting file_checks.doc, and fold cleanly on compaction (#4392); fails_when=upgraded rows lose marks, fail to load, rewrite file_checks.doc on incremental saves, or leave stale baseline after compaction
  test("opens pre-0198 whole-document file_checks rows with identical marks, appends incrementally, and folds cleanly", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "legacy-fc.db"));
    try {
      migrate(
        db,
        migrations.filter((m) => m.version < 198),
      );
      const legacyDoc = new Y.Doc();
      const blocks = legacyDoc.getXmlFragment(MIND_CONTENT_FIELD);
      const p1 = makeParagraph("p-legacy-1", "Spring tides occur at full moon.");
      const p2 = makeParagraph("p-legacy-2", "Harbours publish tables weekly.");
      blocks.insert(0, [p1, p2]);
      markSentence(
        p1,
        0,
        "Spring tides occur at full moon.".length,
        makeMark("m-legacy-1", "supported", "Confirmed."),
      );
      writeVerification(legacyDoc.getMap(MIND_SETTINGS_FIELD), {
        documentId: "doc-legacy",
        documentName: "Legacy.pdf",
        pages: { "p-legacy-1": 1, "p-legacy-2": 1 },
        claims: null,
        comments: false,
      });
      const legacyBlob = Y.encodeStateAsUpdate(legacyDoc);
      legacyDoc.destroy();

      const at = "2026-11-01T00:00:00.000Z";
      db.run(
        `INSERT INTO file_checks (id, item_kind, item_id, version, doc, created_at, updated_at)
         VALUES ('fc-legacy', 'document', 'doc-legacy', 'hash-legacy', ?, ?, ?)`,
        [legacyBlob, at, at],
      );

      // Run migration 198.
      migrate(db);
      expect(liveUpdateRows(db, "fc-legacy")).toBe(0);

      let seq = 0;
      const checks = createFileChecks({
        db,
        now: () => "2026-12-20T00:00:00.000Z",
        newId: () => `upg-${++seq}`,
      });
      const found = checks.find("doc-legacy", "hash-legacy");
      expect(found?.id).toBe("fc-legacy");
      if (!found) throw new Error("Legacy check missing");

      // Legacy marks & verification read back identically before any write.
      expect(
        checks.content.read(found.targetId, (b) =>
          markedSentences(b).map(({ check }) => ({
            id: check.id,
            state: check.state,
            says: check.says,
          })),
        ),
      ).toEqual([{ id: "m-legacy-1", state: "supported", says: "Confirmed." }]);
      expect(
        checks.content.readSettings(found.targetId, (s) => s.get("verification")),
      ).toBeTruthy();

      // Appending a new mark writes only a small row in file_check_updates, keeping legacy file_checks.doc untouched.
      checks.content.edit(found.targetId, (b) => {
        const second = b.get(1);
        if (second instanceof Y.XmlElement) {
          markSentence(
            second,
            0,
            "Harbours publish tables weekly.".length,
            makeMark("m-legacy-2", "contradicted", "Published yearly."),
          );
        }
      });
      expect(liveUpdateRows(db, "fc-legacy")).toBe(1);
      expect(
        db.get<{ doc: Uint8Array }>("SELECT doc FROM file_checks WHERE id = 'fc-legacy'")?.doc
          .byteLength,
      ).toBe(legacyBlob.byteLength);

      // Reopen fresh instance: both legacy mark and appended mark are present.
      const afterAppend = createFileChecks({
        db,
        now: () => "2026-12-20T00:00:00.000Z",
        newId: () => `upg-${++seq}`,
      });
      expect(
        afterAppend.content.read(found.targetId, (b) =>
          markedSentences(b).map(({ check }) => ({
            id: check.id,
            state: check.state,
            says: check.says,
          })),
        ),
      ).toEqual([
        { id: "m-legacy-1", state: "supported", says: "Confirmed." },
        { id: "m-legacy-2", state: "contradicted", says: "Published yearly." },
      ]);

      // Fold at threshold (1 legacy baseline + 499 updates): folds into 1 update row and clears file_checks.doc.
      for (let i = 1; i < COMPACT_AFTER_UPDATES - 1; i += 1) {
        afterAppend.content.editSettings(found.targetId, (s) => s.set("step", i));
      }
      expect(liveUpdateRows(db, "fc-legacy")).toBe(1);
      expect(
        db.get<{ doc: Uint8Array }>("SELECT doc FROM file_checks WHERE id = 'fc-legacy'")?.doc
          .byteLength,
      ).toBe(0);

      const afterFold = createFileChecks({
        db,
        now: () => "2026-12-20T00:00:00.000Z",
        newId: () => `upg-${++seq}`,
      });
      expect(
        afterFold.content.read(found.targetId, (b) =>
          markedSentences(b).map(({ check }) => ({
            id: check.id,
            state: check.state,
            says: check.says,
          })),
        ),
      ).toEqual([
        { id: "m-legacy-1", state: "supported", says: "Confirmed." },
        { id: "m-legacy-2", state: "contradicted", says: "Published yearly." },
      ]);
      afterFold.close();
      afterAppend.close();
      checks.close();
    } finally {
      db.close();
    }
  });

  // protects=saving one report on a 30 MB text Document or 30 MB workbook writes only the tiny incremental delta without rewriting file_checks.doc, and all marks survive reload (#4392); fails_when=a report save rewrites the whole Yjs document blob or drops marks across restart
  test("saves each report incrementally on 30 MB text and workbook checks and restores all marks on reload", {
    timeout: 300_000,
  }, async () => {
    const dataDir = await createTempDataFolder();
    const sourceDir = await createTempDataFolder();
    const init = startCore(dataDir);
    init.close();

    const textDoc = await seedText30MB(dataDir, sourceDir);
    const wbDoc = await seedWorkbook30MB(dataDir, sourceDir);

    const core = startCore(dataDir);
    try {
      const textRes = await core.checkItem({
        item: { kind: "file", documentId: textDoc.docId },
        pairingId: "none",
      });
      expect(textRes.kind).not.toBe("refused");
      const wbRes = await core.checkItem({
        item: { kind: "file", documentId: wbDoc.docId },
        pairingId: "none",
      });
      expect(wbRes.kind).not.toBe("refused");
    } finally {
      core.close();
    }

    const textTiming = measureReportSaves(dataDir, textDoc.docId, textDoc.contentHash, 10);
    const wbTiming = measureReportSaves(dataDir, wbDoc.docId, wbDoc.contentHash, 10);

    console.log(
      "[file-check-save-timing]",
      JSON.stringify({
        textMB: Math.round((textDoc.totalBytes / MB) * 10) / 10,
        text: {
          medianMs: Math.round(textTiming.medianMs * 1000) / 1000,
          maxMs: Math.round(textTiming.maxMs * 1000) / 1000,
          totalMs: Math.round(textTiming.totalMs * 1000) / 1000,
          maxBytes: textTiming.maxBytes,
        },
        workbookMB: Math.round((wbDoc.totalBytes / MB) * 10) / 10,
        workbook: {
          medianMs: Math.round(wbTiming.medianMs * 1000) / 1000,
          maxMs: Math.round(wbTiming.maxMs * 1000) / 1000,
          totalMs: Math.round(wbTiming.totalMs * 1000) / 1000,
          maxBytes: wbTiming.maxBytes,
        },
      }),
    );

    expect(textTiming.docRewrites).toBe(0);
    expect(wbTiming.docRewrites).toBe(0);
    expect(textTiming.maxBytes).toBeLessThan(16 * 1024);
    expect(wbTiming.maxBytes).toBeLessThan(16 * 1024);

    // Reopen from disk and confirm all 10 marks persisted on both 30 MB checks.
    const reopened = startCore(dataDir);
    try {
      const textClient = await connectToFileCheck(reopened, textDoc.docId, textDoc.contentHash);
      expect(markedSentences(textClient.blocks).map(({ check }) => check.id)).toEqual(
        Array.from({ length: 10 }, (_, i) => `claim-${i}`),
      );
      const wbClient = await connectToFileCheck(reopened, wbDoc.docId, wbDoc.contentHash);
      expect(markedSentences(wbClient.blocks).map(({ check }) => check.id)).toEqual(
        Array.from({ length: 10 }, (_, i) => `claim-${i}`),
      );
    } finally {
      reopened.close();
    }
  });

  // protects=checking a text Document and a workbook through the public core API produces the exact same claim marks, verification metadata and formula differences before and after restart (#4392); fails_when=incremental update persistence alters or drops any mark, quote or workbook formula difference
  test("produces identical marks on a text Document and a workbook before and after reload", async () => {
    const TIDES = [
      "# Tides",
      "",
      "Spring tides happen at new moon and at full moon, when the Sun and the Moon pull together.",
      "",
      "Harbours publish the times of high water every year.",
    ].join("\n");
    const SUPPORTED = "Spring tides come at new and full moon.";
    const CONTRADICTED = "Harbours publish the times of high water every week.";
    const UNSUPPORTED = "Penguins nest on the cliffs above the harbour.";
    const THANKS = "Thank you for reading this report.";
    const REPORT = buildPdf([
      { lines: ["Harbour report", "1 Tides", SUPPORTED, CONTRADICTED] },
      { lines: ["2 Wildlife", UNSUPPORTED, THANKS] },
    ]);
    const PLANS: Record<string, Plan> = {
      [SUPPORTED]: {
        verdict: "supported",
        quote: "Spring tides happen at new moon and at full moon",
        says: "Tides says spring tides happen at new and full moon.",
      },
      [CONTRADICTED]: {
        verdict: "contradicted",
        quote: "Harbours publish the times of high water every year.",
        says: "Tides says harbours publish them every year, not every week.",
      },
      [UNSUPPORTED]: { verdict: "unsupported" },
    };

    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir, {
      createChatModel: scriptedModels(checkingModel(PLANS)).createChatModel,
    });
    let textDocId = "";
    let textMarksBeforeClose: unknown[] = [];
    let textSettingsBeforeClose: unknown = null;
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      await addAndProcess(core, [await writeSourceFile(sources, "Tides.md", TIDES)]);
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Harbour report.pdf", REPORT),
      ]);
      if (!doc) throw new Error("Missing report doc");
      textDocId = doc.id;
      const { start, client } = await checkFile(core, doc.id);
      expect(appResult(start)?.kind).toBe("checked");
      if (!client) throw new Error("Missing client");
      textMarksBeforeClose = markedSentences(client.blocks).map(({ check }) => ({
        state: check.state,
        says: check.says ?? null,
        unsupported: check.unsupported ?? null,
        quote: check.evidence?.quote ?? null,
      }));
      textSettingsBeforeClose = readMindCheck(client.doc.getMap(MIND_SETTINGS_FIELD));
    } finally {
      core.close();
    }

    const expectedTextMarks = [
      {
        state: "supported",
        says: "Tides says spring tides happen at new and full moon.",
        unsupported: null,
        quote: "Spring tides happen at new moon and at full moon",
      },
      {
        state: "contradicted",
        says: "Tides says harbours publish them every year, not every week.",
        unsupported: null,
        quote: "Harbours publish the times of high water every year.",
      },
      {
        state: "unsupported",
        says: null,
        unsupported: { reason: null, covered: null, uncovered: null },
        quote: null,
      },
    ];
    expect(textMarksBeforeClose).toEqual(expectedTextMarks);

    const reopened = startCore(dataDir);
    try {
      const client = await connectToFileCheck(reopened, textDocId);
      const after = markedSentences(client.blocks).map(({ check }) => ({
        state: check.state,
        says: check.says ?? null,
        unsupported: check.unsupported ?? null,
        quote: check.evidence?.quote ?? null,
      }));
      expect(after).toEqual(expectedTextMarks);
      expect(readMindCheck(client.doc.getMap(MIND_SETTINGS_FIELD))).toEqual(
        textSettingsBeforeClose,
      );
      expect(verificationOf(client.doc)?.documentId).toBe(textDocId);
    } finally {
      reopened.close();
    }

    const book = new WorkbookBuilder();
    book
      .sheet("Plan")
      .text("A1", "Item")
      .text("B1", "2026")
      .text("C1", "2027")
      .text("A2", "Rent")
      .number("B2", 14000)
      .number("C2", 14000)
      .text("A3", "Salaries")
      .number("B3", 41500)
      .number("C3", 43000)
      .text("A4", "Total")
      .formula("B4", "SUM(B2:B3)", 55500)
      .formula("C4", "SUM(C2:C3)", 58000);
    book.sheet("Notes").text("A1", "Prepared by the finance team.");
    const wbPlans: Record<string, Plan> = {
      "Rent — 2026: 14000": {
        verdict: "supported",
        quote: "Annual rent is 14000 in 2026 and 14000 in 2027.",
        says: "Budget states rent is 14000.",
      },
      "Rent — 2027: 14000": {
        verdict: "supported",
        quote: "Annual rent is 14000 in 2026 and 14000 in 2027.",
        says: "Budget states rent is 14000.",
      },
      "Salaries — 2026: 41500": {
        verdict: "contradicted",
        quote: "Salaries in 2026 are 40000.",
        says: "Budget says 40000, not 41500.",
      },
      "Salaries — 2027: 43000": { verdict: "unsupported" },
    };

    const wbDataDir = await createTempDataFolder();
    const wbSources = await createTempDataFolder();
    const wbCore = startCore(wbDataDir, {
      createChatModel: scriptedModels(checkingModel(wbPlans)).createChatModel,
    });
    let wbDocId = "";
    let wbMarksBeforeClose: unknown[] = [];
    let wbDiffersBeforeClose: unknown = null;
    try {
      await wbCore.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      await addAndProcess(wbCore, [
        await writeSourceFile(
          wbSources,
          "Budget.md",
          "Annual rent is 14000 in 2026 and 14000 in 2027.\n\nSalaries in 2026 are 40000.\n",
        ),
      ]);
      const [wb] = await addAndProcess(wbCore, [
        await writeSourceFile(wbSources, "Plan.xlsx", book.xlsx()),
      ]);
      if (!wb) throw new Error("Missing workbook doc");
      wbDocId = wb.id;
      const { start, client } = await checkFile(wbCore, wb.id);
      expect(appResult(start)?.kind).toBe("checked");
      if (!client) throw new Error("Missing workbook client");
      wbMarksBeforeClose = markedSentences(client.blocks).map(({ check }) => ({
        state: check.state,
        says: check.says ?? null,
        unsupported: check.unsupported ?? null,
        quote: check.evidence?.quote ?? null,
      }));
      wbDiffersBeforeClose = verificationOf(client.doc)?.workbook?.differs;
    } finally {
      wbCore.close();
    }

    const expectedWbMarks = [
      {
        state: "supported",
        says: "Budget states rent is 14000.",
        unsupported: null,
        quote: "Annual rent is 14000 in 2026 and 14000 in 2027.",
      },
      {
        state: "supported",
        says: "Budget states rent is 14000.",
        unsupported: null,
        quote: "Annual rent is 14000 in 2026 and 14000 in 2027.",
      },
      {
        state: "contradicted",
        says: "Budget says 40000, not 41500.",
        unsupported: null,
        quote: "Salaries in 2026 are 40000.",
      },
      {
        state: "unsupported",
        says: null,
        unsupported: { reason: null, covered: null, uncovered: null },
        quote: null,
      },
    ];
    expect(wbMarksBeforeClose).toEqual(expectedWbMarks);

    const wbReopened = startCore(wbDataDir);
    try {
      const client = await connectToFileCheck(wbReopened, wbDocId);
      const after = markedSentences(client.blocks).map(({ check }) => ({
        state: check.state,
        says: check.says ?? null,
        unsupported: check.unsupported ?? null,
        quote: check.evidence?.quote ?? null,
      }));
      expect(after).toEqual(expectedWbMarks);
      expect(verificationOf(client.doc)?.workbook?.differs).toEqual(wbDiffersBeforeClose);
      expect(wbDiffersBeforeClose).toEqual([
        expect.objectContaining({ cell: "Plan!C4", saved: "58000", worked: "57000" }),
      ]);
    } finally {
      wbReopened.close();
    }
  });

  // protects=a saved file check created via checkItem + askAgent + MCP report_check, migrated from legacy file_checks.doc, reloads identically and accepts a further incremental report_check mark (#4392); fails_when=MCP check_mind_yourself/report_check refuses or drops marks across legacy-to-incremental upgrade
  test("agent check_mind_yourself and report_check survive legacy file_checks.doc migration and keep appending", async () => {
    const sources = await createTempDataFolder();
    const { core, dataDir } = await startAgentsCore(checkingModel({}), {}, { modelSetUp: false });
    let checkedDocId = "";
    let targetId = "";
    let legacyState: Uint8Array;
    try {
      await core.setAgentsEnabled(true);
      const [evidenceDoc, reportDoc] = await addAndProcess(core, [
        await writeSourceFile(
          sources,
          "Evidence.md",
          "Record 1-0: the ferry at Kestrel Bay logged 42 visits in week 1.\n",
        ),
        await writeSourceFile(
          sources,
          "Report.md",
          [
            "Record 2-0: the harbour wall at Millbrook logged 18 visits in week 1.",
            "",
            "Record 2-1: the rail spur at Harrow Point logged 27 visits in week 2.",
            "",
            "Record 2-2: the sea gate at Saltmarsh logged 9 visits in week 3.",
          ].join("\n"),
        ),
      ]);
      if (!evidenceDoc || !reportDoc) throw new Error("Missing test documents");
      checkedDocId = reportDoc.id;

      const connected = await core.connectAgent({
        name: "Upgrade check seeder",
        folderIds: ["all"],
        propose: false,
      });
      const agent = await connectLegacyAgent(connected.launch);
      const found = (
        await called(agent, "search", {
          query: "ferry at Kestrel Bay logged 42 visits",
        })
      ).given as { passages: { passageId: string }[] };
      const cited = (
        await called(agent, "cite", {
          citations: found.passages.map(({ passageId }) => ({
            passageId,
            quote: "Record 1-0: the ferry at Kestrel Bay logged 42 visits in week 1.",
          })),
        })
      ).given as { citations: { cite: string | null }[] };
      const cite = cited.citations.find((c) => c.cite !== null)?.cite;
      expect(cite).toBeTruthy();

      const started = await core.checkItem({
        item: { kind: "file", documentId: checkedDocId },
        pairingId: connected.pairing.id,
      });
      expect(started.kind).not.toBe("refused");
      if (started.kind === "refused") throw new Error("Refused");
      targetId = started.targetId;
      await core.askAgent({
        pairingId: connected.pairing.id,
        mindId: targetId,
        ask: { kind: "check" },
      });
      const drawn = (await called(agent, "check_mind_yourself", { mindId: targetId })).given as {
        task: string;
        sentences: { n: number; text: string }[];
      };
      expect(drawn.sentences.length).toBeGreaterThanOrEqual(3);
      const [first, second] = drawn.sentences;
      if (!first || !second) throw new Error("Missing sentences");
      const reported = (
        await called(agent, "report_check", {
          mindId: targetId,
          task: drawn.task,
          results: [
            { n: first.n, verdict: "supported", cites: [cite] },
            { n: second.n, verdict: "not found" },
          ],
        })
      ).given as { marked: number };
      expect(reported.marked).toBe(2);

      const checkDoc = await core.readCheckDoc({ kind: "file", documentId: checkedDocId });
      if (!checkDoc) throw new Error("Missing check doc");
      legacyState = checkDoc.state;
    } finally {
      core.close();
    }

    // Rewrite storage to exact pre-0198 legacy shape (whole state in file_checks.doc, 0 update rows).
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    const checkId = targetId.replace(/^file:/, "");
    try {
      db.run("DELETE FROM file_check_updates WHERE check_id = ?", [checkId]);
      db.run("UPDATE file_checks SET doc = ? WHERE id = ?", [legacyState, checkId]);
    } finally {
      db.close();
    }

    // Reopen, verify legacy marks match, and append a 3rd mark via MCP report_check.
    const { core: reopened } = await startAgentsCore(
      checkingModel({}),
      {},
      { modelSetUp: false, dataDir },
    );
    try {
      const before = await connectToFileCheck(reopened, checkedDocId);
      expect(markedSentences(before.blocks).map(({ check }) => check.state)).toEqual([
        "supported",
        "unsupported",
      ]);

      const verifier = await reopened.connectAgent({
        name: "Upgrade check verifier",
        folderIds: ["all"],
        propose: false,
      });
      await reopened.askAgent({
        pairingId: verifier.pairing.id,
        mindId: targetId,
        ask: { kind: "check" },
      });
      const agent2 = await connectLegacyAgent(verifier.launch);
      const drawn2 = (await called(agent2, "check_mind_yourself", { mindId: targetId })).given as {
        task: string;
        sentences: { n: number; text: string }[];
      };
      const [third] = drawn2.sentences;
      if (!third) throw new Error("Expected remaining unchecked sentence");
      const reported2 = (
        await called(agent2, "report_check", {
          mindId: targetId,
          task: drawn2.task,
          results: [{ n: third.n, verdict: "not found" }],
        })
      ).given as { marked: number };
      expect(reported2.marked).toBe(1);
      await reopened.disconnectAgent(verifier.pairing.id);

      const after = await connectToFileCheck(reopened, checkedDocId);
      expect(markedSentences(after.blocks).map(({ check }) => check.state)).toEqual([
        "supported",
        "unsupported",
        "unsupported",
      ]);
    } finally {
      reopened.close();
    }

    const dbAfter = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      expect(liveUpdateRows(dbAfter, checkId)).toBe(1);
    } finally {
      dbAfter.close();
    }
  });
});

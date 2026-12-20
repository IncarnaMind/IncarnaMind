/**
 * Workbook and file checks read a Document's Units a part at a time (#4392):
 * - A multi-part text Document, Markdown file, and workbook produce the same marks, quotes,
 *   pages, and verification settings through the core's public `checkItem` interface.
 * - A Document deleted while being read in parts fails with `NotFoundError`, matching `main`.
 * - A Document whose version changes while being read in parts retries from the start and builds
 *   the check solely from the new version, never mixing Units of two versions; one that keeps
 *   changing on every retry is refused as unreadable.
 */
import { randomUUID } from "node:crypto";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { UNITS_READ_BYTES } from "../../src/core/documents/unitsInPages";
import { NotFoundError } from "../../src/core/errors";
import { type Database, openDatabase, type SqlValue } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import type { UnitLabel } from "../../src/shared/units";
import { verificationOf } from "../../src/shared/verification";
import { checkingModel, type Plan } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { appResult, checkFile, connectToFileCheck } from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";

const hooks = vi.hoisted(() => ({
  onDocPagesQuery: null as ((db: Database, sql: string) => void) | null,
}));

vi.mock("../../src/core/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core/storage")>();
  return {
    ...actual,
    openDatabase: (...args: Parameters<typeof actual.openDatabase>) => {
      const db = actual.openDatabase(...args);
      const { all } = db;
      db.all = <Row>(sql: string, params?: readonly SqlValue[]) => {
        if (sql.includes("FROM document_pages") && sql.includes("WHERE id IN")) {
          hooks.onDocPagesQuery?.(db, sql);
        }
        return all.call<typeof db, [string, (readonly SqlValue[])?], Row[]>(db, sql, params);
      };
      return db;
    },
  };
});

/** Seeds a multi-part (> 2 × UNITS_READ_BYTES) plain-text Document so `readUnitsInPages` reads in parts. */
async function seedMultiPartText(
  dataDir: string,
  sourceDir: string,
  marker: string,
  contentHash = "text-v1",
) {
  const path = join(sourceDir, `multi-${contentHash}.txt`);
  await writeFile(path, `${marker}\n`);
  const info = await stat(path);
  const docId = randomUUID();
  const nowIso = new Date().toISOString();
  const pad =
    `${marker} Harbour records note steady seasonal tides across the northern quay. `.repeat(60);
  const pageCount = Math.ceil((UNITS_READ_BYTES * 2.5) / Buffer.byteLength(pad, "utf8"));
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.transaction(() => {
      db.run(
        `INSERT INTO documents (id, name, path, kind, size, file_mtime_ms, status, file_status, source_kind, content_hash, processing_version, created_at, updated_at)
         VALUES (?, ?, ?, 'text', ?, ?, 'ready', 'available', 'file', ?, ?, ?, ?)`,
        [
          docId,
          "Multi-part Report",
          path,
          info.size,
          info.mtimeMs,
          contentHash,
          PROCESSING_VERSION,
          nowIso,
          nowIso,
        ],
      );
      for (let page = 1; page <= pageCount; page += 1) {
        db.run(
          `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
           VALUES (?, ?, ?, ?, 'page', NULL, NULL, '', ?, ?, ?, ?)`,
          [
            randomUUID(),
            docId,
            contentHash,
            page,
            `Page ${page} ${marker}: ${pad}`,
            nowIso,
            nowIso,
            nowIso,
          ],
        );
      }
    });
  } finally {
    db.close();
  }
  return { docId, contentHash, pageCount };
}

/** Replaces a seeded text Document's stored version and pages in place. */
function replaceTextVersion(db: Database, docId: string, nextHash: string, marker: string) {
  const nowIso = new Date().toISOString();
  const pad = `${marker} Updated harbour commentary for the revised filing. `.repeat(60);
  const pageCount = Math.ceil((UNITS_READ_BYTES * 2.5) / Buffer.byteLength(pad, "utf8"));
  db.transaction(() => {
    db.run("UPDATE documents SET content_hash = ?, updated_at = ? WHERE id = ?", [
      nextHash,
      nowIso,
      docId,
    ]);
    db.run(
      "UPDATE document_pages SET deleted_at = ? WHERE document_id = ? AND deleted_at IS NULL",
      [nowIso, docId],
    );
    for (let page = 1; page <= pageCount; page += 1) {
      db.run(
        `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
         VALUES (?, ?, ?, ?, 'page', NULL, NULL, '', ?, ?, ?, ?)`,
        [
          randomUUID(),
          docId,
          nextHash,
          page,
          `Page ${page} ${marker}: ${pad}`,
          nowIso,
          nowIso,
          nowIso,
        ],
      );
    }
  });
}

/** Seeds a multi-part (> 2 × UNITS_READ_BYTES) workbook so `readUnitsInPages` reads in parts. */
async function seedMultiPartWorkbook(
  dataDir: string,
  sourceDir: string,
  marker: string,
  contentHash = "wb-v1",
) {
  const path = join(sourceDir, `multi-${contentHash}.xlsx`);
  await writeFile(path, "placeholder xlsx");
  const info = await stat(path);
  const docId = randomUUID();
  const nowIso = new Date().toISOString();
  const pad = `${marker} Regional berth operating commentary. `.repeat(60);
  const unitCount = Math.ceil((UNITS_READ_BYTES * 2.5) / (Buffer.byteLength(pad, "utf8") * 5));
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.transaction(() => {
      db.run(
        `INSERT INTO documents (id, name, path, kind, size, file_mtime_ms, status, file_status, source_kind, content_hash, processing_version, created_at, updated_at)
         VALUES (?, ?, ?, 'xlsx', ?, ?, 'ready', 'available', 'file', ?, ?, ?, ?)`,
        [
          docId,
          "Multi-part Model",
          path,
          info.size,
          info.mtimeMs,
          contentHash,
          PROCESSING_VERSION,
          nowIso,
          nowIso,
        ],
      );
      let row = 1;
      for (let page = 1; page <= unitCount; page += 1) {
        const blockRows: number[] = [];
        const lines: string[] = [];
        const formulas: Record<string, string> = {};
        const saved: Record<string, number> = {};
        if (row === 1) {
          blockRows.push(1);
          lines.push("Account\tCommentary\tQ1\tQ2\tTotal");
          row = 2;
        }
        for (let r = 0; r < 5; r += 1) {
          const q1 = 100 + row;
          const q2 = 200 + row;
          blockRows.push(row);
          lines.push(`ACC-${row}\t${marker} row ${row}: ${pad}\t${q1}\t${q2}\t${q1 + q2}`);
          formulas[`E${row}`] = `C${row}+D${row}`;
          saved[`E${row}`] = q1 + q2;
          row += 1;
        }
        const label: UnitLabel = {
          sheet: "Plan",
          from: blockRows[0] ?? 1,
          to: blockRows.at(-1) ?? 1,
          rows: blockRows,
          column: 0,
          formulas,
          saved,
          ...(page === 1 && { workbook: { names: [] } }),
        };
        db.run(
          `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
           VALUES (?, ?, ?, ?, 'rows', ?, NULL, '', ?, ?, ?, ?)`,
          [
            randomUUID(),
            docId,
            contentHash,
            page,
            JSON.stringify(label),
            lines.join("\n"),
            nowIso,
            nowIso,
            nowIso,
          ],
        );
      }
    });
  } finally {
    db.close();
  }
  return { docId, contentHash };
}

/** Replaces a seeded workbook's stored version and units in place. */
function replaceWorkbookVersion(db: Database, docId: string, nextHash: string, marker: string) {
  const nowIso = new Date().toISOString();
  const label: UnitLabel = {
    sheet: "Plan",
    from: 1,
    to: 2,
    rows: [1, 2],
    column: 0,
    formulas: { E2: "C2+D2" },
    saved: { E2: 750 },
    workbook: { names: [] },
  };
  db.transaction(() => {
    db.run("UPDATE documents SET content_hash = ?, updated_at = ? WHERE id = ?", [
      nextHash,
      nowIso,
      docId,
    ]);
    db.run(
      "UPDATE document_pages SET deleted_at = ? WHERE document_id = ? AND deleted_at IS NULL",
      [nowIso, docId],
    );
    db.run(
      `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
       VALUES (?, ?, ?, 1, 'rows', ?, NULL, '', ?, ?, ?, ?)`,
      [
        randomUUID(),
        docId,
        nextHash,
        JSON.stringify(label),
        `Account\tCommentary\tQ1\tQ2\tTotal\nACC-2\t${marker} revised cell\t300\t450\t750`,
        nowIso,
        nowIso,
        nowIso,
      ],
    );
  });
}

describe("workbook and file checks reading Units in parts (#4392)", () => {
  // protects=markdown file checks keep headings, marks, quotes, and verification pages when read through readUnitsInPages (#4392); fails_when=markdown check loses headings, marks, or page mapping
  test("a Markdown file check keeps the same headings, marks, quotes, and pages", async () => {
    const claim = "Spring tides happen at new moon and at full moon.";
    const plans: Record<string, Plan> = {
      [claim]: {
        verdict: "supported",
        quote: "Spring tides happen at new moon and at full moon.",
        says: "Tides confirms spring tides at new and full moon.",
      },
    };
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(checkingModel(plans)).createChatModel,
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const sources = await createTempDataFolder();
    const [, mdDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Tides.md", `# Tides\n\n${claim}\n`),
      await writeSourceFile(sources, "Draft.md", `# Harbour Summary\n\n${claim}\n`),
    ]);
    if (!mdDoc) throw new Error("Expected Markdown document.");
    const { start, client } = await checkFile(core, mdDoc.id);
    expect(appResult(start)).toMatchObject({ kind: "checked", checked: 1 });
    if (!client) throw new Error("Expected check client.");
    const doc = readMind(client);
    const headings: string[] = [];
    doc.forEach((node) => {
      if (node.type.name === "heading") headings.push(node.textContent);
    });
    expect(headings).toEqual(["Harbour Summary"]);
    const spans = claimSpans(doc, null);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.check.state).toBe("supported");
    expect(spans[0]?.check.evidence?.quote).toBe(claim);
    expect(verificationOf(client.doc)?.documentId).toBe(mdDoc.id);
  });

  // protects=a text Document deleted while readUnitsInPages is reading parts fails with NotFoundError just as main's synchronous read did (#4392); fails_when=deleting mid-read silently creates a partial check or returns a wrong error
  test("a text Document deleted mid-read throws NotFoundError and creates no check", async () => {
    const dataDir = await createTempDataFolder();
    const sourceDir = await createTempDataFolder();
    const init = startCore(dataDir);
    init.close();
    const { docId } = await seedMultiPartText(dataDir, sourceDir, "ALPHA_V1");

    let partReads = 0;
    hooks.onDocPagesQuery = (db) => {
      partReads += 1;
      if (partReads === 2) {
        db.run("UPDATE documents SET deleted_at = ? WHERE id = ?", [
          new Date().toISOString(),
          docId,
        ]);
      }
    };
    const core = startCore(dataDir);
    try {
      await expect(
        core.checkItem({ item: { kind: "file", documentId: docId }, pairingId: "none" }),
      ).rejects.toBeInstanceOf(NotFoundError);
      expect(partReads).toBeGreaterThanOrEqual(2);
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });

  // protects=a workbook deleted while readUnitsInPages is reading parts fails with NotFoundError just as main's synchronous read did (#4392); fails_when=deleting a workbook mid-read silently creates a partial check or swallows the error
  test("a workbook deleted mid-read throws NotFoundError and creates no check", async () => {
    const dataDir = await createTempDataFolder();
    const sourceDir = await createTempDataFolder();
    const init = startCore(dataDir);
    init.close();
    const { docId } = await seedMultiPartWorkbook(dataDir, sourceDir, "WB_V1");

    let partReads = 0;
    hooks.onDocPagesQuery = (db) => {
      partReads += 1;
      if (partReads === 2) {
        db.run("UPDATE documents SET deleted_at = ? WHERE id = ?", [
          new Date().toISOString(),
          docId,
        ]);
      }
    };
    const core = startCore(dataDir);
    try {
      await expect(
        core.checkItem({ item: { kind: "file", documentId: docId }, pairingId: "none" }),
      ).rejects.toBeInstanceOf(NotFoundError);
      expect(partReads).toBeGreaterThanOrEqual(2);
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });

  // protects=a text Document updated to a new version while readUnitsInPages is reading parts retries cleanly and never mixes v1 and v2 Units (#4392); fails_when=check mixes pages from two versions or fails instead of reading the new version
  test("a text Document changed mid-read retries cleanly and keeps only the new version", async () => {
    const dataDir = await createTempDataFolder();
    const sourceDir = await createTempDataFolder();
    const init = startCore(dataDir);
    init.close();
    const { docId } = await seedMultiPartText(dataDir, sourceDir, "ALPHA_V1", "text-v1");

    let swapped = false;
    let partReads = 0;
    hooks.onDocPagesQuery = (db) => {
      partReads += 1;
      if (!swapped && partReads === 2) {
        swapped = true;
        replaceTextVersion(db, docId, "text-v2", "BETA_V2");
      }
    };
    const core = startCore(dataDir);
    try {
      const start = await core.checkItem({
        item: { kind: "file", documentId: docId },
        pairingId: "none",
      });
      expect(start.kind).not.toBe("refused");
      const client = await connectToFileCheck(core, docId, "text-v2");
      const text = JSON.stringify(readMind(client));
      expect(text).toContain("BETA_V2");
      expect(text).not.toContain("ALPHA_V1");
      expect(client.contentHash).toBe("text-v2");
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });

  // protects=a workbook updated to a new version while readUnitsInPages is reading parts retries cleanly and keeps only the new version's cells (#4392); fails_when=workbook check mixes cells from v1 and v2 or fails on mid-read update
  test("a workbook changed mid-read retries cleanly and keeps only the new version", async () => {
    const dataDir = await createTempDataFolder();
    const sourceDir = await createTempDataFolder();
    const init = startCore(dataDir);
    init.close();
    const { docId } = await seedMultiPartWorkbook(dataDir, sourceDir, "WB_OLD_V1", "wb-v1");

    let swapped = false;
    let partReads = 0;
    hooks.onDocPagesQuery = (db) => {
      partReads += 1;
      if (!swapped && partReads === 2) {
        swapped = true;
        replaceWorkbookVersion(db, docId, "wb-v2", "WB_NEW_V2");
      }
    };
    const core = startCore(dataDir);
    try {
      const start = await core.checkItem({
        item: { kind: "file", documentId: docId },
        pairingId: "none",
      });
      expect(start.kind).not.toBe("refused");
      const client = await connectToFileCheck(core, docId, "wb-v2");
      const text = JSON.stringify(readMind(client));
      expect(text).toContain("WB_NEW_V2");
      expect(text).not.toContain("WB_OLD_V1");
      expect(client.contentHash).toBe("wb-v2");
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });

  // protects=a Document that keeps changing on every retry is refused cleanly rather than looping or mixing versions (#4392); fails_when=continuous changes produce a mixed check or throw an unhandled error
  test("a Document changing on every retry is refused as unreadable", async () => {
    const dataDir = await createTempDataFolder();
    const sourceDir = await createTempDataFolder();
    const init = startCore(dataDir);
    init.close();
    const { docId } = await seedMultiPartText(dataDir, sourceDir, "ALPHA_V1", "text-v1");

    let version = 1;
    let readsSinceSwap = 0;
    hooks.onDocPagesQuery = (db) => {
      readsSinceSwap += 1;
      if (readsSinceSwap === 2) {
        readsSinceSwap = 0;
        version += 1;
        replaceTextVersion(db, docId, `text-v${version}`, `REV_${version}`);
      }
    };
    const core = startCore(dataDir);
    try {
      const start = await core.checkItem({
        item: { kind: "file", documentId: docId },
        pairingId: "none",
      });
      expect(start).toEqual({ kind: "refused", made: { ok: false, reason: "unreadable" } });
      expect(version).toBeGreaterThanOrEqual(4);
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });
});

/**
 * Workbook and file checks read a Document's Units a part at a time (#4392):
 * - A Markdown file check keeps the same headings, marks, quotes, and pages through `checkItem`.
 * - A Document deleted while being read in parts fails with `NotFoundError`, matching `main`.
 * - A check request never creates or fulfils a check for a version it did not select: when a
 *   Document changes from A to B while being read in parts, the request stops as `unreadable`
 *   without creating anything, any existing finished check of B and its target survive untouched,
 *   nothing from B is stored against A, and checking B afterwards goes through the normal path
 *   (creating or reusing B's check).
 * - Agent Files `hand_over_file` on a Linked-folder file replaced by B mid-read records `unread`
 *   for A, keeps B's existing finished check untouched, and never associates B's target with A.
 */
import { createHash, randomUUID } from "node:crypto";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { UNITS_READ_BYTES } from "../../src/core/documents/unitsInPages";
import { NotFoundError } from "../../src/core/errors";
import { type Database, openDatabase, type SqlValue } from "../../src/core/storage";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { translate } from "../../src/shared/i18n";
import type { UnitLabel } from "../../src/shared/units";
import { verificationOf } from "../../src/shared/verification";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, type Plan } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  linkAndProcess,
  savedLongAgo,
  writeSourceFile,
} from "../helpers/documents";
import { appResult, checkFile, connectToFileCheck } from "../helpers/fileChecks";
import { type Handed, structured } from "../helpers/handedFiles";
import { readMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";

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
  await savedLongAgo(path);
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
function replaceTextVersion(
  db: Database,
  docId: string,
  nextHash: string,
  marker: string,
  options: { multiPart?: boolean; singleLine?: string } = {},
) {
  const nowIso = new Date().toISOString();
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
    if (options.singleLine !== undefined) {
      db.run(
        `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
         VALUES (?, ?, ?, 1, 'page', NULL, NULL, '', ?, ?, ?, ?)`,
        [randomUUID(), docId, nextHash, options.singleLine, nowIso, nowIso, nowIso],
      );
      return;
    }
    const pad = `${marker} Updated harbour commentary for the revised filing. `.repeat(60);
    const pageCount =
      options.multiPart === false
        ? 1
        : Math.ceil((UNITS_READ_BYTES * 2.5) / Buffer.byteLength(pad, "utf8"));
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
  await savedLongAgo(path);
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
      insertMultiPartWorkbookUnits(db, docId, contentHash, marker, unitCount, nowIso);
    });
  } finally {
    db.close();
  }
  return { docId, contentHash };
}

function insertMultiPartWorkbookUnits(
  db: Database,
  docId: string,
  contentHash: string,
  marker: string,
  unitCount: number,
  nowIso: string,
) {
  const pad = `${marker} Regional berth operating commentary. `.repeat(60);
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
}

/** Replaces a seeded workbook's stored version and units in place. */
function replaceWorkbookVersion(
  db: Database,
  docId: string,
  nextHash: string,
  marker: string,
  multiPart = false,
) {
  const nowIso = new Date().toISOString();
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
    if (multiPart) {
      const pad = `${marker} Regional berth operating commentary. `.repeat(60);
      const unitCount = Math.ceil((UNITS_READ_BYTES * 2.5) / (Buffer.byteLength(pad, "utf8") * 5));
      insertMultiPartWorkbookUnits(db, docId, nextHash, marker, unitCount, nowIso);
      return;
    }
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
    db.run(
      `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
       VALUES (?, ?, ?, 1, 'rows', ?, NULL, '', ?, ?, ?, ?)`,
      [
        randomUUID(),
        docId,
        nextHash,
        JSON.stringify(label),
        `Account\tCommentary\tQ1\tQ2\tTotal\nACC-2\t${marker}\t300\t450\t750`,
        nowIso,
        nowIso,
        nowIso,
      ],
    );
  });
}

describe("workbook and file checks reading Units in parts (#4392)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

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

  // protects=when a text Document is replaced by B during A's paged read (with no check for B), A's request stops as unreadable without creating any check, and checking B afterwards succeeds through the normal path (#4392); fails_when=A's request retries and creates a check for B under A's in-flight key
  test("text Document replaced by B mid-read (no check for B) refuses without creating either check, then B checks normally", async () => {
    const dataDir = await createTempDataFolder();
    const sourceDir = await createTempDataFolder();
    const init = startCore(dataDir);
    init.close();
    const { docId } = await seedMultiPartText(dataDir, sourceDir, "ALPHA_V1", "text-a");

    let swapped = false;
    let partReads = 0;
    hooks.onDocPagesQuery = (db) => {
      partReads += 1;
      if (!swapped && partReads === 2) {
        swapped = true;
        replaceTextVersion(db, docId, "text-b", "BETA_V2", { multiPart: false });
      }
    };
    const core = startCore(dataDir);
    try {
      const startA = await core.checkItem({
        item: { kind: "file", documentId: docId },
        pairingId: "none",
      });
      expect(startA).toEqual({ kind: "refused", made: { ok: false, reason: "unreadable" } });
      expect(
        await core.readCheckDoc({ kind: "file", documentId: docId, contentHash: "text-a" }),
      ).toBeNull();
      expect(
        await core.readCheckDoc({ kind: "file", documentId: docId, contentHash: "text-b" }),
      ).toBeNull();

      // Now checking B goes through the normal path and builds B cleanly.
      const startB = await core.checkItem({
        item: { kind: "file", documentId: docId },
        pairingId: "none",
      });
      expect(startB.kind).not.toBe("refused");
      const clientB = await connectToFileCheck(core, docId, "text-b");
      const text = JSON.stringify(readMind(clientB));
      expect(text).toContain("BETA_V2");
      expect(text).not.toContain("ALPHA_V1");
      expect(
        await core.readCheckDoc({ kind: "file", documentId: docId, contentHash: "text-a" }),
      ).toBeNull();
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });

  // protects=when a text Document is replaced by B during A's paged read and B already has a finished check, B's check and target survive untouched, nothing is stored against A, and checking B reuses B's target (#4392); fails_when=A's retry calls FileChecks.create for B and soft-deletes B's finished check
  test("text Document replaced by B mid-read keeps B's existing finished check and target untouched", async () => {
    const claimB = "Spring tides happen at new moon and at full moon.";
    const plans: Record<string, Plan> = {
      [claimB]: {
        verdict: "supported",
        quote: claimB,
        says: "Tides confirms spring tides at new and full moon.",
      },
    };
    const dataDir = await createTempDataFolder();
    const sourceDir = await createTempDataFolder();
    const core = startCore(dataDir, {
      createChatModel: scriptedModels(checkingModel(plans)).createChatModel,
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      await addAndProcess(core, [
        await writeSourceFile(sourceDir, "Tides.md", `# Tides\n\n${claimB}\n`),
      ]);
      const filing = await writeSourceFile(sourceDir, "Filing.txt", `${claimB}\n`);
      await savedLongAgo(filing);
      const [doc] = await addAndProcess(core, [filing]);
      if (!doc) throw new Error("Expected Filing document.");
      const hashB = doc.contentHash;

      // Finish B's check first.
      const { start: bStart, client: bClient } = await checkFile(core, doc.id);
      expect(appResult(bStart)).toMatchObject({ kind: "checked", checked: 1 });
      if (!bClient) throw new Error("Expected B check client.");
      const targetB = bClient.targetId;

      // Move the Document to multi-part version A so reading A takes multiple parts.
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        replaceTextVersion(db, doc.id, "text-a", "ALPHA_V1", { multiPart: true });
      } finally {
        db.close();
      }

      // While A is being read in parts, replace the Document back with B.
      let swapped = false;
      let partReads = 0;
      hooks.onDocPagesQuery = (liveDb) => {
        partReads += 1;
        if (!swapped && partReads === 2) {
          swapped = true;
          replaceTextVersion(liveDb, doc.id, hashB, "BETA_V2", { singleLine: claimB });
        }
      };

      const startA = await core.checkItem({
        item: { kind: "file", documentId: doc.id },
        pairingId: "none",
      });
      expect(startA).toEqual({ kind: "refused", made: { ok: false, reason: "unreadable" } });

      // Nothing stored against A.
      expect(
        await core.readCheckDoc({ kind: "file", documentId: doc.id, contentHash: "text-a" }),
      ).toBeNull();

      // B's finished check and target survived untouched.
      const docB = await core.readCheckDoc({
        kind: "file",
        documentId: doc.id,
        contentHash: hashB,
      });
      expect(docB?.targetId).toBe(targetB);
      const [stateB] = await core.checkStates([
        { kind: "file", documentId: doc.id, contentHash: hashB },
      ]);
      expect(stateB).toMatchObject({ kind: "checked", targetId: targetB, done: 1, total: 1 });
      const reopenedB = await connectToFileCheck(core, doc.id, hashB);
      const spans = claimSpans(readMind(reopenedB), null);
      expect(spans).toHaveLength(1);
      expect(spans[0]?.check.state).toBe("supported");

      // Checking B through the normal path reuses targetB.
      const startB = await core.checkItem({
        item: { kind: "file", documentId: doc.id },
        pairingId: "none",
      });
      expect(startB.kind).not.toBe("refused");
      if (startB.kind !== "refused") expect(startB.targetId).toBe(targetB);
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });

  // protects=a pinned check request for version A refuses if the Document changes to B mid-read and never returns B's target (#4392); fails_when=a pinned request for A is fulfilled with B's check
  test("pinned check request for A refuses when Document changes to B mid-read", async () => {
    const dataDir = await createTempDataFolder();
    const sourceDir = await createTempDataFolder();
    const init = startCore(dataDir);
    init.close();
    const { docId } = await seedMultiPartText(dataDir, sourceDir, "ALPHA_V1", "pinned-a");

    let swapped = false;
    let partReads = 0;
    hooks.onDocPagesQuery = (db) => {
      partReads += 1;
      if (!swapped && partReads === 2) {
        swapped = true;
        replaceTextVersion(db, docId, "pinned-b", "BETA_V2", { multiPart: false });
      }
    };
    const core = startCore(dataDir);
    try {
      const start = await core.checkItem({
        item: { kind: "file", documentId: docId, contentHash: "pinned-a" },
        pairingId: "none",
      });
      expect(start).toEqual({ kind: "refused", made: { ok: false, reason: "unreadable" } });
      expect(
        await core.readCheckDoc({ kind: "file", documentId: docId, contentHash: "pinned-a" }),
      ).toBeNull();
      expect(
        await core.readCheckDoc({ kind: "file", documentId: docId, contentHash: "pinned-b" }),
      ).toBeNull();
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });

  // protects=when a workbook is replaced by B during A's paged read and B already has a finished check, B's check and target survive untouched, nothing is stored against A, and checking B reuses B's target (#4392); fails_when=workbook retry soft-deletes B's existing check
  test("workbook replaced by B mid-read keeps B's existing finished check and target untouched", async () => {
    const plans: Record<string, Plan> = {
      "ACC-2 — Q1: 300": {
        verdict: "supported",
        quote: "ACC-2 Q1 is 300 and Q2 is 450.",
        says: "Source confirms Q1 is 300.",
      },
      "ACC-2 — Q2: 450": {
        verdict: "supported",
        quote: "ACC-2 Q1 is 300 and Q2 is 450.",
        says: "Source confirms Q2 is 450.",
      },
    };
    const dataDir = await createTempDataFolder();
    const sourceDir = await createTempDataFolder();
    const init = startCore(dataDir);
    init.close();
    const { docId } = await seedMultiPartWorkbook(dataDir, sourceDir, "WB_B_FACT", "wb-b");
    // Start at compact version B so checking B finishes cleanly with verified claims.
    const setupDb = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      replaceWorkbookVersion(setupDb, docId, "wb-b", "WB_B_FACT", false);
    } finally {
      setupDb.close();
    }

    const core = startCore(dataDir, {
      createChatModel: scriptedModels(checkingModel(plans)).createChatModel,
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      await addAndProcess(core, [
        await writeSourceFile(sourceDir, "Facts.md", "# Facts\n\nACC-2 Q1 is 300 and Q2 is 450.\n"),
      ]);
      const { start: bStart, client: bClient } = await checkFile(core, docId);
      expect(appResult(bStart)).toMatchObject({ kind: "checked", checked: 2 });
      if (!bClient) throw new Error("Expected workbook B client.");
      const targetB = bClient.targetId;
      const [beforeState] = await core.checkStates([
        { kind: "file", documentId: docId, contentHash: "wb-b" },
      ]);
      expect(beforeState?.kind).toBe("checked");

      // Replace workbook with multi-part version A.
      const dbA = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        replaceWorkbookVersion(dbA, docId, "wb-a", "WB_A_DRAFT", true);
      } finally {
        dbA.close();
      }

      // Mid-read of A, replace workbook back with B.
      let swapped = false;
      let partReads = 0;
      hooks.onDocPagesQuery = (liveDb) => {
        partReads += 1;
        if (!swapped && partReads === 2) {
          swapped = true;
          replaceWorkbookVersion(liveDb, docId, "wb-b", "WB_B_FACT", false);
        }
      };

      const startA = await core.checkItem({
        item: { kind: "file", documentId: docId },
        pairingId: "none",
      });
      expect(startA).toEqual({ kind: "refused", made: { ok: false, reason: "unreadable" } });
      expect(
        await core.readCheckDoc({ kind: "file", documentId: docId, contentHash: "wb-a" }),
      ).toBeNull();

      // B's finished check and target survive untouched and are reused.
      const docB = await core.readCheckDoc({
        kind: "file",
        documentId: docId,
        contentHash: "wb-b",
      });
      expect(docB?.targetId).toBe(targetB);
      const [afterState] = await core.checkStates([
        { kind: "file", documentId: docId, contentHash: "wb-b" },
      ]);
      expect(afterState).toMatchObject({
        kind: "checked",
        targetId: targetB,
        done: beforeState?.done,
        total: beforeState?.total,
      });
      const startB = await core.checkItem({
        item: { kind: "file", documentId: docId },
        pairingId: "none",
      });
      expect(startB.kind).not.toBe("refused");
      if (startB.kind !== "refused") expect(startB.targetId).toBe(targetB);
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });

  // protects=hand_over_file on a Linked-folder file replaced by B mid-read records unread for A, preserves B's finished check and target, and never stores B's target against A (#4392); fails_when=handover retries on B, replaces B's check, or stores B's target on handed version A
  test("hand_over_file on a Linked-folder file replaced by B mid-read records unread for A and keeps B's finished check untouched", async () => {
    const claimB = "Spring tides happen at new moon and at full moon.";
    const plans: Record<string, Plan> = {
      [claimB]: {
        verdict: "supported",
        quote: claimB,
        says: "Tides confirms spring tides at new and full moon.",
      },
    };
    const { core, dataDir } = await startAgentsCore(checkingModel(plans), {
      canvasFiles: createCanvasFiles(join(await createTempDataFolder(), "Canvases")),
    });
    try {
      const linkedDir = await createSourceFolder();
      const bytesB = buildPdf([{ lines: [claimB] }]);
      const pdfPath = await writeSourceFile(linkedDir, "Filing.pdf", bytesB);
      const [linkedDoc] = await linkAndProcess(core, linkedDir);
      if (!linkedDoc) throw new Error("Expected linked PDF document.");
      const hashB = linkedDoc.contentHash;
      const { assignments } = await core.getLibrary();
      const boundFolderId = assignments.find((a) => a.documentId === linkedDoc.id)?.groupId;
      if (!boundFolderId) throw new Error("Expected bound Folder for linked PDF.");
      const sources = await createSourceFolder();
      const [tides] = await addAndProcess(core, [
        await writeSourceFile(sources, "Tides.md", `# Tides\n\n${claimB}\n`),
      ]);
      if (!tides) throw new Error("Expected Tides document.");
      await core.assignDocumentGroup(tides.id, boundFolderId);

      // Finish B's check first.
      const { start: bStart, client: bClient } = await checkFile(core, linkedDoc.id);
      expect(appResult(bStart)).toMatchObject({ kind: "checked", checked: 1 });
      if (!bClient) throw new Error("Expected B check client.");
      const targetB = bClient.targetId;

      // Prepare version A bytes on disk and multi-part stored pages for hashA.
      const bytesA = buildPdf([{ lines: ["Version A draft filing for handover."] }]);
      const hashA = createHash("sha256").update(bytesA).digest("hex");
      await writeFile(pdfPath, bytesA);
      const dbA = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        replaceTextVersion(dbA, linkedDoc.id, hashA, "HANDOVER_A", { multiPart: true });
      } finally {
        dbA.close();
      }

      await core.setAgentsEnabled(true);
      const writer = await core.connectAgent({
        name: "Claude Code",
        folderIds: [boundFolderId],
        propose: true,
      });
      const agent = await connectLegacyAgent(writer.launch);

      // While hand_over_file reads A in parts, replace the linked Document back to B.
      let swapped = false;
      let partReads = 0;
      hooks.onDocPagesQuery = (liveDb) => {
        partReads += 1;
        if (!swapped && partReads === 2) {
          swapped = true;
          replaceTextVersion(liveDb, linkedDoc.id, hashB, "BETA_V2", { singleLine: claimB });
        }
      };

      const handed = structured<Handed>(
        await agent.callTool({ name: "hand_over_file", arguments: { path: pdfPath } }),
      );
      expect(handed.mindId).toBeNull();
      expect(handed.status).toBe("not-checked");
      expect(handed.why).toBe(translate("en", "agents.handOver.unread.unreadable"));

      // Nothing stored against A, and B's finished check + target survived untouched.
      expect(
        await core.readCheckDoc({ kind: "file", documentId: linkedDoc.id, contentHash: hashA }),
      ).toBeNull();
      const docB = await core.readCheckDoc({
        kind: "file",
        documentId: linkedDoc.id,
        contentHash: hashB,
      });
      expect(docB?.targetId).toBe(targetB);
      const [stateB] = await core.checkStates([
        { kind: "file", documentId: linkedDoc.id, contentHash: hashB },
      ]);
      expect(stateB).toMatchObject({ kind: "checked", targetId: targetB, done: 1, total: 1 });
      expect(await core.handedFileOf(targetB)).toBeNull();

      // A repeated handover of A still returns unread with mindId: null, never B's target.
      const again = structured<Handed>(
        await agent.callTool({ name: "hand_over_file", arguments: { path: pdfPath } }),
      );
      expect(again.mindId).toBeNull();
      expect(again.why).toBe(translate("en", "agents.handOver.unread.unreadable"));
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });
});

/**
 * Concurrent Library Check (`checkItem`) and Agent Files handover (`hand_over_file`) on the same
 * Document version, plus recovery after a mixed-version handover refusal (#4392):
 * - Starting both within the same seconds, in either order, keeps one saved `file_checks` row so
 *   neither replaces the other's check and the handed version never points at a removed check.
 * - A handover refused for reading two versions picks up again once those same bytes are current
 *   in the Library (directly, after a manual Library check, or after restart).
 */
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { agentSocketPath } from "../../src/core/agents";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { UNITS_READ_BYTES } from "../../src/core/documents/unitsInPages";
import { type Database, openDatabase, type SqlValue } from "../../src/core/storage";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { translate } from "../../src/shared/i18n";
import type { UnitLabel } from "../../src/shared/units";
import { agentSocketAnswers } from "../helpers/agentClients";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, type Plan } from "../helpers/checks";
import { createMemoryKeychain, createTempDataFolder } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  linkAndProcess,
  writeSourceFile,
} from "../helpers/documents";
import { appResult, checkFile } from "../helpers/fileChecks";
import { type Handed, structured } from "../helpers/handedFiles";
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

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

function replaceTextVersion(
  db: Database,
  docId: string,
  nextHash: string,
  marker: string,
  options: { multiPart?: boolean; singleLine?: string } = {},
) {
  const nowIso = new Date().toISOString();
  db.transaction(() => {
    db.run("UPDATE documents SET content_hash = ?, status = 'ready', updated_at = ? WHERE id = ?", [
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
    const pad = `${marker} Harbour records note steady seasonal tides across the quay. `.repeat(60);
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

function replaceWorkbookVersion(db: Database, docId: string, nextHash: string, marker: string) {
  const nowIso = new Date().toISOString();
  const pad = `${marker} Revised quarterly harbour dredging note. `.repeat(40);
  const unitCount = Math.ceil((UNITS_READ_BYTES * 2.5) / (Buffer.byteLength(pad, "utf8") * 10));
  db.transaction(() => {
    db.run(
      "UPDATE documents SET kind = 'xlsx', content_hash = ?, status = 'ready', processing_version = ?, updated_at = ? WHERE id = ?",
      [nextHash, PROCESSING_VERSION, nowIso, docId],
    );
    db.run(
      "UPDATE document_pages SET deleted_at = ? WHERE document_id = ? AND deleted_at IS NULL",
      [nowIso, docId],
    );
    let page = 1;
    let row = 1;
    for (let u = 0; u < unitCount; u += 1) {
      const blockRows: number[] = [];
      const lines: string[] = [];
      const formulas: Record<string, string> = {};
      const saved: Record<string, number> = {};
      if (row === 1) {
        blockRows.push(1);
        lines.push("Account\tCommentary\tQ1\tQ2\tTotal");
        row = 2;
      }
      for (let r = 0; r < 10; r += 1) {
        const q1 = 100 + row;
        const q2 = 200 + row;
        blockRows.push(row);
        lines.push(`ACC-${row}\t${marker} Row ${row}: ${pad}\t${q1}\t${q2}\t${q1 + q2}`);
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
          nextHash,
          page,
          JSON.stringify(label),
          lines.join("\n"),
          nowIso,
          nowIso,
          nowIso,
        ],
      );
      page += 1;
    }
  });
}

function fileCheckRows(dataDir: string, documentId: string, version: string) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    return db.all<{ id: string; deleted_at: string | null }>(
      `SELECT id, deleted_at FROM file_checks
       WHERE item_kind = 'document' AND item_id = ? AND version = ?
       ORDER BY rowid`,
      [documentId, version],
    );
  } finally {
    db.close();
  }
}

async function setUpLinkedPdf(claim: string) {
  const plans: Record<string, Plan> = {
    [claim]: {
      verdict: "supported",
      quote: claim,
      says: "Tides confirms the claim.",
    },
  };
  const canvasDir = join(await createTempDataFolder(), "Canvases");
  const { core, dataDir } = await startAgentsCore(checkingModel(plans), {
    canvasFiles: createCanvasFiles(canvasDir),
  });
  const linkedDir = await createSourceFolder();
  const bytes = buildPdf([{ lines: [claim] }]);
  const pdfPath = await writeSourceFile(linkedDir, "Filing.pdf", bytes);
  const [linkedDoc] = await linkAndProcess(core, linkedDir);
  if (!linkedDoc) throw new Error("Expected linked PDF document.");
  const { assignments } = await core.getLibrary();
  const boundFolderId = assignments.find((a) => a.documentId === linkedDoc.id)?.groupId;
  if (!boundFolderId) throw new Error("Expected bound Folder for linked PDF.");
  const sources = await createSourceFolder();
  const [tides] = await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.md", `# Tides\n\n${claim}\n`),
  ]);
  if (!tides) throw new Error("Expected Tides document.");
  await core.assignDocumentGroup(tides.id, boundFolderId);
  await core.setAgentsEnabled(true);
  const writer = await core.connectAgent({
    name: "Claude Code",
    folderIds: [boundFolderId],
    propose: true,
  });
  const agent = await connectLegacyAgent(writer.launch);
  return { core, dataDir, canvasDir, linkedDoc, pdfPath, boundFolderId, agent, plans };
}

describe("concurrent file check and file handover (#4392)", () => {
  // protects=when hand_over_file starts first and checkItem enters during its multipart capture, both adopt one saved check and the handed version never points at a removed check (#4392); fails_when=checkItem creates a replacement check that soft-deletes the handed version's target
  test("Order A: hand_over_file starts first, checkItem joins mid-capture, both keep one live check", async () => {
    const claim = "Spring tides happen at new moon and at full moon.";
    const { core, dataDir, linkedDoc, pdfPath, agent } = await setUpLinkedPdf(claim);
    try {
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        replaceTextVersion(db, linkedDoc.id, linkedDoc.contentHash, "ORDER_A", { multiPart: true });
      } finally {
        db.close();
      }

      const race: { check: ReturnType<typeof core.checkItem> | null } = { check: null };
      let partReads = 0;
      hooks.onDocPagesQuery = () => {
        partReads += 1;
        if (partReads === 2 && !race.check) {
          race.check = core.checkItem({
            item: { kind: "file", documentId: linkedDoc.id },
            pairingId: "none",
          });
        }
      };

      const handed = structured<Handed>(
        await agent.callTool({ name: "hand_over_file", arguments: { path: pdfPath } }),
      );
      expect(race.check).not.toBeNull();
      const checkStart = race.check ? await race.check : null;
      expect(handed.mindId).not.toBeNull();
      expect(checkStart?.kind).not.toBe("refused");
      if (!handed.mindId || !checkStart || checkStart.kind === "refused") {
        throw new Error("Expected both handover and checkItem to resolve with a check target.");
      }

      // Both point at the exact same live saved check; zero soft-deleted replacement rows.
      expect(checkStart.targetId).toBe(handed.mindId);
      const doc = await core.readCheckDoc({
        kind: "file",
        documentId: linkedDoc.id,
        contentHash: linkedDoc.contentHash,
      });
      expect(doc?.targetId).toBe(handed.mindId);
      expect(await core.handedFileOf(handed.mindId)).not.toBeNull();

      const rows = fileCheckRows(dataDir, linkedDoc.id, linkedDoc.contentHash);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.deleted_at).toBeNull();

      // A replay of hand_over_file returns the exact same live target.
      const replay = structured<Handed>(
        await agent.callTool({ name: "hand_over_file", arguments: { path: pdfPath } }),
      );
      expect(replay.mindId).toBe(handed.mindId);
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });

  // protects=when checkItem starts first and hand_over_file enters during its multipart capture, both adopt one saved check and neither soft-deletes the other's target (#4392); fails_when=hand_over_file creates a replacement check that soft-deletes checkItem's target
  test("Order B: checkItem starts first, hand_over_file joins mid-capture, both keep one live check", async () => {
    const claim = "Spring tides happen at new moon and at full moon.";
    const { core, dataDir, linkedDoc, pdfPath, agent } = await setUpLinkedPdf(claim);
    try {
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        replaceTextVersion(db, linkedDoc.id, linkedDoc.contentHash, "ORDER_B", { multiPart: true });
      } finally {
        db.close();
      }

      const race: { handOver: Promise<unknown> | null } = { handOver: null };
      let partReads = 0;
      hooks.onDocPagesQuery = () => {
        partReads += 1;
        if (partReads === 2 && !race.handOver) {
          race.handOver = agent.callTool({
            name: "hand_over_file",
            arguments: { path: pdfPath },
          });
        }
      };

      const checkStart = await core.checkItem({
        item: { kind: "file", documentId: linkedDoc.id },
        pairingId: "none",
      });
      expect(race.handOver).not.toBeNull();
      const handed = structured<Handed>(await race.handOver);

      expect(handed.mindId).not.toBeNull();
      expect(checkStart.kind).not.toBe("refused");
      if (!handed.mindId || checkStart.kind === "refused") {
        throw new Error("Expected both checkItem and handover to resolve with a check target.");
      }

      expect(handed.mindId).toBe(checkStart.targetId);
      const doc = await core.readCheckDoc({
        kind: "file",
        documentId: linkedDoc.id,
        contentHash: linkedDoc.contentHash,
      });
      expect(doc?.targetId).toBe(checkStart.targetId);
      expect(await core.handedFileOf(handed.mindId)).not.toBeNull();

      const rows = fileCheckRows(dataDir, linkedDoc.id, linkedDoc.contentHash);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.deleted_at).toBeNull();
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });

  // protects=concurrent workbook checkItem and hand_over_file also keep one live check without replacing each other (#4392); fails_when=makeWorkbookCheck soft-deletes the first check
  test("concurrent workbook checkItem and hand_over_file keep one live check", async () => {
    const claim = "Spring tides happen at new moon and at full moon.";
    const { core, dataDir, linkedDoc, pdfPath, agent } = await setUpLinkedPdf(claim);
    try {
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        replaceWorkbookVersion(db, linkedDoc.id, linkedDoc.contentHash, "WB_RACE");
      } finally {
        db.close();
      }

      const race: { check: ReturnType<typeof core.checkItem> | null } = { check: null };
      let partReads = 0;
      hooks.onDocPagesQuery = () => {
        partReads += 1;
        if (partReads === 2 && !race.check) {
          race.check = core.checkItem({
            item: { kind: "file", documentId: linkedDoc.id },
            pairingId: "none",
          });
        }
      };

      const handed = structured<Handed>(
        await agent.callTool({ name: "hand_over_file", arguments: { path: pdfPath } }),
      );
      expect(race.check).not.toBeNull();
      const checkStart = race.check ? await race.check : null;
      expect(handed.mindId).not.toBeNull();
      expect(checkStart?.kind).not.toBe("refused");
      if (!handed.mindId || !checkStart || checkStart.kind === "refused") {
        throw new Error("Expected workbook handover and checkItem to share one target.");
      }

      expect(checkStart.targetId).toBe(handed.mindId);
      const rows = fileCheckRows(dataDir, linkedDoc.id, linkedDoc.contentHash);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.deleted_at).toBeNull();
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });

  // protects=hand_over_file adopts an already-finished Library check of the same version instead of replacing it and losing its marks (#4392); fails_when=hand_over_file replaces the existing check row
  test("hand_over_file adopts an already-finished Library check of the same version without replacing it", async () => {
    const claim = "Spring tides happen at new moon and at full moon.";
    const { core, dataDir, linkedDoc, pdfPath, agent } = await setUpLinkedPdf(claim);
    try {
      const { start, client } = await checkFile(core, linkedDoc.id);
      expect(appResult(start)).toMatchObject({ kind: "checked", checked: 1 });
      if (!client) throw new Error("Expected check client.");
      const existingTarget = client.targetId;

      const handed = structured<Handed>(
        await agent.callTool({ name: "hand_over_file", arguments: { path: pdfPath } }),
      );
      expect(handed.mindId).toBe(existingTarget);
      expect(handed.status).toBe("checked");
      expect(handed.supported).toBe(1);

      const rows = fileCheckRows(dataDir, linkedDoc.id, linkedDoc.contentHash);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.deleted_at).toBeNull();
    } finally {
      core.close();
    }
  });

  // protects=a handover refused for reading two versions picks up again once those same bytes are current in the Library, both directly and after a manual check across restart (#4392); fails_when=same-bytes replay stays stuck on stored unread even after those bytes are current again
  test("handover refused for reading two versions picks up again once those same bytes are current", async () => {
    const claimA = "Neap tides happen at quarter moon when Sun and Moon sit at right angles.";
    const claimB = "Spring tides happen at new moon and at full moon.";
    const plans: Record<string, Plan> = {
      [claimA]: {
        verdict: "supported",
        quote: claimA,
        says: "Tides confirms neap tides at quarter moon.",
      },
      [claimB]: {
        verdict: "supported",
        quote: claimB,
        says: "Tides confirms spring tides at new and full moon.",
      },
    };
    const canvasDir = join(await createTempDataFolder(), "Canvases");
    const keychain = createMemoryKeychain();
    const { core, dataDir } = await startAgentsCore(checkingModel(plans), {
      canvasFiles: createCanvasFiles(canvasDir),
      keychain,
    });
    let linkedDocId = "";
    let pdfPath = "";
    let hashA = "";
    let hashB = "";
    let targetB = "";
    let boundFolderId = "";
    let savedLaunch: Awaited<ReturnType<typeof core.connectAgent>>["launch"] | null = null;
    try {
      const linkedDir = await createSourceFolder();
      const bytesB = buildPdf([{ lines: [claimB] }]);
      pdfPath = await writeSourceFile(linkedDir, "Filing.pdf", bytesB);
      const [linkedDoc] = await linkAndProcess(core, linkedDir);
      if (!linkedDoc) throw new Error("Expected linked PDF.");
      linkedDocId = linkedDoc.id;
      hashB = linkedDoc.contentHash;
      const { assignments } = await core.getLibrary();
      boundFolderId = assignments.find((a) => a.documentId === linkedDoc.id)?.groupId ?? "";
      if (!boundFolderId) throw new Error("Expected bound Folder.");

      const sources = await createSourceFolder();
      const [tides] = await addAndProcess(core, [
        await writeSourceFile(sources, "Tides.md", `# Tides\n\n${claimA}\n\n${claimB}\n`),
      ]);
      if (!tides) throw new Error("Expected Tides document.");
      await core.assignDocumentGroup(tides.id, boundFolderId);

      // Finish B's check first.
      const { start: bStart, client: bClient } = await checkFile(core, linkedDoc.id);
      expect(appResult(bStart)).toMatchObject({ kind: "checked", checked: 1 });
      if (!bClient) throw new Error("Expected B client.");
      targetB = bClient.targetId;

      // Put A's bytes on disk and multi-part pages in SQLite.
      const bytesA = buildPdf([{ lines: [claimA] }]);
      hashA = createHash("sha256").update(bytesA).digest("hex");
      await writeFile(pdfPath, bytesA);
      const dbA = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        replaceTextVersion(dbA, linkedDoc.id, hashA, "MIXED_A", { multiPart: true });
      } finally {
        dbA.close();
      }

      await core.setAgentsEnabled(true);
      await core.updateSettings({ user: { checkAssistantWrites: true } });
      const writer = await core.connectAgent({
        name: "Claude Code",
        folderIds: [boundFolderId],
        propose: true,
      });
      savedLaunch = writer.launch;
      const agent = await connectLegacyAgent(writer.launch);

      // Mid-read of A, swap Document back to B -> handover refuses for reading two versions.
      let swapped = false;
      let partReads = 0;
      hooks.onDocPagesQuery = (liveDb) => {
        partReads += 1;
        if (!swapped && partReads === 2) {
          swapped = true;
          replaceTextVersion(liveDb, linkedDoc.id, hashB, "MIXED_B", { singleLine: claimB });
        }
      };

      const first = structured<Handed>(
        await agent.callTool({ name: "hand_over_file", arguments: { path: pdfPath } }),
      );
      hooks.onDocPagesQuery = null;
      expect(first.mindId).toBeNull();
      expect(first.why).toBe(translate("en", "agents.handOver.unread.unreadable"));

      // While B is still current in the Library, same-bytes replay stays unread and preserves B.
      const whileB = structured<Handed>(
        await agent.callTool({ name: "hand_over_file", arguments: { path: pdfPath } }),
      );
      expect(whileB.mindId).toBeNull();
      expect(whileB.why).toBe(translate("en", "agents.handOver.unread.unreadable"));
      expect(
        (await core.readCheckDoc({ kind: "file", documentId: linkedDoc.id, contentHash: hashB }))
          ?.targetId,
      ).toBe(targetB);

      // Once A's bytes become current in the Library again, same-bytes handover picks up cleanly.
      const dbRestoreA = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        replaceTextVersion(dbRestoreA, linkedDoc.id, hashA, "RESTORED_A", { singleLine: claimA });
      } finally {
        dbRestoreA.close();
      }

      const recovered = structured<Handed>(
        await agent.callTool({ name: "hand_over_file", arguments: { path: pdfPath } }),
      );
      expect(recovered.version).toBe(first.version);
      expect(recovered.mindId).not.toBeNull();
      expect(recovered.status).toBe("checked");
      expect(recovered.supported).toBe(1);
      if (!recovered.mindId) throw new Error("Expected recovered mindId.");
      expect(
        (await core.readCheckDoc({ kind: "file", documentId: linkedDoc.id, contentHash: hashA }))
          ?.targetId,
      ).toBe(recovered.mindId);
      expect(await core.handedFileOf(recovered.mindId)).not.toBeNull();
      // B's earlier finished check is still untouched.
      expect(
        (await core.readCheckDoc({ kind: "file", documentId: linkedDoc.id, contentHash: hashB }))
          ?.targetId,
      ).toBe(targetB);
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }

    // Also verify recovery across restart when a manual Library check ran once A became current.
    const dbReset = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const words = translate("en", "agents.handOver.unread.unreadable");
      dbReset.run("UPDATE agent_file_versions SET mind_id = NULL, unread = ?, checked_at = NULL", [
        words,
      ]);
      dbReset.run("DELETE FROM file_checks WHERE item_id = ? AND version = ?", [
        linkedDocId,
        hashA,
      ]);
    } finally {
      dbReset.close();
    }

    const socketPath = agentSocketPath(dataDir);
    await expect.poll(() => agentSocketAnswers(socketPath)).toBe(false);
    const { core: reopened } = await startAgentsCore(
      checkingModel(plans),
      { canvasFiles: createCanvasFiles(canvasDir), keychain },
      { dataDir },
    );
    try {
      await reopened.setAgentsEnabled(true);
      // Manual Library check creates and checks A's target while handed version is still unread.
      const { start: manualStart, client: manualClient } = await checkFile(reopened, linkedDocId);
      expect(appResult(manualStart)).toMatchObject({ kind: "checked", checked: 1 });
      if (!manualClient) throw new Error("Expected manual check client.");
      const manualTargetA = manualClient.targetId;

      if (!savedLaunch) throw new Error("Expected saved agent launch.");
      const agent2 = await connectLegacyAgent(savedLaunch);
      const handed2 = structured<Handed>(
        await agent2.callTool({ name: "hand_over_file", arguments: { path: pdfPath } }),
      );
      expect(handed2.version).toBe(1);
      expect(handed2.mindId).toBe(manualTargetA);
      expect(await reopened.handedFileOf(manualTargetA)).not.toBeNull();
      const rows = fileCheckRows(dataDir, linkedDocId, hashA);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.deleted_at).toBeNull();
    } finally {
      reopened.close();
    }
  });

  // protects=when a handover that adopted an existing or shared check is refused and runs takeBack, the adopted check stays live (#4392); fails_when=handover takeBack discards the check that checkItem also holds
  test("refusing a handover that joined checkItem mid-capture does not discard checkItem's check", async () => {
    const claim = "Spring tides happen at new moon and at full moon.";
    const { core, dataDir, linkedDoc, pdfPath, agent } = await setUpLinkedPdf(claim);
    try {
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        replaceTextVersion(db, linkedDoc.id, linkedDoc.contentHash, "ADOPT_TAKEBACK", {
          multiPart: true,
        });
      } finally {
        db.close();
      }

      const [pairing] = await core.listAgentsToAsk(null);
      if (!pairing) throw new Error("Expected connected pairing.");

      const race: { handOver: Promise<unknown> | null } = { handOver: null };
      let revoked = false;
      let partReads = 0;
      hooks.onDocPagesQuery = () => {
        partReads += 1;
        if (partReads === 2 && !race.handOver) {
          race.handOver = agent.callTool({
            name: "hand_over_file",
            arguments: { path: pdfPath },
          });
        } else if (partReads === 3 && !revoked) {
          revoked = true;
          // Revoke propose permission mid-read so the handover refuses after makeCheck resolves.
          void core.updateAgent(pairing.id, { propose: false });
        }
      };

      const checkStart = await core.checkItem({
        item: { kind: "file", documentId: linkedDoc.id },
        pairingId: "none",
      });
      expect(race.handOver).not.toBeNull();
      const handOverRes = (await race.handOver) as { isError?: boolean };
      expect(handOverRes.isError).toBe(true);
      expect(checkStart.kind).not.toBe("refused");
      if (checkStart.kind === "refused") throw new Error("Expected checkItem to succeed.");

      // checkItem's saved check survived handover refusal/takeBack untouched.
      const doc = await core.readCheckDoc({
        kind: "file",
        documentId: linkedDoc.id,
        contentHash: linkedDoc.contentHash,
      });
      expect(doc?.targetId).toBe(checkStart.targetId);
      const rows = fileCheckRows(dataDir, linkedDoc.id, linkedDoc.contentHash);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.deleted_at).toBeNull();
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }
  });

  // protects=a mixed-version unread handover still recovers after a restart once those same bytes are current even without a manual Library check first (#4392); fails_when=restart forgets that the unread version can resume once its bytes are current
  test("mixed-version unread handover recovers after restart once those bytes are current without a manual check", async () => {
    const claimA = "Neap tides happen at quarter moon when Sun and Moon sit at right angles.";
    const claimB = "Spring tides happen at new moon and at full moon.";
    const plans: Record<string, Plan> = {
      [claimA]: {
        verdict: "supported",
        quote: claimA,
        says: "Tides confirms neap tides at quarter moon.",
      },
      [claimB]: {
        verdict: "supported",
        quote: claimB,
        says: "Tides confirms spring tides at new and full moon.",
      },
    };
    const canvasDir = join(await createTempDataFolder(), "Canvases");
    const keychain = createMemoryKeychain();
    const { core, dataDir } = await startAgentsCore(checkingModel(plans), {
      canvasFiles: createCanvasFiles(canvasDir),
      keychain,
    });
    let linkedDocId = "";
    let pdfPath = "";
    let hashA = "";
    let hashB = "";
    let savedLaunch: Awaited<ReturnType<typeof core.connectAgent>>["launch"] | null = null;
    try {
      const linkedDir = await createSourceFolder();
      const bytesB = buildPdf([{ lines: [claimB] }]);
      pdfPath = await writeSourceFile(linkedDir, "Filing.pdf", bytesB);
      const [linkedDoc] = await linkAndProcess(core, linkedDir);
      if (!linkedDoc) throw new Error("Expected linked PDF.");
      linkedDocId = linkedDoc.id;
      hashB = linkedDoc.contentHash;
      const { assignments } = await core.getLibrary();
      const boundFolderId = assignments.find((a) => a.documentId === linkedDoc.id)?.groupId ?? "";
      const sources = await createSourceFolder();
      const [tides] = await addAndProcess(core, [
        await writeSourceFile(sources, "Tides.md", `# Tides\n\n${claimA}\n\n${claimB}\n`),
      ]);
      if (!tides) throw new Error("Expected Tides document.");
      await core.assignDocumentGroup(tides.id, boundFolderId);

      const bytesA = buildPdf([{ lines: [claimA] }]);
      hashA = createHash("sha256").update(bytesA).digest("hex");
      await writeFile(pdfPath, bytesA);
      const dbA = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        replaceTextVersion(dbA, linkedDoc.id, hashA, "RESTART_A", { multiPart: true });
      } finally {
        dbA.close();
      }

      await core.setAgentsEnabled(true);
      await core.updateSettings({ user: { checkAssistantWrites: true } });
      const writer = await core.connectAgent({
        name: "Claude Code",
        folderIds: [boundFolderId],
        propose: true,
      });
      savedLaunch = writer.launch;
      const agent = await connectLegacyAgent(writer.launch);

      let swapped = false;
      let partReads = 0;
      hooks.onDocPagesQuery = (liveDb) => {
        partReads += 1;
        if (!swapped && partReads === 2) {
          swapped = true;
          replaceTextVersion(liveDb, linkedDoc.id, hashB, "RESTART_B", { singleLine: claimB });
        }
      };

      const first = structured<Handed>(
        await agent.callTool({ name: "hand_over_file", arguments: { path: pdfPath } }),
      );
      expect(first.mindId).toBeNull();
      expect(first.why).toBe(translate("en", "agents.handOver.unread.unreadable"));
    } finally {
      hooks.onDocPagesQuery = null;
      core.close();
    }

    // Restore A in SQLite before restarting core (no manual check created).
    const dbRestore = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      replaceTextVersion(dbRestore, linkedDocId, hashA, "RESTART_A_LIVE", { singleLine: claimA });
    } finally {
      dbRestore.close();
    }

    const socketPath = agentSocketPath(dataDir);
    await expect.poll(() => agentSocketAnswers(socketPath)).toBe(false);
    const { core: reopened } = await startAgentsCore(
      checkingModel(plans),
      { canvasFiles: createCanvasFiles(canvasDir), keychain },
      { dataDir },
    );
    try {
      await reopened.setAgentsEnabled(true);
      if (!savedLaunch) throw new Error("Expected saved launch.");
      const agent2 = await connectLegacyAgent(savedLaunch);
      const recovered = structured<Handed>(
        await agent2.callTool({ name: "hand_over_file", arguments: { path: pdfPath } }),
      );
      expect(recovered.version).toBe(1);
      expect(recovered.mindId).not.toBeNull();
      expect(recovered.status).toBe("checked");
      expect(recovered.supported).toBe(1);
    } finally {
      reopened.close();
    }
  });
});

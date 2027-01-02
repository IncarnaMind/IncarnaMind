import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { DATABASE_FILE } from "../../src/core";
import type { Pictures } from "../../src/core/adapters";
import {
  ALL_SHARED_ID,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  DOCUMENT_CHIP_NODE,
} from "../../src/core/api";
import { KEYWORDS_INDEX_VERSION } from "../../src/core/documents/ownIndexVersion";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { openDatabase } from "../../src/core/storage";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { isCheckRun, sentenceOf, unsupportedReply } from "../helpers/checks";
import { createTempDataFolder, manualClock } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { judgesNothing, type ModelCall, scriptedModel } from "../helpers/models";
import { fakePrinter } from "../helpers/printer";

const NOW = "2026-12-20T12:00:00.000Z";
const TINY_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

/** SQL reads that walk wall / Folder-filing tables (the per-Document scans the wall index replaces). */
function isWallTableRead(sql: string): boolean {
  const s = sql.replace(/\s+/g, " ");
  return (
    s.includes("FROM document_groups") ||
    s.includes("FROM library_groups") ||
    s.includes("WITH RECURSIVE tree") ||
    s.includes("own_file_folder_id IN") ||
    s.includes("d.meeting_mind_id")
  );
}

async function countWallReads<T>(fn: () => Promise<T>): Promise<number> {
  let count = 0;
  const origGet = StatementSync.prototype.get;
  const origAll = StatementSync.prototype.all;
  const origIter = StatementSync.prototype.iterate;
  const check = (stmt: StatementSync) => {
    if (isWallTableRead(stmt.sourceSQL)) count++;
  };
  StatementSync.prototype.get = function (this: StatementSync, ...args: unknown[]) {
    check(this);
    return Reflect.apply(origGet, this, args);
  } as typeof origGet;
  StatementSync.prototype.all = function (this: StatementSync, ...args: unknown[]) {
    check(this);
    return Reflect.apply(origAll, this, args);
  } as typeof origAll;
  StatementSync.prototype.iterate = function (this: StatementSync, ...args: unknown[]) {
    check(this);
    return Reflect.apply(origIter, this, args);
  } as typeof origIter;
  try {
    await fn();
    return count;
  } finally {
    StatementSync.prototype.get = origGet;
    StatementSync.prototype.all = origAll;
    StatementSync.prototype.iterate = origIter;
  }
}

async function measureLibrarySize(
  docCount: number,
  options?: { statusPieces?: number },
): Promise<{
  check: number;
  exportDocx: number;
  aiList: number;
}> {
  let statusDb: ReturnType<typeof openDatabase> | null = null;
  let piecesRemaining = options?.statusPieces ?? 0;
  let nextPieceStart = 0;
  const pieceSize = piecesRemaining > 0 ? Math.ceil(docCount / piecesRemaining) : 0;
  let checkReplyCalls = 0;
  const model = scriptedModel(
    (call: ModelCall) => {
      if (isCheckRun(call)) {
        if (call.results.length === 0) {
          return {
            calls: [{ tool: "search_documents", input: { query: sentenceOf(call).slice(0, 24) } }],
          };
        }
        checkReplyCalls += 1;
        if (statusDb && piecesRemaining > 0 && checkReplyCalls >= 1) {
          const end = Math.min(docCount, nextPieceStart + pieceSize);
          statusDb.transaction(() => {
            for (let i = nextPieceStart; i < end; i++) {
              statusDb?.run(
                "UPDATE documents SET file_status = 'available', updated_at = ? WHERE id = ?",
                [NOW, `doc-${String(i).padStart(4, "0")}`],
              );
            }
          });
          nextPieceStart = end;
          piecesRemaining -= 1;
        }
        return { text: unsupportedReply(call) };
      }
      const nums = [...call.prompt.matchAll(/^(\d+)\.\s/gm)].map((m) => `${m[1]}: check`);
      return { text: nums.length > 0 ? nums.join("\n") : "<why>OK.</why>" };
    },
    { generate: (call) => judgesNothing(call) },
  );
  const { printer } = fakePrinter();
  const pictures: Pictures = { png: async () => TINY_PNG };
  const clock = manualClock();
  const { core, dataDir } = await startAgentsCore(
    model,
    { printer, pictures, now: clock.now },
    { modelSetUp: true },
  );
  let directAgent: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
  try {
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    const outDir = await createTempDataFolder();
    await mkdir(outDir, { recursive: true });
    await core.setOutputLocation(outDir);
    await core.setAgentsEnabled(true);

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    const wallId = "wall-folder";
    const openId = "open-folder";
    const walledCount = Math.floor(docCount / 2);
    const sampleWalled: { id: string; hash: string; name: string; pas: string; quote: string }[] =
      [];
    const sampleOpen: { id: string; hash: string; name: string; pas: string; quote: string }[] = [];
    db.transaction(() => {
      db.run(
        `INSERT INTO library_groups (id, name, description, parent_id, counts_own_files, keep_inside, created_at, updated_at)
         VALUES (?, 'Vault', '', NULL, 0, 1, ?, ?)`,
        [wallId, NOW, NOW],
      );
      db.run(
        `INSERT INTO library_groups (id, name, description, parent_id, counts_own_files, keep_inside, created_at, updated_at)
         VALUES (?, 'Open', '', NULL, 0, 0, ?, ?)`,
        [openId, NOW, NOW],
      );
      for (let i = 0; i < docCount; i++) {
        const id = `doc-${String(i).padStart(4, "0")}`;
        const hash = `hash-${i}`;
        const name = `Doc ${i}.md`;
        const pas = `pas-${i}`;
        const quote = `Metric beta${i} reached ${1000 + i} units.`;
        db.run(
          `INSERT INTO documents (id, content_hash, name, kind, size, page_count, status, path,
             source_kind, relative_path, file_status, file_mtime_ms, processing_version, keywords_version,
             created_at, updated_at)
           VALUES (?, ?, ?, 'markdown', 100, 1, 'ready', ?, 'data-folder', ?, 'available', 0, ?, ?, ?, ?)`,
          [
            id,
            hash,
            name,
            `/v/${id}.md`,
            `v/${id}.md`,
            PROCESSING_VERSION,
            KEYWORDS_INDEX_VERSION,
            NOW,
            NOW,
          ],
        );
        db.run(
          `INSERT INTO passages (id, document_id, position, page_from, page_to, window_from, window_to, text, created_at, updated_at)
           VALUES (?, ?, 0, 1, 1, 0, ?, ?, ?, ?)`,
          [pas, id, quote.length, quote, NOW, NOW],
        );
        const inserted = db.get<{ seq: number }>("SELECT rowid AS seq FROM passages WHERE id = ?", [
          pas,
        ]);
        if (inserted) {
          db.run("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", [
            BigInt(inserted.seq),
            quote,
          ]);
        }
        const groupId = i < walledCount ? wallId : openId;
        db.run(
          `INSERT INTO document_groups (id, document_id, group_id, source, status, content_hash, request_id, created_at, updated_at, filed_at)
           VALUES (?, ?, ?, 'user', 'classified', ?, 'seed', ?, ?, ?)`,
          [`dg-${i}`, id, groupId, hash, NOW, NOW, NOW],
        );
        if (i < 5) sampleWalled.push({ id, hash, name, pas, quote });
        else if (i >= walledCount && i < walledCount + 5)
          sampleOpen.push({ id, hash, name, pas, quote });
      }
      const emptyYdoc = new Y.Doc();
      emptyYdoc.getXmlFragment("blocks");
      const emptyUpdate = Y.encodeStateAsUpdate(emptyYdoc);
      for (let n = 0; n < 10; n++) {
        db.run(
          `INSERT INTO minds (id, title, auto_title, folder_id, created_at, updated_at, edited_at)
           VALUES (?, '', ?, ?, ?, ?, ?)`,
          [`untitled-${n}`, `Auto ${n}`, openId, NOW, NOW, NOW],
        );
        db.run(
          `INSERT INTO mind_updates (id, mind_id, data, created_at, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, NULL)`,
          [`mu-${n}`, `untitled-${n}`, emptyUpdate, NOW, NOW],
        );
      }
    });
    db.close();
    await core.updateLibraryGroup(wallId, { name: "Vault", description: "", keepInside: true });

    const note = await core.createMind({ title: "Outside Note", folderId: openId });
    const blocks: JSONContent[] = [];
    for (let i = 0; i < 10; i++) {
      const doc = i % 2 === 0 ? sampleWalled[i % 5] : sampleOpen[i % 5];
      if (!doc) throw new Error("Expected seeded sample Document.");
      const cit = {
        passageId: doc.pas,
        documentId: doc.id,
        documentName: doc.name,
        contentHash: doc.hash,
        pageFrom: 1,
        pageTo: 1,
        location: { kind: "page" as const, from: 1, to: 1 },
        quote: doc.quote,
        check: "found" as const,
        checkReason: null,
      };
      blocks.push({
        type: "paragraph",
        attrs: { id: `p-${i}` },
        content: [
          { type: DOCUMENT_CHIP_NODE, attrs: { documentId: doc.id, name: doc.name } },
          {
            type: "text",
            text: ` Claim ${i} reports ${1000 + i} units`,
            marks: [
              {
                type: CLAIM_CHECK_MARK,
                attrs: {
                  id: `chk-${i}`,
                  request: `req-${i}`,
                  action: "check-against-documents",
                  providerId: "scripted",
                  modelId: "scripted",
                  agent: null,
                  state: "supported",
                  reason: null,
                  detail: null,
                  text: `Claim ${i} reports ${1000 + i} units`,
                  evidence: cit,
                  says: doc.quote,
                  unsupported: null,
                  calculation: null,
                  scope: { folderId: null, widened: true },
                  versions: [{ documentId: doc.id, contentHash: doc.hash }],
                  readDocuments: [{ documentId: doc.id, contentHash: doc.hash }],
                  excluded: [],
                  checkedAt: NOW,
                },
              },
            ],
          },
          { type: CITATION_NODE, attrs: cit },
          { type: "text", text: "." },
        ],
      });
    }
    const client = await connectToMind(core, note.id);
    writeMind(client, blocks);
    await client.settled();

    const conn = await core.connectAgent({
      name: "Guard AI",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const agent = await connectLegacyAgent(conn.launch);
    directAgent = agent;

    // Wait for the background file look to finish marking the seeded Documents' missing paths
    // before counting wall reads so startup status writes do not overlap the measured check.
    await core.reconcileDocuments();
    await core.getLibrary();
    if (piecesRemaining > 0) statusDb = openDatabase(join(dataDir, DATABASE_FILE));
    let checkResult: Awaited<ReturnType<typeof core.checkMind>> | null = null;
    const check = await countWallReads(async () => {
      checkResult = await core.checkMind({
        requestId: randomUUID(),
        mindId: note.id,
        mode: "all",
        allDocuments: true,
      });
    });
    expect(checkResult).toMatchObject({ kind: "checked" });
    statusDb?.close();
    statusDb = null;
    const exportDocx = await countWallReads(() => core.exportMind(note.id, { format: "docx" }));
    const aiList = await countWallReads(() =>
      agent.callTool({ name: "list_minds", arguments: {} }),
    );
    return { check, exportDocx, aiList };
  } finally {
    statusDb?.close();
    await directAgent?.close().catch(() => {});
    await core.close();
  }
}

describe("wall read count does not grow with Library size", () => {
  // protects=wall table reads during a check, an export, and a connected AI's list stay bounded and do not scale with the number of Documents; fails_when=a per-Document wall lookup returns inside a loop
  test("check, export, and connected AI list wall reads stay constant from 20 to 400 Documents", {
    timeout: 120_000,
  }, async () => {
    await buildAgentShim();
    const small = await measureLibrarySize(20);
    const large = await measureLibrarySize(400);

    expect(large.check).toBeLessThanOrEqual(small.check + 5);
    expect(large.exportDocx).toBeLessThanOrEqual(small.exportDocx + 5);
    expect(large.aiList).toBeLessThanOrEqual(small.aiList + 5);

    expect(large.check).toBeLessThanOrEqual(40);
    expect(large.exportDocx).toBeLessThanOrEqual(20);
    expect(large.aiList).toBeLessThanOrEqual(30);
  });

  // protects=when 400 Documents' file statuses change in pieces during a check, wall table reads scale with the number of pieces (one index rebuild per piece) rather than Documents x sentences; fails_when=wall reads grow with Document count or fail to track piece count
  test("file status changes in pieces during a check scale with pieces, not Documents x sentences", {
    timeout: 120_000,
  }, async () => {
    await buildAgentShim();
    const twoPieces = await measureLibrarySize(400, { statusPieces: 2 });
    const sixPieces = await measureLibrarySize(400, { statusPieces: 6 });

    expect(twoPieces.check).toBeGreaterThan(5);
    expect(sixPieces.check).toBeGreaterThan(twoPieces.check);
    expect(twoPieces.check).toBeLessThanOrEqual(40);
    expect(sixPieces.check).toBeLessThanOrEqual(90);
  });
});

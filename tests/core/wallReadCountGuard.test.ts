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

async function countWallReads<T>(
  fn: () => Promise<T>,
): Promise<{ count: number; reads: string[]; writes: string[] }> {
  const reads: string[] = [];
  const writes: string[] = [];
  const origGet = StatementSync.prototype.get;
  const origAll = StatementSync.prototype.all;
  const origIter = StatementSync.prototype.iterate;
  const origRun = StatementSync.prototype.run;
  let lastV: unknown;
  let lastDv: unknown;
  const stackOf = () =>
    (new Error().stack ?? "")
      .split("\n")
      .slice(2, 6)
      .map((line) => line.trim())
      .join(" <- ");
  const check = (stmt: StatementSync) => {
    if (isWallTableRead(stmt.sourceSQL)) {
      const sql = stmt.sourceSQL.replace(/\s+/g, " ").trim().slice(0, 72);
      reads.push(`${sql} | ${stackOf()}`);
    }
  };
  StatementSync.prototype.get = function (this: StatementSync, ...args: unknown[]) {
    check(this);
    const res = Reflect.apply(origGet, this, args);
    const sql = this.sourceSQL;
    if (sql.includes("_search_doc_ver") && res && typeof res === "object" && "v" in res) {
      if (res.v !== lastV) {
        writes.push(`STAMP_V ${String(lastV)}->${String(res.v)} | ${stackOf()}`);
        lastV = res.v;
      }
    } else if (
      sql.includes("data_version") &&
      res &&
      typeof res === "object" &&
      "data_version" in res
    ) {
      if (res.data_version !== lastDv) {
        writes.push(`STAMP_DV ${String(lastDv)}->${String(res.data_version)} | ${stackOf()}`);
        lastDv = res.data_version;
      }
    }
    return res;
  } as typeof origGet;
  StatementSync.prototype.all = function (this: StatementSync, ...args: unknown[]) {
    check(this);
    return Reflect.apply(origAll, this, args);
  } as typeof origAll;
  StatementSync.prototype.iterate = function (this: StatementSync, ...args: unknown[]) {
    check(this);
    return Reflect.apply(origIter, this, args);
  } as typeof origIter;
  StatementSync.prototype.run = function (this: StatementSync, ...args: unknown[]) {
    const sql = this.sourceSQL.replace(/\s+/g, " ").trim();
    if (
      !sql.includes("mind_updates") &&
      !sql.includes("ai_timings") &&
      !sql.includes("ai_use") &&
      !sql.includes("retained_versions")
    ) {
      writes.push(`RUN ${sql.slice(0, 100)} | ${stackOf()}`);
    }
    return Reflect.apply(origRun, this, args);
  } as typeof origRun;
  try {
    await fn();
    return { count: reads.length, reads, writes };
  } finally {
    StatementSync.prototype.get = origGet;
    StatementSync.prototype.all = origAll;
    StatementSync.prototype.iterate = origIter;
    StatementSync.prototype.run = origRun;
  }
}

async function measureLibrarySize(docCount: number): Promise<{
  check: number;
  checkReads: string[];
  checkWrites: string[];
  exportDocx: number;
  aiList: number;
}> {
  const model = scriptedModel(
    (call: ModelCall) => {
      if (isCheckRun(call)) {
        if (call.results.length === 0) {
          return {
            calls: [{ tool: "search_documents", input: { query: sentenceOf(call).slice(0, 24) } }],
          };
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

    await core.getLibrary();
    const check = await countWallReads(() =>
      core.checkMind({ requestId: randomUUID(), mindId: note.id, mode: "all", allDocuments: true }),
    );
    const exportDocx = await countWallReads(() => core.exportMind(note.id, { format: "docx" }));
    const aiList = await countWallReads(() =>
      agent.callTool({ name: "list_minds", arguments: {} }),
    );
    return {
      check: check.count,
      checkReads: check.reads,
      checkWrites: check.writes,
      exportDocx: exportDocx.count,
      aiList: aiList.count,
    };
  } finally {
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

    expect(
      large.check,
      `large.check=${large.check} vs small.check=${small.check}\nWRITES:\n${large.checkWrites.join("\n")}\nREADS:\n${large.checkReads.slice(0, 15).join("\n")}`,
    ).toBeLessThanOrEqual(small.check + 5);
    expect(large.exportDocx).toBeLessThanOrEqual(small.exportDocx + 5);
    expect(large.aiList).toBeLessThanOrEqual(small.aiList + 5);

    expect(large.check).toBeLessThanOrEqual(40);
    expect(large.exportDocx).toBeLessThanOrEqual(20);
    expect(large.aiList).toBeLessThanOrEqual(30);
  });
});

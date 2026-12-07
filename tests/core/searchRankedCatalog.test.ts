/**
 * Catalog-backed exact FTS5 ranking for large Libraries (#3989, box 8): verifies that
 * `rankedPageCatalog` returns bit-for-bit identical Documents, Passages, order, and counts as
 * `rankedPageSql` across copy deduplication, soft deletes, scopes, skips, deep offsets, renames,
 * and an end-to-end Library above `CATALOG_RANK_MIN_DOCS`.
 */
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_SHARED_ID, DATABASE_FILE } from "../../src/core";
import { keywordQuery, keywordText } from "../../src/core/documents/keywords";
import { DOCUMENT_NAME_WEIGHT, rankedPage } from "../../src/core/documents/search";
import { documentDataStamp, passageCatalog } from "../../src/core/documents/searchCatalog";
import {
  CATALOG_RANK_MIN_DOCS,
  rankedPageCatalog,
} from "../../src/core/documents/searchRankedCatalog";
import { openDatabase } from "../../src/core/storage";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import {
  createSourceFolder,
  linkWithoutFolderAndProcess,
  writeSourceFile,
} from "../helpers/documents";
import { replyingModel } from "../helpers/models";

interface Searched {
  passages: { documentId: string; document: string; text: string }[];
  matched?: { passages: number; documents: number };
  more: boolean;
}

describe("catalog-backed exact FTS5 ranking (#3989)", () => {
  it("matches rankedPageSql identically across duplicates, soft deletes, scopes, skips, renames, and deep offsets", async () => {
    const { core, dataDir } = await startAgentsCore(replyingModel());
    const dir = await createSourceFolder();
    const sharedBody =
      "# Harbour Charter\n\nQuillon crane berth schedule and harbour inspection ledger 2025.";
    await writeSourceFile(dir, "Copy Alpha.md", sharedBody);
    await writeSourceFile(dir, "Copy Beta.md", sharedBody);
    await writeSourceFile(
      dir,
      "NameOnly Crane.md",
      "# Unrelated Memo\n\nQuarterly timber inventory and southern warehouse count.",
    );
    await writeSourceFile(
      dir,
      "华东港务报告.md",
      "# 华东港务报告\n\n泊位调度与财务核算台账在第四季度完成复核。",
    );
    for (let i = 0; i < 70; i += 1) {
      await writeSourceFile(
        dir,
        `Ledger ${String(i + 1).padStart(3, "0")}.md`,
        `# Ledger ${i + 1}\n\nHarbour berth inspection schedule record ${i + 1}.`,
      );
    }
    const docs = await linkWithoutFolderAndProcess(core, dir);
    const beta = docs.find((d) => d.name === "Copy Beta");
    const ledger1 = docs.find((d) => d.name === "Ledger 001");
    expect(beta).toBeDefined();
    expect(ledger1).toBeDefined();

    // Soft-delete one Document and rename another to test catalog invalidation and stale FTS5 filtering.
    if (ledger1) await core.deleteDocument(ledger1.id);
    if (beta) await core.renameDocument(beta.id, "Quillon Renamed Copy");

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const stamp = documentDataStamp(db);
      const cat = passageCatalog(db, stamp);
      const queries = [
        "quillon crane",
        "harbour schedule",
        "NameOnly Crane",
        "Quillon Renamed Copy",
        "华东港务 泊位调度",
        "nonexistentword",
        "harbour nonexistentword",
      ];
      const subsetIds = docs.slice(0, 12).map((d) => d.id);
      const skipIds = docs.slice(0, 3).map((d) => d.id);

      const checkParity = (
        query: string,
        scope: readonly string[] | undefined,
        offset: number,
        count: number,
        skip?: readonly string[],
      ) => {
        const match = keywordQuery(query);
        if (!match) return;
        const sql = rankedPage(db, query, scope, {
          byDocument: true,
          offset,
          count,
          skip,
          stamp,
          exactSql: true,
        });
        const fast = rankedPageCatalog(db, match, DOCUMENT_NAME_WEIGHT, cat, scope, {
          offset,
          count,
          skip,
        });
        expect(fast, `query=${query} offset=${offset} scoped=${Boolean(scope)}`).toEqual(sql);
      };

      for (const q of queries) {
        for (const offset of [0, 5, 10, 15, 65, 200]) {
          checkParity(q, undefined, offset, 5);
        }
        checkParity(q, subsetIds, 0, 5);
        checkParity(q, [], 0, 5);
        checkParity(q, undefined, 0, 5, skipIds);
        checkParity(q, subsetIds, 5, 5, skipIds);
      }
    } finally {
      db.close();
    }
  });

  it("uses the catalog-backed exact ranker above CATALOG_RANK_MIN_DOCS through MCP search", async () => {
    const { core, dataDir } = await startAgentsCore(replyingModel());
    const dir = await createSourceFolder();
    await writeSourceFile(
      dir,
      "Needle Quillon Report.md",
      "# Needle Quillon Report\n\nQuillon berth clearance reached 412 tonnes in Q4 2025.",
    );
    await writeSourceFile(
      dir,
      "华东港务专项.md",
      "# 华东港务专项\n\n华东港务泊位调度与财务核算专项达标率为98.4%。",
    );
    await linkWithoutFolderAndProcess(core, dir);

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const now = new Date().toISOString();
      const version = Number(
        db.get<{ v: number }>("SELECT coalesce(max(keywords_version), 2) AS v FROM documents")?.v ??
          2,
      );
      const totalFillers = CATALOG_RANK_MIN_DOCS + 25;
      db.exec("BEGIN");
      for (let i = 0; i < totalFillers; i += 1) {
        const id = randomUUID();
        const isZh = i % 5 === 0;
        const name = isZh ? `华东港务分部报告 ${i + 1}` : `Wrenfield District Report ${i + 1}`;
        const text = isZh
          ? `${name}\n\n华东港务局按季度汇总泊位调度与财务核算记录 ${i + 1}。`
          : `${name}\n\nHarbour office berth schedule and budget clearance record ${i + 1} for 2025.`;
        const hash = createHash("sha256").update(text).digest("hex");
        db.run(
          `INSERT INTO documents (
             id, content_hash, name, kind, size, status, path, source_kind, file_status,
             keywords_version, created_at, updated_at
           ) VALUES (?, ?, ?, 'markdown', ?, 'ready', ?, 'data-folder', 'available', ?, ?, ?)`,
          [id, hash, name, text.length, join(dir, `filler-${i}.md`), version, now, now],
        );
        const nameRow = db.get<{ row: number }>(
          "INSERT INTO document_name_rows (document_id) VALUES (?) RETURNING row",
          [id],
        );
        if (nameRow) {
          db.run("INSERT INTO document_names_fts (rowid, document_id, text) VALUES (?, ?, ?)", [
            nameRow.row,
            id,
            keywordText(name),
          ]);
        }
        const pid = randomUUID();
        const inserted = db.get<{ seq: number }>(
          `INSERT INTO passages (
             id, document_id, content_hash, position, page_from, page_to,
             window_from, window_to, text, created_at, updated_at
           ) VALUES (?, ?, ?, 0, 1, 1, 0, ?, ?, ?, ?) RETURNING seq`,
          [pid, id, hash, text.length, text, now, now],
        );
        if (inserted) {
          const kw = keywordText(text);
          db.run("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", [inserted.seq, kw]);
          db.run("INSERT INTO passages_own_fts (rowid, text) VALUES (?, ?)", [inserted.seq, kw]);
        }
      }
      db.exec("COMMIT");

      const stamp = documentDataStamp(db);
      expect(passageCatalog(db, stamp).docsWithPassagesCount).toBeGreaterThan(
        CATALOG_RANK_MIN_DOCS,
      );

      for (const query of [
        "quillon berth clearance 2025",
        "Wrenfield District Report 1234",
        "华东港务 泊位调度 财务核算",
        "What was the harbour berth schedule in 2025?",
        "Wrenfield zeppelin 2025",
      ]) {
        for (const offset of [0, 5, 10, 15]) {
          const fast = rankedPage(db, query, undefined, {
            byDocument: true,
            offset,
            count: 5,
            stamp,
          });
          const exact = rankedPage(db, query, undefined, {
            byDocument: true,
            offset,
            count: 5,
            stamp,
            exactSql: true,
          });
          expect(fast, `query=${query} offset=${offset}`).toEqual(exact);
        }
      }
    } finally {
      db.close();
    }

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const enRaw = await agent.callTool({
        name: "search",
        arguments: { query: "quillon berth clearance" },
      });
      const en = JSON.parse(resultText(enRaw)) as Searched;
      expect(en.passages[0]?.document).toBe("Needle Quillon Report");
      expect(en.passages[0]?.text).toContain("412 tonnes");

      const zhRaw = await agent.callTool({
        name: "search",
        arguments: { query: "华东港务 达标率" },
      });
      const zh = JSON.parse(resultText(zhRaw)) as Searched;
      expect(zh.passages[0]?.document).toBe("华东港务专项");
      expect(zh.passages[0]?.text).toContain("98.4%");
    } finally {
      await agent.close();
    }
  });
});

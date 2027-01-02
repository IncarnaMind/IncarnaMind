/**
 * Catalog-backed exact FTS5 ranking for large Libraries (#3989, box 8): verifies that
 * `rankedPageCatalog` returns bit-for-bit identical Documents, Passages, order, and counts as
 * `rankedPageSql` across copy deduplication, warm-catalog invalidation after deletes/renames/adds,
 * scopes (tiny and large), skips, deep offsets, and an end-to-end Library above
 * `CATALOG_RANK_MIN_DOCS`.
 */
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_SHARED_ID, DATABASE_FILE } from "../../src/core";
import { keywordQuery, keywordText } from "../../src/core/documents/keywords";
import { OWN_INDEX_CURRENT_SINCE } from "../../src/core/documents/processing";
import { DOCUMENT_NAME_WEIGHT, rankedPage } from "../../src/core/documents/search";
import {
  bestPassagesCatalog,
  shouldUseBestPassagesCatalog,
} from "../../src/core/documents/searchBestPassages";
import { documentDataStamp, passageCatalog } from "../../src/core/documents/searchCatalog";
import {
  CATALOG_RANK_MIN_DOCS,
  CATALOG_RANK_MIN_SCOPE,
  rankedPageCatalog,
} from "../../src/core/documents/searchRankedCatalog";
import { bestPassagesSql, rankedPageSql } from "../../src/core/documents/searchSql";
import { openDatabase } from "../../src/core/storage";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import {
  addAndProcess,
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
  it("matches rankedPageSql identically across duplicates, warm-catalog invalidation, scopes, skips, and deep offsets", async () => {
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

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const checkParity = (
        query: string,
        scope: readonly string[] | undefined,
        offset: number,
        count: number,
        skip?: readonly string[],
      ) => {
        const match = keywordQuery(query);
        if (!match) return;
        const stamp = documentDataStamp(db);
        const cat = passageCatalog(db, stamp);
        const sql = rankedPageSql(db, match, DOCUMENT_NAME_WEIGHT, false, scope, {
          byDocument: true,
          offset,
          count,
          skip,
        });
        const fast = rankedPageCatalog(db, match, DOCUMENT_NAME_WEIGHT, cat, scope, {
          offset,
          count,
          skip,
        });
        expect(fast, `query=${query} offset=${offset} scoped=${Boolean(scope)}`).toEqual(sql);
      };

      // Warm the catalog and run initial searches BEFORE any delete, rename, or add.
      const beforeStamp = documentDataStamp(db);
      const beforeCat = passageCatalog(db, beforeStamp);
      expect(beforeCat.hasDuplicates).toBe(true);
      checkParity("quillon crane", undefined, 0, 5);
      checkParity("Ledger 001", undefined, 0, 5);
      checkParity("Copy Beta", undefined, 0, 5);

      // Now mutate the Library (delete, rename, add) and confirm the catalog invalidates cleanly.
      if (ledger1) await core.deleteDocument(ledger1.id);
      if (beta) await core.renameDocument(beta.id, "Quillon Renamed Copy");
      const addedFile = await writeSourceFile(
        dir,
        "Added Lantern Note.md",
        "# Added Lantern Note\n\nLantern buoy telemetry recorded 715 metres off the north pier.",
      );
      await addAndProcess(core, [addedFile]);

      const afterStamp = documentDataStamp(db);
      expect(afterStamp).not.toBe(beforeStamp);
      const afterCat = passageCatalog(db, afterStamp);
      expect(afterCat).not.toBe(beforeCat);

      const queries = [
        "quillon crane",
        "harbour schedule",
        "NameOnly Crane",
        "Quillon Renamed Copy",
        "Ledger 001",
        "Lantern buoy telemetry",
        "华东港务 泊位调度",
        "nonexistentword",
        "harbour nonexistentword",
      ];
      const subsetIds = docs.slice(0, 12).map((d) => d.id);
      const skipIds = docs.slice(0, 3).map((d) => d.id);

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

  it("uses catalog ranking above CATALOG_RANK_MIN_DOCS for unscoped/large scopes and exact SQL for tiny scopes", async () => {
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
    const insertedIds: string[] = [];
    try {
      const now = new Date().toISOString();
      const totalFillers = CATALOG_RANK_MIN_DOCS + 25;
      db.exec("BEGIN");
      for (let i = 0; i < totalFillers; i += 1) {
        const id = randomUUID();
        insertedIds.push(id);
        const isZh = i % 5 === 0;
        const name = isZh ? `华东港务分部报告 ${i + 1}` : `Wrenfield District Report ${i + 1}`;
        const base = isZh
          ? `${name}\n\n华东港务局按季度汇总泊位调度与财务核算记录 ${i + 1}。`
          : `${name}\n\nHarbour office berth schedule and budget clearance record ${i + 1} for 2025.`;
        const text = i < 4 ? `${base} Copyvariantneedle.` : base;
        // The first two pairs use different read settings; the third pair is identical.
        const hashSource = i < 6 ? `dup-pair-${Math.floor(i / 2)}` : text;
        const hash = createHash("sha256").update(hashSource).digest("hex");
        db.run(
          `INSERT INTO documents (
             id, content_hash, name, kind, size, status, path, source_kind, file_status,
             keywords_version, created_at, updated_at, read_hidden_sheets, text_encoding
           ) VALUES (?, ?, ?, 'markdown', ?, 'ready', ?, 'data-folder', 'available', ?, ?, ?, ?, ?)`,
          [
            id,
            hash,
            name,
            text.length,
            join(dir, `filler-${i}.md`),
            OWN_INDEX_CURRENT_SINCE,
            now,
            now,
            i === 1 ? 1 : 0,
            i === 3 ? "windows-1252" : null,
          ],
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
      const cat = passageCatalog(db, stamp);
      expect(cat.docsWithPassagesCount).toBeGreaterThan(CATALOG_RANK_MIN_DOCS);
      expect(cat.hasDuplicates).toBe(true);

      const first = cat.docIndex.get(insertedIds[0] ?? "");
      const second = cat.docIndex.get(insertedIds[1] ?? "");
      const third = cat.docIndex.get(insertedIds[2] ?? "");
      const fourth = cat.docIndex.get(insertedIds[3] ?? "");
      if (
        first === undefined ||
        second === undefined ||
        third === undefined ||
        fourth === undefined
      )
        throw new Error("Missing copies");
      expect(cat.canonicalOfDoc[first]).not.toBe(cat.canonicalOfDoc[second]);
      expect(cat.canonicalOfDoc[third]).not.toBe(cat.canonicalOfDoc[fourth]);
      db.run("UPDATE documents SET read_hidden_sheets = 1 WHERE id = ?", [insertedIds[0] ?? ""]);
      const changedHidden = documentDataStamp(db);
      expect(changedHidden).not.toBe(stamp);
      const hiddenCat = passageCatalog(db, changedHidden);
      expect(hiddenCat.canonicalOfDoc[first]).toBe(hiddenCat.canonicalOfDoc[second]);
      db.run("UPDATE documents SET read_hidden_sheets = 0 WHERE id = ?", [insertedIds[0] ?? ""]);
      const restored = documentDataStamp(db);
      db.run("UPDATE documents SET text_encoding = 'windows-1252' WHERE id = ?", [
        insertedIds[2] ?? "",
      ]);
      const changedEncoding = documentDataStamp(db);
      expect(changedEncoding).not.toBe(restored);
      const encodingCat = passageCatalog(db, changedEncoding);
      expect(encodingCat.canonicalOfDoc[third]).toBe(encodingCat.canonicalOfDoc[fourth]);
      db.run("UPDATE documents SET text_encoding = NULL WHERE id = ?", [insertedIds[2] ?? ""]);

      const tinyScope = insertedIds.slice(0, 8);
      const largeScope = insertedIds.slice(
        0,
        Math.max(CATALOG_RANK_MIN_SCOPE + 40, Math.ceil(insertedIds.length * 0.5)),
      );
      const skipIds = insertedIds.slice(0, 3);

      for (const query of [
        "quillon berth clearance 2025",
        "Wrenfield District Report 1234",
        "华东港务 泊位调度 财务核算",
        "What was the harbour berth schedule in 2025?",
        "Wrenfield zeppelin 2025",
      ]) {
        const match = keywordQuery(query);
        if (!match) continue;
        for (const scope of [undefined, tinyScope, largeScope]) {
          for (const offset of [0, 5, 10, 15]) {
            const actual = rankedPage(db, query, scope, {
              byDocument: true,
              offset,
              count: 5,
              skip: offset === 0 ? skipIds : undefined,
              stamp,
            });
            const exact = rankedPageSql(db, match, DOCUMENT_NAME_WEIGHT, false, scope, {
              byDocument: true,
              offset,
              count: 5,
              skip: offset === 0 ? skipIds : undefined,
            });
            expect(actual, `query=${query} offset=${offset} scope=${scope?.length}`).toEqual(exact);
          }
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
      const copies = JSON.parse(
        resultText(
          await agent.callTool({ name: "search", arguments: { query: "copyvariantneedle" } }),
        ),
      ) as Searched;
      expect(new Set(copies.passages.map((passage) => passage.documentId))).toEqual(
        new Set(insertedIds.slice(0, 4)),
      );
    } finally {
      await agent.close();
    }
  });

  it("bestPassagesCatalog matches bestPassagesSql bit-for-bit for per-Document top passages", async () => {
    const { core, dataDir } = await startAgentsCore(replyingModel());
    const dir = await createSourceFolder();
    const para = (n: number, extra: string) =>
      `Paragraph ${n}. ${extra} ${"background harbour maintenance notes ".repeat(35)}`;
    for (let i = 0; i < 12; i += 1) {
      await writeSourceFile(
        dir,
        `Berth Report ${String(i + 1).padStart(2, "0")}.md`,
        [
          `# Berth Report ${i + 1}`,
          para(1, i % 2 === 0 ? "Quillon crane load 412 tonnes." : "Routine tidal record."),
          para(2, "Quillon berth clearance inspection schedule."),
          para(3, i % 3 === 0 ? "Quillon crane crane clearance verified." : "South quay summary."),
          para(4, "Final quillon crane sign-off."),
        ].join("\n\n"),
      );
    }
    const docs = await linkWithoutFolderAndProcess(core, dir);
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const stamp = documentDataStamp(db);
      const cat = passageCatalog(db, stamp);
      const subset = docs.filter((_, idx) => idx % 2 === 0).map((d) => d.id);
      for (const query of ["quillon crane", "clearance", "berth"]) {
        const match = keywordQuery(query);
        if (!match) continue;
        for (const fetchLimit of [1, 2, 6]) {
          const { scoredSql, rangesSql } = bestPassagesSql(false);
          const rows = db.all<{ seq: number; documentId: string; position: number; text: string }>(
            `WITH ranges AS MATERIALIZED (${rangesSql}),
             scored AS MATERIALIZED (${scoredSql}),
             ranked AS (
               SELECT seq, document_id, position,
                 row_number() OVER (PARTITION BY document_id ORDER BY score, position, seq) AS nth
               FROM scored
             )
             SELECT r.seq, r.document_id AS documentId, r.position, p.text
             FROM ranked r JOIN passages p ON p.seq = r.seq
             WHERE r.nth <= ?3 ORDER BY r.document_id, r.nth`,
            [match, JSON.stringify(subset), fetchLimit],
          );
          const expectedBest = new Map<string, number[]>();
          const expectedRaw = new Map<
            number,
            { documentId: string; position: number; text: string }
          >();
          for (const row of rows) {
            const seqs = expectedBest.get(row.documentId);
            if (seqs) seqs.push(row.seq);
            else expectedBest.set(row.documentId, [row.seq]);
            expectedRaw.set(row.seq, {
              documentId: row.documentId,
              position: row.position,
              text: row.text,
            });
          }
          const actual = bestPassagesCatalog(db, match, cat, subset, fetchLimit);
          expect(actual.best, `query=${query} limit=${fetchLimit}`).toEqual(expectedBest);
          expect(actual.preloadedRaw, `raw query=${query} limit=${fetchLimit}`).toEqual(
            expectedRaw,
          );
        }
      }
      expect(shouldUseBestPassagesCatalog(cat, subset)).toBe(true);
      const sparseHuge = {
        ...cat,
        totalPassages: 160_000,
        docIndex: new Map([
          ["a", 0],
          ["b", 1],
        ]),
        minSeqOfDoc: Int32Array.from([1, 159_990]),
        maxSeqOfDoc: Int32Array.from([10, 160_000]),
      };
      expect(shouldUseBestPassagesCatalog(sparseHuge, ["a", "b"])).toBe(false);
      const denseHuge = {
        ...cat,
        totalPassages: 160_000,
        docIndex: new Map([
          ["a", 0],
          ["b", 1],
        ]),
        minSeqOfDoc: Int32Array.from([100, 200]),
        maxSeqOfDoc: Int32Array.from([150, 250]),
      };
      expect(shouldUseBestPassagesCatalog(denseHuge, ["a", "b"])).toBe(true);
    } finally {
      db.close();
    }

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Passage Parity",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const searched = JSON.parse(
        resultText(
          await agent.callTool({
            name: "search",
            arguments: { query: "quillon crane" },
          }),
        ),
      ) as Searched;
      expect(searched.passages.length).toBeGreaterThanOrEqual(4);
      expect(searched.passages.some((p) => p.text.includes("412 tonnes"))).toBe(true);
    } finally {
      await agent.close();
    }
  });
});

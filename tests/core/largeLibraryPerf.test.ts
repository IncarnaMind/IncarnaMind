import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { ALL_SHARED_ID, DATABASE_FILE } from "../../src/core";
import { ownSectionUnitLines, unitLinesCache } from "../../src/core/answers/checks/unitLinesAbove";
import { createLanguageScanner } from "../../src/core/documents/languageScan";
import { migrate, openDatabase } from "../../src/core/storage";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { replyingModel } from "../helpers/models";

const tempDirs: string[] = [];

function makeTempDb() {
  const dir = mkdtempSync(join(tmpdir(), "incarnamind-perf-test-"));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, "db.sqlite"));
  migrate(db);
  return db;
}

function paragraph(id: string, text: string): Y.XmlElement {
  const el = new Y.XmlElement("paragraph");
  el.setAttribute("id", id);
  el.insert(0, [new Y.XmlText(text)]);
  return el;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("searchableLanguages scoped cache", () => {
  test("caches exact document sets per stamp, distinguishes same-sized sets, and invalidates on stamp change", () => {
    const db = makeTempDb();
    try {
      const now = "2026-12-27T00:00:00.000Z";
      const insertDoc = (id: string, name: string, hash: string, text: string) => {
        db.run(
          `INSERT INTO documents (id, name, path, kind, size, content_hash, status, processing_version, created_at, updated_at)
           VALUES (?, ?, ?, 'markdown', 100, ?, 'ready', 1, ?, ?)`,
          [id, name, `/tmp/${name}`, hash, now, now],
        );
        db.run(
          `INSERT INTO passages (id, document_id, position, text, window_from, window_to, created_at, updated_at)
           VALUES (?, ?, 0, ?, 0, ?, ?, ?)`,
          [`p-${id}`, id, text, text.length, now, now],
        );
      };
      insertDoc(
        "doc-en-1",
        "a.md",
        "h1",
        "The board reviewed the full-year operating plan and confirmed that annual revenue reached $48.2 million with strong cash generation across all berths.",
      );
      insertDoc(
        "doc-en-2",
        "b.md",
        "h2",
        "The shipping clerks updated the schedule for the northern berth and recorded all cargo manifests and vessel arrivals for the entire quarter.",
      );
      insertDoc(
        "doc-zh-1",
        "c.md",
        "h3",
        "董事会审议了全年经营计划，并确认本年度营业收入达到4820万元，其中海外市场贡献了主要增长。",
      );

      const scanner = createLanguageScanner(db);
      const load = vi.fn((ids: readonly string[]) =>
        ids.map((id) => ({
          id,
          content_hash: id === "doc-en-1" ? "h1" : id === "doc-en-2" ? "h2" : "h3",
        })),
      );

      const first = scanner.searchableLanguages(() => load(["doc-en-1", "doc-en-2"]), "stamp-1", [
        "doc-en-1",
        "doc-en-2",
      ]);
      expect(first).toEqual([{ language: "English", documents: 2 }]);
      expect(load).toHaveBeenCalledTimes(1);

      const cached = scanner.searchableLanguages(
        () => load(["doc-en-2", "doc-en-1", "doc-en-2"]),
        "stamp-1",
        ["doc-en-2", "doc-en-1", "doc-en-2"],
      );
      expect(cached).toEqual([{ language: "English", documents: 2 }]);
      expect(load).toHaveBeenCalledTimes(1);

      const different = scanner.searchableLanguages(
        () => load(["doc-en-1", "doc-zh-1"]),
        "stamp-1",
        ["doc-en-1", "doc-zh-1"],
      );
      expect(different).toHaveLength(2);
      expect(different.map((each) => each.language).sort()).toEqual(["Chinese", "English"]);
      expect(load).toHaveBeenCalledTimes(2);

      const afterStamp = scanner.searchableLanguages(
        () => load(["doc-en-1", "doc-en-2"]),
        "stamp-2",
        ["doc-en-1", "doc-en-2"],
      );
      expect(afterStamp).toEqual([{ language: "English", documents: 2 }]);
      expect(load).toHaveBeenCalledTimes(3);
    } finally {
      db.close();
    }
  });
});

describe("ownSectionUnitLines cached paragraph spans", () => {
  test("matches uncached results byte for byte across multiple sentences in one paragraph", () => {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment("content");
    const s1 = "All figures in this section are in USD millions.";
    const s2 = "Revenue reached 142 in Q1.";
    const s3 = "Operating costs are stated in thousands of euros.";
    const s4 = "Port fees rose to 890 in Q2.";
    const joined = `${s1} ${s2} ${s3} ${s4}`;
    const para = paragraph("p1", joined);
    fragment.push([para]);

    const cache = unitLinesCache();
    const offsets = [
      0,
      s1.length + 1,
      s1.length + 1 + s2.length + 1,
      s1.length + 1 + s2.length + 1 + s3.length + 1,
      joined.length,
    ];
    for (const from of offsets) {
      const cached = ownSectionUnitLines({ element: para, from }, false, cache);
      const fresh = ownSectionUnitLines({ element: para, from }, false, unitLinesCache());
      expect(cached).toEqual(fresh);
    }
    expect(ownSectionUnitLines({ element: para, from: s1.length + 1 }, false, cache)).toEqual([s1]);
    expect(ownSectionUnitLines({ element: para, from: joined.length }, false, cache)).toEqual([
      s1,
      s3,
    ]);
    doc.destroy();
  });
});

describe("agent_activity pruning", () => {
  test("keeps the newest 500 rows in (created_at DESC, rowid DESC) order and soft-deletes exact excess", async () => {
    const fixedNow = new Date("2026-12-27T12:00:00.000Z");
    const fixedIso = fixedNow.toISOString();
    const { core, dataDir } = await startAgentsCore(replyingModel("ok"), {
      now: () => fixedNow,
    });
    try {
      const { pairing, launch } = await core.connectAgent({
        name: "Test Agent",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });
      await core.setAgentsEnabled(true);
      const client = await connectLegacyAgent(launch);
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        db.transaction(() => {
          for (let i = 1; i <= 499; i += 1) {
            db.run(
              `INSERT INTO agent_activity (id, pairing_id, tool, summary, outcome, problem, result_count,
                 document_ids, effects, duration_ms, request_id, created_at, updated_at, write_problem)
               VALUES (?, ?, 'search', ?, 'done', NULL, 1, '[]', '[]', 1, NULL, ?, ?, NULL)`,
              [`seed-${i}`, pairing.id, `seed-${i}`, fixedIso, fixedIso],
            );
          }
        });
      } finally {
        db.close();
      }

      for (let i = 1; i <= 6; i += 1) {
        await client.callTool({ name: "list_minds", arguments: {} });
      }
      await client.close();
      const list = await core.listAgentActivity(pairing.id);
      expect(list).toHaveLength(500);

      const checkDb = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const liveCount = checkDb.get<{ c: number }>(
          "SELECT COUNT(*) AS c FROM agent_activity WHERE pairing_id = ? AND deleted_at IS NULL",
          [pairing.id],
        )?.c;
        const deleted = checkDb.all<{ id: string }>(
          "SELECT id FROM agent_activity WHERE pairing_id = ? AND deleted_at IS NOT NULL ORDER BY rowid ASC",
          [pairing.id],
        );
        expect(liveCount).toBe(500);
        expect(deleted.map((row) => row.id)).toEqual([
          "seed-1",
          "seed-2",
          "seed-3",
          "seed-4",
          "seed-5",
        ]);
      } finally {
        checkDb.close();
      }
    } finally {
      await core.close();
    }
  });
});

describe("scoped searchableLanguages public-interface invalidation", () => {
  test("invalidates cached scoped languages when a real Document in scope changes between two searches", async () => {
    const { core } = await startAgentsCore(replyingModel("ok"));
    try {
      const dir = await createSourceFolder();
      const [enDoc1, enDoc2, outsideDoc] = await addAndProcess(core, [
        await writeSourceFile(
          dir,
          "en-1.md",
          "# Q4 Operating Memo\n\nThe board reviewed the full-year operating plan and confirmed annual revenue reached $48.2 million.",
        ),
        await writeSourceFile(
          dir,
          "en-2.md",
          "# Harbour Logistics\n\nThe shipping clerks updated the schedule for the northern berth and recorded all cargo manifests.",
        ),
        await writeSourceFile(
          dir,
          "outside.md",
          "# Outside Note\n\nLes employés des services sont dans les bureaux pour les projets qui sont en cours dans cette ville.",
        ),
      ]);
      if (!enDoc1 || !enDoc2 || !outsideDoc) throw new Error("Expected three Documents");
      const scopedFolder = await core.createLibraryGroup({ name: "Scoped", description: "" });
      const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
      await core.assignDocumentGroup(enDoc1.id, scopedFolder.id);
      await core.assignDocumentGroup(enDoc2.id, scopedFolder.id);
      await core.assignDocumentGroup(outsideDoc.id, otherFolder.id);

      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Scoped Agent",
        client: "claude-code",
        folderIds: [scopedFolder.id],
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const first = JSON.parse(
          resultText(
            await agent.callTool({ name: "search", arguments: { query: "annual revenue" } }),
          ),
        ) as { languages?: string };
        expect(first.languages).toBeUndefined();

        // Rewrite a real Document in the agent's scoped Folder to Chinese and reconcile.
        await writeSourceFile(
          dir,
          "en-1.md",
          "# 第四季度经营备忘录\n\n董事会审议了全年经营计划，并确认本年度营业收入达到4820万元，其中海外市场贡献了主要增长。",
        );
        await core.reconcileDocuments();
        await waitForDocuments(core, (docs) => {
          const updated = docs.find((d) => d.id === enDoc1.id);
          expect(updated?.status).toBe("ready");
          expect(updated?.contentHash).not.toBe(enDoc1.contentHash);
        });

        const second = JSON.parse(
          resultText(
            await agent.callTool({ name: "search", arguments: { query: "annual revenue" } }),
          ),
        ) as { languages?: string };
        expect(second.languages).toBe("Chinese (1) and English (1)");
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });
});

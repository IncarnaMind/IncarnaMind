/**
 * Cross-language search for outside agents (#3989): `search` tells the agent which languages the
 * Documents in scope are written in when scope includes another language than the query's, without
 * leaking unshared Folders, and prompts searching in those languages when a query finds nothing good.
 */
import { describe, expect, it } from "vitest";
import { ALL_SHARED_ID } from "../../src/core/api";
import { createLanguageScanner } from "../../src/core/documents/languageScan";
import { type Database, migrate, openDatabase } from "../../src/core/storage";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import {
  addAndProcess,
  createSourceFolder,
  linkWithoutFolderAndProcess,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { replyingModel } from "../helpers/models";

interface Searched {
  passages: { document: string; text: string }[];
  matched?: { passages: number; documents: number };
  unmatched?: string[];
  languages?: string;
  note?: string;
}

const EN_REVENUE = [
  "# Q4 Operating Memo",
  "",
  "The board reviewed the full-year operating plan and confirmed that annual revenue reached $48.2 million with strong cash generation.",
].join("\n");

const EN_LOGISTICS = [
  "# Harbour Logistics",
  "",
  "The shipping clerks updated the schedule for the northern berth and recorded all cargo manifests for the quarter.",
].join("\n");

const ZH_REVENUE = [
  "# 第四季度经营备忘录",
  "",
  "董事会审议了全年经营计划，并确认本年度营业收入达到4820万元，其中海外市场贡献了主要增长。",
].join("\n");

const ZH_POLICY = [
  "# 差旅报销办法",
  "",
  "员工出差住宿标准按照城市级别执行，审批通过后十个工作日内完成财务打款。",
].join("\n");

const FR_NOTE = [
  "# Note sur le projet",
  "",
  "Les employés des services sont dans les bureaux pour les projets qui sont en cours dans cette ville avec des équipes.",
].join("\n");

async function setupLibrary(
  sharedFiles: Record<string, string>,
  unsharedFiles: Record<string, string> = {},
) {
  const { core } = await startAgentsCore(replyingModel());
  const sharedDir = await createSourceFolder();
  for (const [name, content] of Object.entries(sharedFiles)) {
    await writeSourceFile(sharedDir, name, content);
  }
  const sharedDocs = await linkWithoutFolderAndProcess(core, sharedDir);
  const sharedFolder = await core.createLibraryGroup({ name: "Shared", description: "" });
  for (const doc of sharedDocs) await core.assignDocumentGroup(doc.id, sharedFolder.id);

  if (Object.keys(unsharedFiles).length > 0) {
    const privateDir = await createSourceFolder();
    for (const [name, content] of Object.entries(unsharedFiles)) {
      await writeSourceFile(privateDir, name, content);
    }
    const privateDocs = await linkWithoutFolderAndProcess(core, privateDir);
    const privateFolder = await core.createLibraryGroup({ name: "Private", description: "" });
    for (const doc of privateDocs) await core.assignDocumentGroup(doc.id, privateFolder.id);
  }

  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [sharedFolder.id],
  });
  const agent = await connectLegacyAgent(launch);
  return { core, agent, sharedFolder };
}

async function search(
  agent: Awaited<ReturnType<typeof connectLegacyAgent>>,
  query: string,
): Promise<Searched> {
  const response = await agent.callTool({ name: "search", arguments: { query } });
  expect(response.isError).not.toBe(true);
  return JSON.parse(resultText(response)) as Searched;
}

describe("outside-agent cross-language search hints (#3989)", () => {
  it("tells an English query when scope is Chinese and lets a translated follow-up find the Passage", async () => {
    const { agent } = await setupLibrary({ "经营备忘录.md": ZH_REVENUE });

    const first = await search(agent, "annual revenue");
    expect(first.passages).toHaveLength(0);
    expect(first.languages).toBe("Chinese");
    expect(first.note).toContain("Chinese");

    const second = await search(agent, "营业收入");
    expect(second.passages.length).toBeGreaterThan(0);
    expect(second.passages[0]?.text).toContain("4820万元");
    expect(second.languages).toBeUndefined();
    expect(second.note).toBeUndefined();
  });

  it("tells a Chinese query when scope is English and lets a translated follow-up find the Passage", async () => {
    const { agent } = await setupLibrary({ "Operating Memo.md": EN_REVENUE });

    const first = await search(agent, "全年营业收入");
    expect(first.passages).toHaveLength(0);
    expect(first.languages).toBe("English");
    expect(first.note).toContain("English");

    const second = await search(agent, "annual revenue");
    expect(second.passages.length).toBeGreaterThan(0);
    expect(second.passages[0]?.text).toContain("$48.2 million");
    expect(second.languages).toBeUndefined();
    expect(second.note).toBeUndefined();
  });

  it("names all languages in a bilingual scope even when the first language matches, and localizes the note", async () => {
    const { core, agent } = await setupLibrary({
      "Operating Memo.md": EN_REVENUE,
      "Harbour Logistics.md": EN_LOGISTICS,
      "差旅报销.md": ZH_POLICY,
    });

    const hit = await search(agent, "shipping clerks");
    expect(hit.passages.length).toBeGreaterThan(0);
    expect(hit.languages).toBe("English (2) and Chinese (1)");
    expect(hit.note).toBeUndefined();

    const miss = await search(agent, "travel reimbursement policy");
    expect(miss.languages).toBe("English (2) and Chinese (1)");
    expect(miss.note).toContain("English (2) and Chinese (1)");

    await core.updateSettings({ user: { language: "zh-CN" } });
    const zhNote = await search(agent, "travel reimbursement policy");
    expect(zhNote.languages).toBe("English（2）和 Chinese（1）");
    expect(zhNote.note).toContain("搜索范围内的文档包含 English（2）和 Chinese（1）。");
    expect(zhNote.note).not.toContain(" and ");
  });

  it("joins three languages with the Chinese list helper and without English 'and'", async () => {
    const { core, agent } = await setupLibrary({
      "Operating Memo.md": EN_REVENUE,
      "Harbour Logistics.md": EN_LOGISTICS,
      "差旅报销.md": ZH_POLICY,
      "projet.md": FR_NOTE,
    });

    await core.updateSettings({ user: { language: "zh-CN" } });
    const zh = await search(agent, "unmatched query");
    expect(zh.languages).toBe("English（2）、Chinese（1）和 French（1）");
    expect(zh.note).toContain("搜索范围内的文档包含 English（2）、Chinese（1）和 French（1）。");
    expect(zh.note).not.toContain(" and ");
  });

  it("never treats queries with no letters as another language while keeping acronym and CJK-name hints", async () => {
    const zhOnly = await setupLibrary({
      "季度报告.md":
        "# 季度报告\n\n公司通过了 ISO 27001 认证，OKR 目标已于 2025-03-01 确认，营业收入达到 4820 万元。",
    });
    const zhDateHit = await search(zhOnly.agent, "2025-03-01");
    expect(zhDateHit.passages.length).toBeGreaterThan(0);
    expect(zhDateHit.languages).toBeUndefined();
    expect(zhDateHit.note).toBeUndefined();

    const zhNumberMiss = await search(zhOnly.agent, "9999-12-31");
    expect(zhNumberMiss.languages).toBeUndefined();
    expect(zhNumberMiss.note ?? "").not.toContain("Chinese");

    const zhAcronym = await search(zhOnly.agent, "ISO 27001");
    expect(zhAcronym.languages).toBe("Chinese");
    const zhOkr = await search(zhOnly.agent, "OKR");
    expect(zhOkr.languages).toBe("Chinese");

    const enOnly = await setupLibrary({
      "Quarterly Report.md":
        "# Quarterly Report\n\nThe board confirmed the plan on 2025-03-01 with revenue of 4820 thousand and met with 王小明.",
    });
    const enDateHit = await search(enOnly.agent, "2025-03-01");
    expect(enDateHit.passages.length).toBeGreaterThan(0);
    expect(enDateHit.languages).toBeUndefined();
    expect(enDateHit.note).toBeUndefined();

    const enNumberMiss = await search(enOnly.agent, "9999-12-31");
    expect(enNumberMiss.languages).toBeUndefined();
    expect(enNumberMiss.note ?? "").not.toContain("English");

    const enCjkName = await search(enOnly.agent, "王小明");
    expect(enCjkName.languages).toBe("English");
  });

  it("never mentions languages of Documents in Folders outside the agent's scope", async () => {
    const { agent } = await setupLibrary(
      { "Operating Memo.md": EN_REVENUE },
      { "经营备忘录.md": ZH_REVENUE, "差旅报销.md": ZH_POLICY },
    );

    const hit = await search(agent, "annual revenue");
    expect(hit.passages.length).toBeGreaterThan(0);
    expect(hit.languages).toBeUndefined();

    const miss = await search(agent, "reimbursement");
    expect(miss.languages).toBeUndefined();
    expect(miss.note).toContain("reimbursement");
    expect(miss.note).not.toContain("Chinese");
  });

  it("reports languages in all-open (shareAll) mode too", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const dir = await createSourceFolder();
    await writeSourceFile(dir, "Operating Memo.md", EN_REVENUE);
    await writeSourceFile(dir, "差旅报销.md", ZH_POLICY);
    await linkWithoutFolderAndProcess(core, dir);

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const agent = await connectLegacyAgent(launch);

    const miss = await search(agent, "travel reimbursement");
    expect(miss.languages).toBe("Chinese (1) and English (1)");
    expect(miss.note).toContain("Chinese (1) and English (1)");
    await agent.close();
  });

  it("batches language detection cleanly when more than 20 Documents are uncached", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 15; i += 1) {
      files[`english-${i + 1}.md`] = `${EN_LOGISTICS} Record number ${i + 1}.`;
    }
    for (let i = 0; i < 10; i += 1) {
      files[`chinese-${i + 1}.md`] = `${ZH_POLICY} 编号第${i + 1}条。`;
    }
    const { agent } = await setupLibrary(files);

    const result = await search(agent, "shipping clerks");
    expect(result.languages).toBe("English (15) and Chinese (10)");
  });

  it("refreshes cached languages when a scoped Document is rewritten in place or moved out of scope", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const dir = await createSourceFolder();
    const enPath1 = await writeSourceFile(dir, "memo-1.md", EN_REVENUE);
    const enPath2 = await writeSourceFile(dir, "memo-2.md", EN_LOGISTICS);
    const zhPath = await writeSourceFile(dir, "policy.md", ZH_POLICY);
    const [enDoc1, enDoc2, zhDoc] = await addAndProcess(core, [enPath1, enPath2, zhPath]);
    if (!enDoc1 || !enDoc2 || !zhDoc) throw new Error("Expected three Documents");

    const shared = await core.createLibraryGroup({ name: "Shared", description: "" });
    const priv = await core.createLibraryGroup({ name: "Private", description: "" });
    await core.assignDocumentGroup(enDoc1.id, shared.id);
    await core.assignDocumentGroup(enDoc2.id, shared.id);
    await core.assignDocumentGroup(zhDoc.id, shared.id);

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [shared.id],
    });
    const agent = await connectLegacyAgent(launch);

    expect((await search(agent, "kryptonite")).languages).toBe("English (2) and Chinese (1)");

    await writeSourceFile(dir, "memo-1.md", ZH_REVENUE);
    await core.reconcileDocuments();
    await waitForDocuments(core, (docs) => {
      const updated = docs.find((d) => d.id === enDoc1.id);
      expect(updated?.status).toBe("ready");
      expect(updated?.contentHash).not.toBe(enDoc1.contentHash);
    });
    expect((await search(agent, "kryptonite")).languages).toBe("Chinese (2) and English (1)");

    await core.assignDocumentGroup(enDoc2.id, priv.id);
    expect((await search(agent, "kryptonite")).languages).toBe("Chinese");

    const zhHash = (await core.listDocuments()).find((d) => d.id === enDoc1.id)?.contentHash;
    await writeSourceFile(dir, "memo-1.md", EN_REVENUE);
    await core.reconcileDocuments();
    await waitForDocuments(core, (docs) => {
      const updated = docs.find((d) => d.id === enDoc1.id);
      expect(updated?.status).toBe("ready");
      expect(updated?.contentHash).not.toBe(zhHash);
    });
    expect((await search(agent, "kryptonite")).languages).toBe("Chinese (1) and English (1)");
  });

  it("invalidates the all-open cache when Documents are added, deleted, or rewritten", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const dir = await createSourceFolder();
    const [enDoc1] = await addAndProcess(core, [
      await writeSourceFile(dir, "en-1.md", EN_REVENUE),
      await writeSourceFile(dir, "en-2.md", EN_LOGISTICS),
    ]);
    if (!enDoc1) throw new Error("Expected enDoc1");

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const agent = await connectLegacyAgent(launch);

    expect((await search(agent, "annual revenue")).languages).toBeUndefined();

    const [zhDoc] = await addAndProcess(core, [await writeSourceFile(dir, "zh-1.md", ZH_POLICY)]);
    if (!zhDoc) throw new Error("Expected zhDoc");
    expect((await search(agent, "annual revenue")).languages).toBe("English (2) and Chinese (1)");

    await core.deleteDocument(zhDoc.id);
    expect((await search(agent, "annual revenue")).languages).toBeUndefined();

    await writeSourceFile(dir, "en-1.md", ZH_REVENUE);
    await core.reconcileDocuments();
    await waitForDocuments(core, (docs) => {
      const updated = docs.find((d) => d.id === enDoc1.id);
      expect(updated?.status).toBe("ready");
      expect(updated?.contentHash).not.toBe(enDoc1.contentHash);
    });
    expect((await search(agent, "shipping clerks")).languages).toBe("Chinese (1) and English (1)");
  });

  it("warms more than 20 uncached Documents in one scoped batch query without reading other Documents", () => {
    const raw = openDatabase(":memory:");
    migrate(raw);
    const now = "2026-12-13T00:00:00.000Z";
    const rows: { id: string; content_hash: string }[] = [];
    for (let i = 0; i < 60; i += 1) {
      const id = `doc-${String(i).padStart(3, "0")}`;
      const hash = `hash-${i}`;
      rows.push({ id, content_hash: hash });
      raw.run(
        `INSERT INTO documents (id, content_hash, name, kind, size, status, created_at, updated_at)
         VALUES (?, ?, ?, 'markdown', 100, 'ready', ?, ?)`,
        [id, hash, `${id}.md`, now, now],
      );
      const text = i < 30 ? EN_LOGISTICS : ZH_POLICY;
      for (let pos = 0; pos < 5; pos += 1) {
        raw.run(
          `INSERT INTO passages (id, document_id, position, window_from, window_to, text, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [`${id}-p${pos}`, id, BigInt(pos), BigInt(pos), BigInt(pos), text, now, now],
        );
      }
    }

    let passageQueries = 0;
    const seenDocIds = new Set<string>();
    const spiedDb: Database = {
      ...raw,
      all<T>(sql: string, params?: Parameters<Database["all"]>[1]): T[] {
        const result = raw.all<T>(sql, params);
        if (sql.includes("FROM passages")) {
          passageQueries += 1;
          for (const row of result as { document_id?: string }[]) {
            if (typeof row.document_id === "string") seenDocIds.add(row.document_id);
          }
        }
        return result;
      },
    };

    try {
      const scanner = createLanguageScanner(spiedDb);
      const subset25 = [...rows.slice(0, 15), ...rows.slice(30, 40)];
      const wantedIds = new Set(subset25.map((r) => r.id));

      const first = scanner.searchableLanguages(() => subset25, null);
      expect(first).toEqual([
        { language: "English", documents: 15 },
        { language: "Chinese", documents: 10 },
      ]);
      expect(passageQueries).toBe(1);
      expect([...seenDocIds].every((id) => wantedIds.has(id))).toBe(true);
      expect(seenDocIds.size).toBe(25);

      passageQueries = 0;
      expect(scanner.searchableLanguages(() => subset25, null)).toEqual(first);
      expect(passageQueries).toBe(0);
    } finally {
      raw.close();
    }
  });
});

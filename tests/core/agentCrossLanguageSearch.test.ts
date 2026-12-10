/**
 * Cross-language search for outside agents (#3989): `search` tells the agent which languages the
 * Documents in scope are written in when scope includes another language than the query's, without
 * leaking unshared Folders, and prompts searching in those languages when a query finds nothing good.
 */
import { describe, expect, it } from "vitest";
import { ALL_SHARED_ID } from "../../src/core/api";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import {
  createSourceFolder,
  linkWithoutFolderAndProcess,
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
    expect(zhNote.languages).toBe("English (2) and Chinese (1)");
    expect(zhNote.note).toContain("搜索范围内的文档包含 English (2) and Chinese (1)");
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
});

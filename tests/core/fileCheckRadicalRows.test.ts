/**
 * A browser's PDF writes some Chinese characters as radicals, which Unicode calls symbols, not
 * letters: a table's row labelled only with them ("⼈⼯") is still checked (#4972).
 */
import { beforeAll, expect, test } from "vitest";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { called, type Given, mindIdOf, runner } from "../helpers/ownRunShared";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

test("a row labelled with radicals is checked like the rows beside it", async () => {
  const rows = [
    ["加工与包装", "2,650"],
    ["⼈⼯", "3,100"],
  ];
  const table = [
    "| 项目 | 预算 |",
    "| --- | --- |",
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ];
  const asked: string[] = [];
  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let drawn = (await called(agent, "check_mind_yourself", { mindId })).given as Given;
    while (drawn.task && drawn.sentences?.length) {
      asked.push(...drawn.sentences.map(({ text }) => text));
      const results = drawn.sentences.map(({ n }) => ({ n, verdict: "nothing to check" }));
      drawn = (await called(agent, "report_check", { mindId, task: drawn.task, results })).given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const sources = await createSourceFolder();
  const added = await addAndProcess(core, [
    await writeSourceFile(sources, "决算.md", "人工支出为3,160万元。\n"),
    await writeSourceFile(sources, "年度报告.md", `# 收支情况\n\n${table.join("\n")}\n`),
  ]);
  const folder = await core.createLibraryGroup({ name: "报告", description: "" });
  for (const { id } of added) await core.assignDocumentGroup(id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const ends: unknown[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const report = added.at(-1);
  if (!report) throw new Error("No report was added");
  await core.checkItem({ item: { kind: "file", documentId: report.id } });
  await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
  for (const [, figure] of rows)
    expect(asked.some((text) => text.includes(String(figure)))).toBe(true);
}, 60_000);

import { writeFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import { called, type Given, mindIdOf, runner } from "../helpers/ownRunShared";

const FILES = resolve("walk/named-sources/files");
const OUT = resolve("../out/named");
beforeAll(async () => { await buildAgentShim(); }, 120_000);
const RUNS: [string, string, string[], "en" | "zh-CN"][] = [
  ["A", "Literature review draft", ["papers"], "en"],
  ["B", "Background report", ["papers"], "en"],
  ["C", "第二章 文献综述", ["文献", "papers"], "zh-CN"],
  ["D", "Short note on Chinese trials", ["文献"], "en"],
];
test.each(RUNS.filter(([id]) => (process.env.RUN ?? "ABCD").includes(id)))("pages %s %s", async (id, draft, folders, language) => {
  const pages: Given[] = [];
  const { adapter: ownAi, runs } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let given = (await called(agent, "check_mind_yourself", { mindId })).given;
    while (given.task && given.sentences?.length) {
      pages.push(given);
      const refs = (given as { references?: { b: number }[] }).references;
      const call = await called(agent, "report_check", { mindId, task: given.task, results: given.sentences.map((s) => ({ n: s.n, verdict: "own view" })), ...(refs && { references: refs.map((r) => r.b) }) });
      if (call.refused) { writeFileSync(join(OUT, `${id}.refused.txt`), call.text); break; }
      given = call.given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  await core.updateSettings({ user: { language } } as never);
  const paths = [...folders.flatMap((f) => readdirSync(join(FILES, f)).sort().map((n) => join(FILES, f, n))), join(FILES, "drafts", `${draft}.docx`)];
  const added = await addAndProcess(core, paths);
  const folder = await core.createLibraryGroup({ name: "Thesis", description: "" });
  for (const d of added) await core.assignDocumentGroup(d.id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({ name: "Claude Code", client: "claude-code", folderIds: [folder.id], propose: true });
  const records = [];
  for (const d of added) records.push({ file: d.name ?? (d as { title?: string }).title, ref: await (core as never as { getReference(id: string): Promise<unknown> }).getReference?.(d.id) });
  const report = added.at(-1);
  if (!report) throw new Error("no report");
  const ends: unknown[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const start = await core.checkItem({ item: { kind: "file", documentId: report.id } } as never);
  await expect.poll(() => ends.length, { timeout: 90_000 }).toBeGreaterThan(0);
  const client = await connectToFileCheck(core, report.id);
  await client.settled();
  const marks = claimSpans(readMind(client), null).map((s) => [s.sentence.text, s.check.state]);
  writeFileSync(join(OUT, `${id}.json`), JSON.stringify({ start, ends, records, pages, marks, prompt: runs[0]?.prompt }, null, 1));
}, 180_000);

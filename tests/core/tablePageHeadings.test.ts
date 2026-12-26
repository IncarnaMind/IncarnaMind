import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, expect, test } from "vitest";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, writeMind } from "../helpers/minds";
import { called, mindIdOf, runner } from "../helpers/ownRunShared";

beforeAll(async () => {
  await buildAgentShim();
}, 60000);
const cell = (type: "tableHeader" | "tableCell", text: string): JSONContent => ({
  type,
  attrs: { colspan: 1, rowspan: 1 },
  content: [{ type: "paragraph", attrs: { id: randomUUID() }, content: [{ type: "text", text }] }],
});
const row = (type: "tableHeader" | "tableCell", ...items: string[]): JSONContent => ({
  type: "tableRow",
  content: items.map((item) => cell(type, item)),
});
const table = (label: string, title: string, count: number, zh: boolean): JSONContent[] => [
  heading(2, title),
  {
    type: "table",
    attrs: { id: randomUUID() },
    content: [
      row("tableHeader", zh ? "项目" : "Item", zh ? "金额" : "Amount"),
      ...Array.from({ length: count }, (_, i) =>
        row("tableCell", `${label}${i + 1}`, `${111 + i}`),
      ),
    ],
  },
];

test("captures the pages of single, split and mixed tables", async () => {
  const output = process.env.TABLE_PAGE_OUTPUT;
  const names = new Map<string, string>();
  const written = new Map<string, number>();
  const allPages = new Map<
    string,
    {
      sentences?: { n: number; text: string; frame?: number; heading?: string; headers?: string }[];
      frames?: { id: number; heading?: string; headers?: string }[];
    }[]
  >();
  const runNumbers = new Map<string, number>();
  const phase = process.env.TABLE_PAGE_PHASE ?? "before";
  const run = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    const name = names.get(mindId);
    if (!name) throw new Error("Unknown Note");
    const runNumber = (runNumbers.get(name) ?? 0) + 1;
    runNumbers.set(name, runNumber);
    let call = await called(agent, "check_mind_yourself", { mindId });
    let index = 0;
    while (call.given.task && call.given.sentences?.length && index < 12) {
      index++;
      if (output) {
        writeFileSync(join(output, `${phase}-${name}-run${runNumber}-page${index}.txt`), call.text);
        writeFileSync(
          join(output, `${phase}-${name}-run${runNumber}-page${index}.json`),
          JSON.stringify(call.given, null, 2),
        );
      }
      const pages = allPages.get(name) ?? [];
      pages.push(call.given);
      allPages.set(name, pages);
      const results = call.given.sentences.map(({ n }) => ({ n, verdict: "not found" }));
      call = await called(agent, "report_check", { mindId, task: call.given.task, results });
    }
    written.set(name, index);
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: run.adapter },
    { modelSetUp: false },
  );
  try {
    const sources = await createSourceFolder();
    const docs = await addAndProcess(core, [
      await writeSourceFile(sources, "Evidence.txt", "Reports list amounts for each region.\n"),
    ]);
    const folder = await core.createLibraryGroup({ name: "Evidence", description: "" });
    for (const doc of docs) await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    for (const lang of ["en", "zh-CN"] as const) {
      await core.updateSettings({ user: { language: lang } });
      const zh = lang === "zh-CN";
      const scenarios: Record<string, JSONContent[]> = {
        single: table(zh ? "北" : "North", zh ? "收入表" : "Revenue", 1, zh),
        split: table(zh ? "区" : "Region", zh ? "收入表" : "Revenue", 5, zh),
        mixed: [
          note(zh ? "报告涵盖四个地区。" : "The report covers four regions."),
          note(zh ? "数据覆盖最近一年。" : "The figures cover the latest year."),
          note(zh ? "结果经过内部复核。" : "The results passed internal review."),
          ...table(zh ? "甲" : "North", zh ? "收入表" : "Revenue", 1, zh),
          ...table(zh ? "乙" : "South", zh ? "利润表" : "Profit", 1, zh),
          ...table(zh ? "丙" : "East", zh ? "成本表" : "Costs", 1, zh),
          ...table(zh ? "丁" : "West", zh ? "资产表" : "Assets", 1, zh),
        ],
      };
      for (const [name, blocks] of Object.entries(scenarios)) {
        const mind = await core.createMind({ title: `${lang} ${name}`, folderId: folder.id });
        const client = await connectToMind(core, mind.id);
        writeMind(client, blocks);
        await client.settled();
        const key = `${lang}-${name}`;
        names.set(mind.id, key);
        expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
        await expect.poll(() => written.has(key), { timeout: 30000 }).toBe(true);
        expect(written.get(key)).toBeGreaterThan(0);
      }
    }
    for (const lang of ["en", "zh-CN"] as const) {
      for (const kind of ["single", "split"]) {
        for (const page of allPages.get(`${lang}-${kind}`) ?? [])
          for (const sentence of page.sentences ?? []) expect(sentence.heading).toBeUndefined();
      }
      const mixed = (allPages.get(`${lang}-mixed`) ?? []).find(
        (page) =>
          new Set((page.sentences ?? []).flatMap((s) => (s.heading ? [s.heading] : []))).size === 4,
      );
      expect(mixed, `four tables on one ${lang} page`).toBeDefined();
      const headings = (mixed?.sentences ?? []).filter((sentence) => sentence.heading);
      expect(headings.map((sentence) => sentence.heading)).toEqual(
        lang === "en"
          ? ["Revenue", "Profit", "Costs", "Assets"]
          : ["收入表", "利润表", "成本表", "资产表"],
      );
      for (const sentence of headings) expect(sentence.headers).toContain("|");
      const frames = (mixed?.frames ?? []).map((frame) => {
        const first = headings.find((sentence) => sentence.frame === frame.id);
        return {
          ...frame,
          ...(first?.heading && { heading: first.heading }),
          ...(first?.headers && { headers: first.headers }),
        };
      });
      const sentences = (mixed?.sentences ?? []).map(
        ({ heading, headers, ...sentence }) => sentence,
      );
      expect(JSON.stringify({ frames, sentences }).length).toBe(
        JSON.stringify({ frames: mixed?.frames, sentences: mixed?.sentences }).length,
      );
    }
  } finally {
    core.close();
  }
}, 120000);

test("the AI's own app also gets each mixed table's heading beside its first row", async () => {
  const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
  try {
    const folder = await core.createLibraryGroup({ name: "Evidence", description: "" });
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Evidence.txt", "Reports list amounts for every region."),
    ]);
    if (!doc) throw new Error("No Document");
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      for (const lang of ["en", "zh-CN"] as const) {
        await core.updateSettings({ user: { language: lang } });
        const zh = lang === "zh-CN";
        const blocks = [
          ...table(zh ? "甲" : "North", zh ? "收入表" : "Revenue", 1, zh),
          ...table(zh ? "乙" : "South", zh ? "利润表" : "Profit", 1, zh),
          ...table(zh ? "丙" : "East", zh ? "成本表" : "Costs", 1, zh),
          ...table(zh ? "丁" : "West", zh ? "资产表" : "Assets", 1, zh),
        ];
        const mind = await core.createMind({ title: `${lang} direct`, folderId: folder.id });
        const client = await connectToMind(core, mind.id);
        writeMind(client, blocks);
        await client.settled();
        await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });
        const call = await called(agent, "check_mind_yourself", { mindId: mind.id });
        expect(call.refused, call.text).toBe(false);
        const given = call.given as unknown as {
          sentences?: { n: number; frame?: number; heading?: string; headers?: string }[];
          frames?: { id: number; heading?: string; headers?: string }[];
        };
        const headings = (given.sentences ?? []).filter((sentence) => sentence.heading);
        expect(headings.map((sentence) => sentence.heading)).toEqual(
          lang === "en"
            ? ["Revenue", "Profit", "Costs", "Assets"]
            : ["收入表", "利润表", "成本表", "资产表"],
        );
        for (const sentence of headings) expect(sentence.headers).toContain("|");
      }
    } finally {
      await agent.close();
    }
  } finally {
    core.close();
  }
}, 60000);

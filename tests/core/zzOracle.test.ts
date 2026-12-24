import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import { called, type Given, mindIdOf, runner } from "../helpers/ownRunShared";
import { normaliseText } from "../../src/shared/text";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { at, FACTS, type Lang, reportLine } from "../helpers/zzOtherLanguage";
import { unzip } from "../helpers/docx";

const OUT = "/tmp/olw/files";
const names = (lang: Lang) => lang === "en" ? ["Harwick annual report 2026.pdf", "Segment figures.xlsx", "Supply agreement.docx"] : ["哈威克2026年年度报告.pdf", "分部数据.xlsx", "供货协议.docx"];
const reportName = (lang: Lang) => lang === "en" ? "Report on Harwick.docx" : "哈威克分析报告.docx";
const flat = (t: string) => normaliseText(t.replace(/\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]\s]+\]/g, "")).replace(/[\s,]+/g, "");
/** The handle before the sentence that holds the key. */
const handleOf = (text: string, key: string) => {
  const parts = text.split(/(?=\[:\d+\.\d+[a-z]{2}\])/);
  for (const part of parts) if (flat(part).includes(key)) return part.match(/^\[:\d+\.\d+[a-z]{2}\]/)?.[0] ?? null;
  return null;
};
beforeAll(async () => { await buildAgentShim(); }, 120_000);
const TABLE: Record<string, string> = { Revenue: "revenue", 营业收入: "revenue", "Operating margin": "opmargin", 营业利润率: "opmargin", "Effective tax rate": "tax", 实际税率: "tax", "Net debt": "netdebt", 净负债: "netdebt", Payment: "payment", 付款期限: "payment", Notice: "notice", 终止通知期: "notice", "Smallest yearly order": "minimum", 年度最低订购量: "minimum", Law: "law", 适用法律: "law", "Marine pumps": "marine", 船用泵: "marine", "Industrial valves": "valves", 工业阀门: "valves", "Water treatment": "water", 水处理: "water", "Service and spares": "service", 服务与备件: "service" };

test.each([["en", "zh"], ["zh", "en"]] as [Lang, Lang][])("sources %s, report %s", async (src, rep) => {
  const log = (x: unknown) => appendFileSync(`/tmp/olw/oracle-${src}-${rep}.txt`, `${typeof x === "string" ? x : JSON.stringify(x, null, 1)}\n`);
  writeFileSync(`/tmp/olw/oracle-${src}-${rep}.txt`, "");
  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let given: Given = (await called(agent, "check_mind_yourself", { mindId })).given;
    let first = true;
    while (given.task && given.sentences?.length) {
      if (/Documents are in/.test(given.how ?? "")) log(`TOLD ${given.how?.match(/The Documents are in[^,]*/)?.[0]}`);
      if (first) log({ how: given.how?.slice(0, 300), first: given.sentences.slice(0, 2), frames: (given as { frames?: unknown }).frames });
      first = false;
      const texts = new Map((given.passages ?? []).map((p) => [p.ref, p.text]));
      const results = [];
      for (const s of given.sentences) {
        const row = Object.entries(TABLE).find(([label]) => s.text.startsWith(label) || (s as { row?: string }).row?.startsWith(label));
        const fact = FACTS.find((each) => s.text.includes(reportLine(each, rep))) ?? (row ? FACTS.find((each) => each.id === row[1]) : undefined);
        if (!fact) { log(`OWN VIEW: ${s.text}`); results.push({ n: s.n, verdict: "own view" }); continue; }
        if (fact.doc === "none") { results.push({ n: s.n, verdict: "not found", explanation: rep === "zh" ? "这些文档都没有提到这件事。" : "None of the Documents says this." }); continue; }
        const key = flat(at(fact.key, src));
        let cite = (s.passages ?? []).map((ref) => handleOf(texts.get(ref) ?? "", key)).find(Boolean);
        if (!cite) {
          const found = (await called(agent, "search", { query: at(fact.q, src), cited: true })).given;
          cite = (found.passages ?? []).map((p) => handleOf(p.text, key)).find(Boolean);
        }
        if (fact.id === "units") log(`UNITS cite=${cite} refs=${JSON.stringify(s.passages)}\n${[...texts].filter(([, t]) => t.includes("3.2 million")).map(([r, t]) => `${r}: ${t}`).join("\n====\n")}`);
        const bad = row ? /瑞典|Sweden|27\.640|2,?764/.test(s.text) : fact.bad !== undefined;
        results.push(bad
          ? { n: s.n, verdict: "contradicted", cites: [cite], explanation: rep === "zh" ? `来源写的是“${at(fact.key, src)}”。` : `The source says “${at(fact.key, src)}”.`, ...(row ? {} : { change: { replace: s.text, with: at(fact.rep, rep) } }) }
          : { n: s.n, verdict: "supported", cites: [cite] });
      }
      const reported = await called(agent, "report_check", { mindId, task: given.task, results });
      if (reported.refused || reported.given.unconfirmed?.length || reported.given.unreported?.length) log({ refused: reported.refused, text: reported.text.slice(0, 1500) });
      given = reported.given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  await core.updateSettings({ user: { language: rep === "zh" ? "zh-CN" : "en" } } as never);
  const added = await addAndProcess(core, [...names(src).map((name) => join(OUT, src, name)), join(OUT, rep, reportName(rep))]);
  const folder = await core.createLibraryGroup({ name: "Harwick", description: "" });
  for (const { id } of added.slice(0, 3)) await core.assignDocumentGroup(id, folder.id);
  const report = added[3];
  if (!report) throw new Error("no report");
  if (process.env.OL_FOLDER) await core.assignDocumentGroup(report.id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({ name: "Claude Code", client: "claude-code", folderIds: [folder.id], propose: true });
  const ends: unknown[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const start = await core.checkItem({ item: { kind: "file", documentId: report.id } } as never);
  log({ start });
  await expect.poll(() => ends.length, { timeout: 40_000 }).toBeGreaterThan(0);
  log({ ends });
  const client = await connectToFileCheck(core, report.id);
  await client.settled();
  for (const span of claimSpans(readMind(client), null)) {
    const c = span.check as unknown as Record<string, unknown>;
    log(`${String(c.state).padEnd(13)} ${span.sentence.text}\n      ${JSON.stringify({ e: c.explanation ?? c.reason ?? c.says, ch: c.change, q: (c.parts as { evidence: { quote: string; location?: unknown }[] }[] | undefined)?.[0]?.evidence?.map((e) => [e.quote, e.location]) })}`);
  }
  log({ keys: Object.keys(claimSpans(readMind(client), null)[0]?.check ?? {}) });
  const targetId = (start as { targetId?: string }).targetId;
  if (targetId) {
    const out = await core.exportMind(targetId, { format: "docx", commentFailedChecks: true });
    writeFileSync(`/tmp/olw/checked-${src}-${rep}.docx`, out.data);
    log((unzip(out.data).get("word/comments.xml")?.toString("utf8") ?? "none").replace(/<w:p[ >]/g, "\n$&").replace(/<[^>]+>/g, ""));
  }
}, 200_000);

import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { chromium } from "@playwright/test";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess } from "../helpers/documents";
import { cp } from "node:fs/promises";
import { BUILT_IN_EMBEDDING_MODEL } from "../../src/core";
import { createOnnxEmbedder } from "../../src/core/embedding/onnx";
import { createTempDataFolder } from "../helpers/core";
import { turnOnEmbeddings } from "../helpers/embedding";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { called, type Given, mindIdOf, runner } from "../helpers/ownRunShared";
import { normaliseText } from "../../src/shared/text";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { paragraph, wordFile } from "../helpers/word";
import { annualReport, at, contract, FACTS, type Lang, reportWord, workbook } from "../helpers/zzOtherLanguage";

const OUT = "/tmp/olw/files";
const names = (lang: Lang) => lang === "en" ? ["Harwick annual report 2026.pdf", "Segment figures.xlsx", "Supply agreement.docx"] : ["哈威克2026年年度报告.pdf", "分部数据.xlsx", "供货协议.docx"];

beforeAll(async () => {
  await buildAgentShim();
  for (const lang of ["en", "zh"] as const) {
    const dir = join(OUT, lang);
    if (existsSync(join(dir, names(lang)[0] as string))) continue;
    mkdirSync(dir, { recursive: true });
    const browser = await chromium.launch({ executablePath: process.env.PW_CHROME });
    const page = await browser.newPage();
    await page.setContent(`<meta charset=utf-8><style>body{font:11pt/1.5 ${lang === "zh" ? "'Songti SC'" : "Georgia"}}section{break-after:page}</style>${annualReport(lang).map(([h, ...ps]) => `<section><h2>${h}</h2>${ps.map((p) => `<p>${p}</p>`).join("")}</section>`).join("")}`);
    writeFileSync(join(dir, names(lang)[0] as string), await page.pdf({ format: "A4", margin: { top: "2cm", bottom: "2cm", left: "2cm", right: "2cm" } }));
    await browser.close();
    writeFileSync(join(dir, names(lang)[1] as string), workbook(lang));
    writeFileSync(join(dir, names(lang)[2] as string), wordFile({ body: contract(lang).map((line, i) => paragraph(line, i === 0 ? { style: "Heading1" } : {})).join("") }));
    writeFileSync(join(dir, lang === "en" ? "Report on Harwick.docx" : "哈威克分析报告.docx"), reportWord(lang));
  }
}, 180_000);

const CASES: [Lang, Lang][] = [["en", "en"], ["zh", "zh"], ["en", "zh"], ["zh", "en"]];
test.each(CASES)("sources %s, report %s", async (src, rep) => {
  const rows: Record<string, unknown>[] = [];
  let told = 0; let pagesSeen = 0; let heldLines = 0;
  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let given: Given = (await called(agent, "check_mind_yourself", { mindId })).given;
    while (given.task && given.sentences?.length) {
      pagesSeen += 1;
      if (/Documents are in|文档/.test(given.how ?? "")) told += 1;
      if (JSON.stringify(given).includes("Documents here are also in")) heldLines += 1;
      const texts = new Map((given.passages ?? []).map((p) => [p.ref, p.text]));
      const results = [];
      for (const s of given.sentences) {
        const fact = FACTS.find((each) => s.text.includes(at(each.rep, rep)) || (each.bad && s.text.includes(at(each.bad, rep))));
        if (!fact) { results.push({ n: s.n, verdict: "own view" }); continue; }
        const flat = (t: string) => normaliseText(t).replace(/[\s,]+/g, "");
        const key = flat(at(fact.key, src));
        const has = (t: string) => key !== "" && flat(t.replace(/\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]\s]+\]/g, "")).includes(key);
        const hit = (s.passages ?? []).some((ref) => has(texts.get(ref) ?? ""));
        if (!hit && ["apac","cfo","marine","ceo"].includes(fact.id)) appendFileSync(`/tmp/olw/miss-${src}-${rep}.txt`, `## ${s.text} KEY ${key}\n${(s.passages ?? []).map((r) => texts.get(r)).join("\n--\n")}\n`);
        const old = rows.find((r) => r.text === s.text);
        let asked = false;
        if (process.env.OL_SEARCH && !hit) {
          const found = (await called(agent, "search", { query: at(fact.q, src), cited: true })).given;
          asked = (found.passages ?? []).some((p) => has(p.text));
        }
        if (!old) rows.push({ id: fact.id, bad: !s.text.includes(at(fact.rep, rep)), text: s.text, hit, asked, got: (s.passages ?? []).length });
        results.push({ n: s.n, verdict: "not found", explanation: "None says." });
      }
      const reported = await called(agent, "report_check", { mindId, task: given.task, results });
      given = reported.given;
    }
    return { kind: "finished", reply: "" };
  });
  const dataDir = await createTempDataFolder();
  if (process.env.OL_MODEL) await cp(process.env.OL_MODEL, join(dataDir, "models", BUILT_IN_EMBEDDING_MODEL.folder), { recursive: true });
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi, ...(process.env.OL_MODEL && { embedder: createOnnxEmbedder(), embeddingModelSource: BUILT_IN_EMBEDDING_MODEL.source }) }, { modelSetUp: false, dataDir });
  if (process.env.OL_MODEL) {
    await turnOnEmbeddings(core);
    await core.downloadEmbeddingModel();
    await expect.poll(async () => (await core.getEmbeddingModel()).state, { timeout: 60_000 }).toBe("ready");
  }
  const added = await addAndProcess(core, names(src).map((name) => join(OUT, src, name)), 240_000);
  if (process.env.OL_MODEL) {
    const t = Date.now();
    await expect.poll(async () => (await core.searchPassages(src === "en" ? "部分员工从事兼职工作" : "staff who work part time", { mode: "vector", limit: 1 })).length, { timeout: 200_000 }).toBe(1);
    appendFileSync("/tmp/olw/emb-note.txt", `${src} ${Date.now() - t}ms ${JSON.stringify((await core.searchPassages(src === "en" ? "五分之一的员工从事兼职工作。" : "A fifth of staff work part time.", { mode: "vector", limit: 1 })).map((p) => p.text?.slice(0, 200)))}\n`);
  }
  const folder = await core.createLibraryGroup({ name: "Harwick", description: "" });
  for (const { id } of added) await core.assignDocumentGroup(id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({ name: "Claude Code", client: "claude-code", folderIds: [folder.id], propose: true });
  const mind = await core.createMind({ title: "Harwick", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, FACTS.flatMap((each) => [note(at(each.rep, rep)), ...(each.bad ? [note(at(each.bad, rep))] : [])]));
  await client.settled();
  const ends: unknown[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
  await expect.poll(() => ends.length, { timeout: 60_000 }).toBe(1);
  await client.settled();
  const planted = rows.filter((r) => !["vietnam", "auditor"].includes(r.id as string));
  const sum = (list: typeof rows, k: string) => list.filter((r) => r[k]).length;
  const line = { model: !!process.env.OL_MODEL, src, rep, pagesSeen, told, heldLines, sentences: planted.length, hit: sum(planted, "hit"), afterSearch: sum(planted, "hit") + sum(planted, "asked"), miss: planted.filter((r) => !r.hit).map((r) => `${r.id}${r.bad ? "*" : ""}${r.asked ? "+" : ""}`).join(" ") };
  appendFileSync("/tmp/olw/pass.jsonl", `${JSON.stringify(line)}\n`);
  console.log(line, claimSpans(readMind(client), null).length);
}, 500_000);

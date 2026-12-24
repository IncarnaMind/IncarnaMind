import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { beforeAll, expect, test } from "vitest";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import { called, type Given, mindIdOf, runner } from "../helpers/ownRunShared";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { paragraph, table, wordFile } from "../helpers/word";

beforeAll(async () => { await buildAgentShim(); }, 120_000);
const CLAUSES: [string, string][] = [
  ["The Agreement starts on 05/06/2026 and runs for three years.", "本协议自2026年6月5日起生效，为期三年。"],
  ["The Buyer pays each invoice within 45 days of receiving it.", "买方应在收到发票后45天内付款。"],
  ["Late payment bears interest at 4% a year above the base rate.", "逾期付款按基准利率加年利率4%计息。"],
  ["The Supplier's liability in a contract year is capped at EUR 2.5 million.", "供应商在每个合同年度的赔偿责任以250万欧元为限。"],
  ["The Supplier may sell the Products to other yards.", "供应商可以将产品出售给其他船厂。"],
  ["Either party may end the Agreement on 90 days' written notice.", "任何一方可提前90天书面通知终止本协议。"],
  ["The Buyer orders at least 1,200 pumps in each contract year.", "买方每个合同年度至少订购1,200台泵。"],
  ["If the two language versions differ, the English version prevails.", "如两种文本不一致，以英文文本为准。"],
];
const BOILER: [string, string][] = [
  ["Each party keeps the other's confidential information secret and uses it only for this Agreement.", "双方对对方的保密信息予以保密，仅为履行本协议之目的使用。"],
  ["The Supplier packs the Products so that they reach the Buyer's yard undamaged.", "供应商应妥善包装产品，使其完好运抵买方船厂。"],
  ["A change to this Agreement is valid only in writing and when signed by both parties.", "对本协议的任何修改须以书面形式作出并经双方签署方为有效。"],
];
const all = CLAUSES.flatMap((c, i) => [c, BOILER[i % 3] as [string, string]]);
const side = wordFile({ body: [paragraph("Supply Agreement 供货协议"), table([["English", "中文"], ...all.map(([e, z], i) => [`${i + 1}. ${e}`, `${i + 1}. ${z}`])])].join("") });
const under = wordFile({ body: [paragraph("Supply Agreement"), paragraph("供货协议"), ...all.flatMap(([e, z], i) => [paragraph(`${i + 1}. ${e}`), paragraph(z)])].join("") });
mkdirSync("/tmp/olw/files/both", { recursive: true });
const reports = {
  zh: [
    "协议第1条约定：“The Agreement starts on 05/06/2026 and runs for three years.”（协议自2026年5月6日起生效，为期三年。）",
    "合同写明“The Supplier may sell the Products to other yards.”，即供应商不得向其他船厂供货。",
    "合同写明“The Buyer pays each invoice within 45 days of receiving it”，也就是买方收到发票后45天内付款。",
    "原文为：“The Supplier's liability in a contract year is capped at EUR 2.5 million.” 即供应商每年赔偿上限为2,500万欧元。",
    "两种文本不一致时以英文文本为准。",
    "买方每个合同年度至少订购1,200台泵。",
    "Lindqvist Marine AB（林德奎斯特船舶公司）可提前90天书面通知终止协议。",
  ],
  en: [
    "Clause 1 reads “本协议自2026年6月5日起生效，为期三年。” (the Agreement starts on 6 May 2026 and runs for three years).",
    "The contract says “供应商可以将产品出售给其他船厂。”, that is, the Supplier may not sell to other yards.",
    "The Buyer pays within 45 days (“买方应在收到发票后45天内付款”).",
    "The cap is EUR 25 million a year (供应商在每个合同年度的赔偿责任以250万欧元为限).",
    "If the versions differ, the English one prevails.",
  ],
};
for (const [name, bytes] of [["Supply agreement 供货协议 (side by side).docx", side], ["Supply agreement 供货协议 (one under the other).docx", under], ["合同要点.docx", wordFile({ body: reports.zh.map((l) => paragraph(l)).join("") })], ["Contract points.docx", wordFile({ body: reports.en.map((l) => paragraph(l)).join("") })]] as [string, Buffer][]) writeFileSync(`/tmp/olw/files/both/${name}`, bytes);
test.each([["side", "zh"], ["side", "en"], ["under", "zh"], ["under", "en"]] as ["side" | "under", "zh" | "en"][])("%s %s", async (kind, rep) => {
  const out = `/tmp/olw/bi-${kind}-${rep}.txt`;
  writeFileSync(out, "");
  const log = (x: unknown) => appendFileSync(out, `${typeof x === "string" ? x : JSON.stringify(x, null, 1)}\n`);
  let turn = 0;
  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let given: Given = (await called(agent, "check_mind_yourself", { mindId })).given;
    while (given.task && given.sentences?.length) {
      if (turn++ === 0) log(`LANG ${given.how?.match(/The Documents are in[^\n]*/)?.[0]}`);
      log({ sentences: given.sentences });
      for (const p of given.passages ?? []) log(`--- ${p.ref}\n${p.text}`);
      const texts = new Map((given.passages ?? []).map((p) => [p.ref, p.text]));
      const results = given.sentences.map((s) => {
        const at = CLAUSES.findIndex(([e, z]) => s.text.includes(e.replace(/\.$/, "")) || s.text.includes(z.replace(/。$/, "")));
        const words = at < 0 ? null : (CLAUSES[at] as [string, string])[rep === "zh" ? 0 : 1];
        for (const ref of s.passages ?? []) for (const part of (texts.get(ref) ?? "").split(/(?=\[:\d+\.\d+[a-z]{2}\])/)) {
          if (words && part.includes(words)) return { n: s.n, verdict: "supported", cites: [part.match(/^\[:[^\]]+\]/)?.[0]] };
        }
        log(`NO HANDLE for ${s.n}: ${s.text}`);
        return { n: s.n, verdict: "own view" };
      });
      const reported = await called(agent, "report_check", { mindId, task: given.task, results });
      if (reported.refused || reported.given.unconfirmed?.length) log({ refused: reported.refused, text: reported.text.slice(0, 1500) });
      given = reported.given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const src = await createSourceFolder();
  const [contract, report] = await addAndProcess(core, [
    await writeSourceFile(src, "Supply agreement 供货协议.docx", kind === "side" ? side : under),
    await writeSourceFile(src, "Report.docx", wordFile({ body: reports[rep].map((line) => paragraph(line)).join("") })),
  ]);
  if (!contract || !report) throw new Error("no files");
  const folder = await core.createLibraryGroup({ name: "Harwick", description: "" });
  await core.assignDocumentGroup(contract.id, folder.id);
  await core.assignDocumentGroup(report.id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({ name: "Claude Code", client: "claude-code", folderIds: [folder.id], propose: true });
  const ends: unknown[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  log({ start: await core.checkItem({ item: { kind: "file", documentId: report.id } } as never) });
  await expect.poll(() => ends.length, { timeout: 40_000 }).toBeGreaterThan(0);
  const client = await connectToFileCheck(core, report.id);
  await client.settled();
  for (const span of claimSpans(readMind(client), null)) {
    const c = span.check as unknown as Record<string, unknown>;
    log(`${String(c.state).padEnd(13)} ${span.sentence.text}\n      ${JSON.stringify({ e: c.explanation ?? c.reason, q: (c.parts as { evidence: { quote: string; location?: unknown }[] }[] | undefined)?.map((p) => p.evidence?.map((e) => [e.quote, e.location])) })}`);
  }
}, 100_000);

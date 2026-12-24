import { appendFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { beforeAll, test } from "vitest";
import { citeSpansOf } from "../../src/core/agents/passageSentences";
import { buildAgentShim } from "../helpers/agents";
import { called } from "../helpers/ownRunShared";
import { checkOnOwnAi } from "../helpers/ownCheckAnswers";
beforeAll(async () => { await buildAgentShim(); }, 120_000);
test("wraps on the real report", async () => {
  const texts = new Set<string>();
  const pdf = await readFile("/tmp/olw/files/en/Harwick annual report 2026.pdf");
  await checkOnOwnAi("Revenue rose by a fair amount this year.", async (agent, given) => {
    for (const query of ["revenue billion year ended", "chief executive March 2026", "units shipped million", "net debt", "committee site visit", "margin percentage points", "employees", "dividend", "orders moved", "warranty claims", "Marine Systems", "Asia Pacific revenue", "chief financial officer", "energy use", "factory", "pension", "capital expenditure"]) {
      const found = (await called(agent, "search", { query })).given;
      for (const p of found.passages ?? []) texts.add(p.text);
    }
    return (given.sentences ?? []).map(({ n }) => ({ n, verdict: "not found", explanation: "None says." }));
  }, { "Report.pdf": pdf });
  let cut = 0, all = 0; const seen = new Set<string>();
  for (const text of texts) {
    const spans = citeSpansOf(text, "pdf");
    spans.forEach((s, i) => {
      if (seen.has(s.text)) return; seen.add(s.text); all++;
      const next = spans[i + 1];
      if (next && !/[.!?:]["”)]?$/.test(s.text) && s.text.split(" ").length > 5 && /^[a-z0-9M]/.test(next.text)) { cut++; if (cut < 25) appendFileSync("/tmp/olw/wrap.txt", `CUT ${JSON.stringify(s.text)} || ${JSON.stringify(next.text.slice(0, 60))}\n`); }
    });
  }
  for (const t of texts) if (/executive on 1\n|sites have asked\n/.test(t)) appendFileSync("/tmp/olw/raw.txt", `${t.split("\n").map((l) => `${l.length} ${l}`).join("\n")}\n=====\n`);
  appendFileSync("/tmp/olw/wrap.txt", `passages ${texts.size} spans ${all} cut ${cut}\n`);
}, 200000);
test("one passage as given", async () => {
  const pdf = await readFile("/tmp/olw/files/en/Harwick annual report 2026.pdf");
  const { claims } = await checkOnOwnAi("全年出货量为320万台。", async (agent, given) => {
    const out = [];
    for (const s of given.sentences ?? []) {
      const all = (given.passages ?? []).filter((p) => p.text.includes("3.2 million"));
      const p = all[Number(process.env.WHICH ?? 0)] ?? all[0];
      const cite = p?.text.split(/(?=\[:\d+\.\d+[a-z]{2}\])/).find((t) => t.includes("3.2 million"));
      appendFileSync("/tmp/olw/given.txt", `n=${all.length} CITE ${JSON.stringify(cite)}\n`);
      out.push({ n: s.n, verdict: "supported", cites: [cite?.match(/^\[:[^\]]+\]/)?.[0]] });
    }
    return out;
  }, { "Report.pdf": pdf });
  appendFileSync("/tmp/olw/given.txt", `LANDED ${JSON.stringify(claims.map((c) => [c.check.state, (c.check as unknown as { parts?: { evidence: { quote: string }[] }[] }).parts?.map((p) => p.evidence.map((e) => e.quote))]))}\n`);
}, 200000);

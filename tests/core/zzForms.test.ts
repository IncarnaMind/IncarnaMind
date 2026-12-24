import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { normaliseText } from "../../src/shared/text";
import { readFigures } from "../../src/shared/figures";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess } from "../helpers/documents";
import { at, FACTS, type Lang } from "../helpers/zzOtherLanguage";
const names = (l: Lang) => l === "en" ? ["Harwick annual report 2026.pdf", "Segment figures.xlsx", "Supply agreement.docx"] : ["哈威克2026年年度报告.pdf", "分部数据.xlsx", "供货协议.docx"];
const num = (v: number) => String(Number(v.toPrecision(8)));
const group = (v: number) => num(v).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const forms = (text: string, to: Lang): string[] => readFigures(text).flatMap((f) => {
  const v = Math.abs(f.value);
  if (f.unit.kind === "percent") return [`${num(v * 100)}%`];
  if (f.unit.kind === "points") return [num(v * 100)];
  if (process.env.F2) {
    const cell = (x: number) => (x >= 1000 || !Number.isInteger(x)) && x >= 10 && Number.isInteger(Number((x * 10).toPrecision(9))) ? [group(x), num(x)] : [];
    const table = v >= 1e5 ? [1e3, 1e4, 1e6].flatMap((by) => cell(v / by)) : [];
    const whole = [group(v), num(v)];
    if (to === "en") return [...new Set([...(v >= 1e9 ? [`${num(v / 1e9)} billion`] : v >= 1e6 ? [`${num(v / 1e6)} million`] : whole), ...table])];
    return [...new Set([...(v >= 1e8 ? [`${num(v / 1e8)}亿`] : v >= 1e4 ? [`${group(v / 1e4)}万`, ...(v < 1e6 ? whole : [])] : whole), ...table])];
  }
  if (to === "en") return [...(v >= 1e9 ? [`${num(v / 1e9)} billion`] : v >= 1e6 ? [`${num(v / 1e6)} million`] : []), v < 1e6 ? group(v) : ""].filter(Boolean);
  return [v >= 1e8 ? `${num(v / 1e8)}亿` : v >= 1e4 ? `${group(v / 1e4)}万` : group(v)];
});
test.each([["en", "zh"], ["zh", "en"]] as [Lang, Lang][])("%s %s", async (src, rep) => {
  const core = startCore(await createTempDataFolder());
  await addAndProcess(core, names(src).map((n) => join("/tmp/olw/files", src, n)), 120_000);
  const flat = (t: string) => normaliseText(t).replace(/[\s,]+/g, "");
  let hit = 0, all = 0; const out: string[] = [];
  for (const fact of FACTS) for (const said of [at(fact.rep, rep), ...(fact.bad ? [at(fact.bad, rep)] : [])]) {
    const key = flat(at(fact.key, src)); if (!key || ["vietnam", "auditor"].includes(fact.id)) continue;
    all++;
    const q = forms(said, src).join(" ");
    const found = q ? await core.searchPassages(q, { limit: 5 }) : [];
    const ok = found.slice(0, 5).findIndex((p) => flat(p.text ?? "").includes(key));
    if (ok >= 0) hit++;
    out.push(`${ok} ${fact.id} | ${said} | ${q}`);
  }
  appendFileSync("/tmp/olw/forms.txt", `${src}-${rep} ${hit}/${all}\n${out.join("\n")}\n`);
}, 200_000);

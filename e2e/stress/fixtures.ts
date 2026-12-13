import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildPdf } from "../../tests/helpers/pdf";

export interface GeneratedDoc {
  path: string;
  filename: string;
  sentences: string[];
}

/**
 * Generates a 24-page PDF with distinct citable facts per page (EN or ZH) so Citation jumps
 * verify landing on the exact page (including deep pages like page 17).
 */
export async function writeMultiPagePdf(
  dir: string,
  lang: "en" | "zh",
): Promise<{ path: string; targetPage: number; targetQuote: string }> {
  const pages = [];
  const targetPage = 17;
  const targetQuote =
    lang === "zh"
      ? "第 17 页记录显示鹿特丹港区在 2026 年第三季度完成 4,820 次集装箱吊装。"
      : "Page 17 records that Rotterdam terminal completed 4,820 container lifts during Q3 2026.";

  for (let p = 1; p <= 24; p += 1) {
    if (lang === "zh") {
      const line1 =
        p === targetPage
          ? targetQuote
          : `第 ${p} 页港口运行报告：站点 ${p} 的月度吞吐量为 ${1100 + p * 37} 标准箱。`;
      const line2 = `第 ${p} 页能源审计：岸电接驳率达到 ${70 + (p % 25)}%，柴油消耗同比下降 ${4 + (p % 12)}%。`;
      pages.push({ chineseLines: [line1, line2] });
    } else {
      const line1 =
        p === targetPage
          ? targetQuote
          : `Page ${p} operations log: Terminal berth ${p} handled ${1100 + p * 37} TEUs this month.`;
      const line2 = `Page ${p} energy audit: Shore-power connection reached ${70 + (p % 25)}% with diesel cut by ${4 + (p % 12)}%.`;
      pages.push({ lines: [line1, line2] });
    }
  }

  const filename = lang === "zh" ? "港口运行年报-2026.pdf" : "Harbour-Operations-Report-2026.pdf";
  const path = join(dir, filename);
  await writeFile(path, buildPdf(pages));
  return { path, targetPage, targetQuote };
}

/**
 * Generates rich Markdown Documents containing 120 distinct, numbered, citable factual sentences
 * across 4 files (30 sentences each) for 3,000-word / 100-Citation stress reports.
 */
export async function writeFactCorpus(dir: string, lang: "en" | "zh"): Promise<GeneratedDoc[]> {
  const docs: GeneratedDoc[] = [];
  const regions =
    lang === "zh"
      ? ["西雅图枢纽", "鹿特丹枢纽", "新加坡枢纽", "釜山枢纽"]
      : ["Seattle Hub", "Rotterdam Hub", "Singapore Hub", "Busan Hub"];

  for (let d = 0; d < regions.length; d += 1) {
    const region = regions[d] ?? "";
    const sentences: string[] = [];
    const lines: string[] = [
      lang === "zh"
        ? `# ${region} 2026 年运营与财务明细`
        : `# ${region} 2026 Operations and Financial Ledger`,
      "",
    ];
    for (let i = 1; i <= 30; i += 1) {
      const code = `F${d + 1}-${String(i).padStart(2, "0")}`;
      const volume = 2400 + d * 610 + i * 43;
      const margin = (14.2 + ((d * 7 + i * 3) % 11) * 0.4).toFixed(1);
      const sentence =
        lang === "zh"
          ? `指标 ${code}：${region} 第 ${i} 条航线季度货运量达 ${volume} 吨，运营利润率为 ${margin}%。`
          : `Metric ${code}: ${region} corridor ${i} moved ${volume} metric tons with an operating margin of ${margin}%.`;
      sentences.push(sentence);
      lines.push(sentence);
      if (i % 5 === 0) lines.push("");
    }
    const filename =
      lang === "zh"
        ? `运营明细-${d + 1}-${region}.md`
        : `Operations-Ledger-${d + 1}-${region.replace(/\s+/g, "-")}.md`;
    const path = join(dir, filename);
    await writeFile(path, `${lines.join("\n")}\n`, "utf8");
    docs.push({ path, filename, sentences });
  }
  return docs;
}

/**
 * Generates 10 realistic long Transcripts (.vtt), ~1,600 words each (~16,000+ words total)
 * with timestamps, speakers, and distinct concrete facts per interview.
 */
export async function writeTenLongTranscripts(
  dir: string,
  lang: "en" | "zh",
): Promise<GeneratedDoc[]> {
  const roles =
    lang === "zh"
      ? [
          "甲板主管",
          "港务长",
          "冷链调度员",
          "轮机长",
          "安全督察",
          "货运协调员",
          "夜间值班员",
          "码头工程师",
          "客服主管",
          "运营总监",
        ]
      : [
          "Deckhand Lead",
          "Harbour Master",
          "Cold-Chain Dispatcher",
          "Chief Engineer",
          "Safety Inspector",
          "Freight Coordinator",
          "Night Watch Officer",
          "Terminal Engineer",
          "Commuter Operations Lead",
          "Operations Director",
        ];

  const docs: GeneratedDoc[] = [];
  for (let idx = 0; idx < 10; idx += 1) {
    const num = idx + 1;
    const role = roles[idx] ?? "";
    const vttLines: string[] = ["WEBVTT", ""];
    const keyFacts: string[] = [];

    // 45 cues per transcript (~35-45 words each => ~1,700 words in EN, ~2,000 chars in ZH)
    for (let cue = 0; cue < 45; cue += 1) {
      const startSec = cue * 32;
      const endSec = startSec + 28;
      const fmt = (s: number) => {
        const hh = String(Math.floor(s / 3600)).padStart(2, "0");
        const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
        const ss = String(s % 60).padStart(2, "0");
        return `${hh}:${mm}:${ss}.000`;
      };
      const speaker = cue % 3 === 0 ? (lang === "zh" ? "访谈员" : "Interviewer") : role;
      let text: string;
      if (cue === 1) {
        text =
          lang === "zh"
            ? `访谈 ${num} 核心结论：${role}指出第 ${num} 号泊位早高峰平均延误 ${8 + num} 分钟，建议增设第 ${num + 1} 条装卸通道以将准点率提升至 ${92 + (num % 7)}%。`
            : `Interview ${num} key finding: The ${role} reported berth ${num} averages ${8 + num} minutes of morning delay and recommended adding loading lane ${num + 1} to raise on-time departures to ${92 + (num % 7)}%.`;
        keyFacts.push(text);
      } else if (cue === 22) {
        text =
          lang === "zh"
            ? `访谈 ${num} 预算细节：${role}测算改造设备需要 ${120 + num * 18} 万元，预计在 ${6 + (num % 5)} 个月内通过减少加班与燃油浪费收回成本。`
            : `Interview ${num} budget detail: The ${role} estimated the retrofit costs $${120 + num * 18}k and pays back within ${6 + (num % 5)} months via lower overtime and reduced idling fuel.`;
        keyFacts.push(text);
      } else if (cue % 3 === 0) {
        text =
          lang === "zh"
            ? `请具体谈谈第 ${num} 号泊位在第 ${cue} 班次交接时遇到的瓶颈，尤其是货运车辆排队、旅客登船动线以及天气变化对日常调度造成的连锁影响。`
            : `Can you walk through the handover bottleneck on shift ${cue} at berth ${num}, especially how freight van queues, foot-passenger boarding lanes, and weather shifts interact across the schedule?`;
      } else {
        text =
          lang === "zh"
            ? `在第 ${cue} 个观测时段，我们记录到早晚高峰的货运箱车装卸节奏波动较大，需要提前十五分钟核对舱单并联动调度台，否则候船大厅与坡道口都会出现明显积压，影响下一班准点发船。`
            : `During observation window ${cue}, freight van loading rhythm varied widely across peak sailings, so crews have to verify manifests fifteen minutes early and coordinate with dispatch to keep the ramp and passenger concourse clear for the next departure.`;
      }
      vttLines.push(`${fmt(startSec)} --> ${fmt(endSec)}`);
      vttLines.push(`<v ${speaker}>${text}`);
      vttLines.push("");
    }

    const filename =
      lang === "zh"
        ? `访谈转写-${String(num).padStart(2, "0")}-${role}.vtt`
        : `Interview-Transcript-${String(num).padStart(2, "0")}-${role.replace(/\s+/g, "-")}.vtt`;
    const path = join(dir, filename);
    await writeFile(path, vttLines.join("\n"), "utf8");
    docs.push({ path, filename, sentences: keyFacts });
  }
  return docs;
}

/** Builds a 200-paragraph Note body (EN or ZH) for N11. */
export function buildTwoHundredParagraphs(lang: "en" | "zh"): { text: string }[] {
  const out: { text: string }[] = [];
  for (let i = 1; i <= 200; i += 1) {
    const text =
      lang === "zh"
        ? `第 ${i} 段运营记录：隼湾航线第 ${i} 监测点在 2026 年保持稳定运行，季度准点率为 ${(91 + (i % 8) * 0.7).toFixed(1)}%，累计接驳旅客 ${1200 + i * 19} 人次。`
        : `Paragraph ${i} operations record: Kestrel Bay checkpoint ${i} remained stable throughout 2026 with ${(91 + (i % 8) * 0.7).toFixed(1)}% on-time departures and ${1200 + i * 19} passengers boarded.`;
    out.push({ text });
  }
  return out;
}

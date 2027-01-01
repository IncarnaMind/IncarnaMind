import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Cue } from "../../../src/core/documents/formats/vtt";
import { wavSamples } from "../../../src/core/meetings/fakeCapture";

const run = promisify(execFile);

export const SAMPLE_RATE = 16_000;

export interface ScriptTurn {
  side: "me" | "them";
  text: string;
  voice: string;
  /** Optional pause in ms after this turn ends. */
  pauseAfterMs?: number;
  /** Optional markers/keywords that must appear in the Transcript on the right side. */
  keywords?: readonly string[];
}

export interface RenderedTurn extends ScriptTurn {
  samples: Int16Array;
  durationMs: number;
}

export const EN_VOICES = { me: "Samantha", them: "Daniel" } as const;
export const ZH_VOICES = { me: "Meijia", them: "Tingting" } as const;

export const SHORT_EN_TURNS: readonly ScriptTurn[] = [
  {
    side: "them",
    voice: EN_VOICES.them,
    text: "Thanks for joining the quarterly review. Third quarter revenue reached forty eight million dollars.",
    pauseAfterMs: 1200,
    keywords: ["quarterly", "review", "revenue", "million"],
  },
  {
    side: "me",
    voice: EN_VOICES.me,
    text: "Good to hear. What happened with our cold chain margin in Rotterdam?",
    pauseAfterMs: 1200,
    keywords: ["cold", "chain", "margin", "Rotterdam"],
  },
  {
    side: "them",
    voice: EN_VOICES.them,
    text: "Operating margin improved to eighteen percent after the solar roof upgrade finished in August.",
    pauseAfterMs: 1200,
    keywords: ["margin", "eighteen", "solar", "August"],
  },
  {
    side: "me",
    voice: EN_VOICES.me,
    text: "Great. Please send the signed compliance report by Friday afternoon so I can share it with the board.",
    pauseAfterMs: 1500,
    keywords: ["compliance", "report", "Friday", "board"],
  },
];

export const SHORT_ZH_TURNS: readonly ScriptTurn[] = [
  {
    side: "them",
    voice: ZH_VOICES.them,
    text: "谢谢你抽出时间参加季度评审。第三季度总营收达到四千八百万元。",
    pauseAfterMs: 1200,
    keywords: ["季度", "营收"],
  },
  {
    side: "me",
    voice: ZH_VOICES.me,
    text: "太好了。鹿特丹中心的冷链利润率现在怎么样？",
    pauseAfterMs: 1200,
    keywords: ["鹿特丹", "冷链", "利润率"],
  },
  {
    side: "them",
    voice: ZH_VOICES.them,
    text: "屋顶光伏改造完成后，营业利润率提升到了百分之十八，用电量下降了百分之二十二。",
    pauseAfterMs: 1200,
    keywords: ["光伏", "利润率", "用电量"],
  },
  {
    side: "me",
    voice: ZH_VOICES.me,
    text: "明白。请周五下午之前把合规报告发给我，我下周一提交董事会。",
    pauseAfterMs: 1500,
    keywords: ["周五", "合规报告", "董事会"],
  },
];

export const MIXED_TURNS: readonly ScriptTurn[] = [
  {
    side: "them",
    voice: EN_VOICES.them,
    text: "Let us review the Singapore warehouse expansion timeline for next quarter.",
    pauseAfterMs: 1200,
    keywords: ["Singapore", "warehouse", "timeline"],
  },
  {
    side: "me",
    voice: ZH_VOICES.me,
    text: "我们确认一下预算，新加坡仓库扩建总预算控制在六百万元以内。",
    pauseAfterMs: 1200,
    keywords: ["预算", "新加坡", "仓库"],
  },
  {
    side: "them",
    voice: EN_VOICES.them,
    text: "Agreed. Vendor contracts will be finalized on November twelfth with a ten percent deposit.",
    pauseAfterMs: 1200,
    keywords: ["contracts", "November", "deposit"],
  },
  {
    side: "me",
    voice: ZH_VOICES.me,
    text: "好的，法务团队周四前会完成合同审核并发送最终版本。",
    pauseAfterMs: 1500,
    keywords: ["法务", "周四", "合同"],
  },
];

/** Topic bank repeated with numbered markers for 5-minute and 60-minute meetings. */
const LONG_TOPICS_EN: readonly {
  side: "me" | "them";
  template: (n: number) => string;
  word: string;
}[] = [
  {
    side: "them",
    template: (n) =>
      `Topic ${n}. Warehouse capacity in Seattle reached ninety two percent during peak season.`,
    word: "Seattle",
  },
  {
    side: "me",
    template: (n) =>
      `Noted for item ${n}. Should we reserve overflow pallet storage before October starts?`,
    word: "overflow",
  },
  {
    side: "them",
    template: (n) =>
      `Update ${n}. Fleet reliability stayed above ninety six percent across all regional routes.`,
    word: "reliability",
  },
  {
    side: "me",
    template: (n) =>
      `Question ${n}. Let us confirm the maintenance schedule with the Rotterdam engineering team.`,
    word: "maintenance",
  },
  {
    side: "them",
    template: (n) =>
      `Report ${n}. Cold chain freight volume grew twelve percent compared with last quarter.`,
    word: "freight",
  },
  {
    side: "me",
    template: (n) =>
      `Action ${n}. Please upload the updated supplier invoice ledger before Thursday morning.`,
    word: "supplier",
  },
];

const LONG_TOPICS_ZH: readonly {
  side: "me" | "them";
  template: (n: number) => string;
  word: string;
}[] = [
  {
    side: "them",
    template: (n) => `第${n}项进展。西雅图仓库的旺季库容利用率达到了百分之九十二。`,
    word: "西雅图",
  },
  {
    side: "me",
    template: (n) => `第${n}项确认。我们是否需要在十月前预订备用托盘仓储空间？`,
    word: "仓储",
  },
  {
    side: "them",
    template: (n) => `第${n}项汇报。各区域干线的车队准时交付率保持在百分之九十六以上。`,
    word: "交付率",
  },
  {
    side: "me",
    template: (n) => `第${n}项安排。请和鹿特丹工程团队确认下个月的设备维护计划。`,
    word: "维护计划",
  },
];

/** Synthesizes one line with macOS `say` + `ffmpeg` to 16 kHz mono PCM16, cached by content hash. */
export async function synthesizeLine(
  cacheDir: string,
  voice: string,
  text: string,
  { requireCached = false }: { requireCached?: boolean } = {},
): Promise<Int16Array> {
  await mkdir(cacheDir, { recursive: true });
  const key = createHash("sha256").update(`${voice}\0${text}`).digest("hex").slice(0, 16);
  const wav = join(cacheDir, `${key}.wav`);
  if (!existsSync(wav)) {
    if (requireCached) throw new Error(`Missing meeting speech fixture: ${key}`);
    const aiff = join(cacheDir, `${key}.aiff`);
    await run("say", ["-v", voice, "-r", "165", "-o", aiff, text]);
    await run("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-i",
      aiff,
      "-ar",
      String(SAMPLE_RATE),
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      wav,
    ]);
  }
  return wavSamples(await readFile(wav));
}

export async function renderTurns(
  cacheDir: string,
  turns: readonly ScriptTurn[],
): Promise<RenderedTurn[]> {
  const rendered: RenderedTurn[] = [];
  for (const turn of turns) {
    const samples = await synthesizeLine(cacheDir, turn.voice, turn.text);
    rendered.push({
      ...turn,
      samples,
      durationMs: Math.round((samples.length / SAMPLE_RATE) * 1000),
    });
  }
  return rendered;
}

/**
 * Builds a sequence of turns reaching `targetDurationMs`.
 * Reuses a small pool of synthesized phrases (distinct enough to verify side attribution and no
 * lost stretches) so generating a 60-minute script takes seconds, not minutes.
 */
export async function buildLongCallTurns(
  cacheDir: string,
  language: "en" | "zh-CN",
  targetDurationMs: number,
  pauseBetweenMs = 1500,
  { requireCached = false }: { requireCached?: boolean } = {},
): Promise<RenderedTurn[]> {
  const bank = language === "en" ? LONG_TOPICS_EN : LONG_TOPICS_ZH;
  const voices = language === "en" ? EN_VOICES : ZH_VOICES;
  // Synthesize 12 distinct turns (6 me, 6 them) so synthesis is fast while speech stays varied.
  const poolSize = bank.length * 2;
  const pool: RenderedTurn[] = [];
  for (let i = 0; i < poolSize; i++) {
    const entry = bank[i % bank.length];
    if (!entry) continue;
    const text = entry.template(i + 1);
    const voice = voices[entry.side];
    const samples = await synthesizeLine(cacheDir, voice, text, { requireCached });
    pool.push({
      side: entry.side,
      voice,
      text,
      pauseAfterMs: pauseBetweenMs,
      keywords: [entry.word],
      samples,
      durationMs: Math.round((samples.length / SAMPLE_RATE) * 1000),
    });
  }
  const turns: RenderedTurn[] = [];
  let totalMs = 0;
  let index = 0;
  while (totalMs < targetDurationMs) {
    const item = pool[index % pool.length];
    if (!item) break;
    turns.push(item);
    totalMs += item.durationMs + (item.pauseAfterMs ?? 0);
    index++;
  }
  return turns;
}

export interface ScriptComparison {
  expectedTurns: number;
  actualCues: number;
  expectedDurationMs: number;
  transcriptEndMs: number;
  keywordTotal: number;
  keywordMatched: number;
  keywordRecall: number;
  lostKeywords: string[];
  wrongSideCues: {
    text: string;
    expected: "Me" | "Them";
    actual: string | null;
    startMs: number;
  }[];
  doubledCues: { first: string; second: string; startMs: number }[];
  nonMonotonicCount: number;
  maxGapMs: number;
  meCueCount: number;
  themCueCount: number;
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function isSameSide(speaker: string | null, expected: "me" | "them"): boolean {
  if (!speaker) return false;
  if (expected === "me") return speaker === "Me" || speaker === "我";
  return (
    speaker === "Them" ||
    speaker === "对方" ||
    /^Speaker \d+$/i.test(speaker) ||
    /^发言人\s*\d+$/.test(speaker)
  );
}

/**
 * Exact line-by-line comparison for the scripted stand-in recogniser: asserts exact text, side,
 * order, count (nothing missing, nothing doubled), and zero raw-file timestamp inversions.
 */
export function compareScriptedTranscriptExact(
  expected: readonly { side: "me" | "them"; text: string }[],
  cues: readonly Cue[],
  rawNonMonotonicCount: number,
): {
  exact: boolean;
  missing: number[];
  extra: number[];
  mismatches: { index: number; expected: string; actual: string }[];
  rawNonMonotonicCount: number;
} {
  const mismatches: { index: number; expected: string; actual: string }[] = [];
  const missing: number[] = [];
  const extra: number[] = [];
  const common = Math.min(expected.length, cues.length);
  for (let i = 0; i < common; i++) {
    const exp = expected[i];
    const act = cues[i];
    if (!exp || !act) continue;
    const sameSide = isSameSide(act.speaker, exp.side);
    const sameText = act.text.trim() === exp.text.trim();
    const monotonic = i === 0 || act.startMs >= (cues[i - 1]?.startMs ?? 0);
    if (!sameSide || !sameText || !monotonic) {
      mismatches.push({
        index: i,
        expected: `${exp.side === "me" ? "Me" : "Them"}: ${exp.text}`,
        actual: `${act.speaker ?? "?"}: ${act.text} (startMs=${act.startMs})`,
      });
    }
  }
  for (let i = common; i < expected.length; i++) missing.push(i);
  for (let i = common; i < cues.length; i++) extra.push(i);
  return {
    exact:
      rawNonMonotonicCount === 0 &&
      missing.length === 0 &&
      extra.length === 0 &&
      mismatches.length === 0,
    missing,
    extra,
    mismatches,
    rawNonMonotonicCount,
  };
}

/**
 * Compares saved VTT cues from the real local speech recogniser against the played script:
 * checks keyword recall, duplicate cues (consecutive or repeated within 60 s when not scripted),
 * wrong-side speaker attribution, and raw-file timestamp monotonicity before readVtt sorts.
 */
export function compareTranscriptToScript(
  turns: readonly RenderedTurn[],
  cues: readonly Cue[],
  rawNonMonotonicCount = 0,
): ScriptComparison {
  const fullNorm = normalize(cues.map((c) => c.text).join(" "));
  const nextSearchFrom = new Map<string, number>();
  let keywordTotal = 0;
  let keywordMatched = 0;
  const lostKeywords: string[] = [];
  const seenLost = new Set<string>();

  for (const turn of turns) {
    for (const kw of turn.keywords ?? []) {
      keywordTotal++;
      const needle = normalize(kw);
      const start = nextSearchFrom.get(needle) ?? 0;
      const at = needle ? fullNorm.indexOf(needle, start) : -1;
      if (at !== -1) {
        keywordMatched++;
        nextSearchFrom.set(needle, at + needle.length);
      } else if (!seenLost.has(kw)) {
        seenLost.add(kw);
        lostKeywords.push(kw);
      }
    }
  }

  // Build keyword -> side map using full turn text so words spoken by both sides aren't flagged.
  const allKeywords = new Set<string>();
  for (const turn of turns) {
    for (const kw of turn.keywords ?? []) {
      const k = normalize(kw);
      if (k) allKeywords.add(k);
    }
  }
  const uniqueSideKw: { kw: string; side: "me" | "them" }[] = [];
  for (const kw of allKeywords) {
    const sides = new Set<"me" | "them">();
    for (const turn of turns) {
      if (normalize(turn.text).includes(kw)) sides.add(turn.side);
    }
    if (sides.size === 1) {
      const [only] = sides;
      if (only) uniqueSideKw.push({ kw, side: only });
    }
  }

  const wrongSideCues: ScriptComparison["wrongSideCues"] = [];
  const doubledCues: ScriptComparison["doubledCues"] = [];
  let nonMonotonicCount = rawNonMonotonicCount;
  let maxGapMs = 0;
  let meCueCount = 0;
  let themCueCount = 0;

  // Count how many times each normalized turn text appears in the script so genuine repeated turns
  // in long calls aren't mistaken for duplicated cues, while unscripted repeats within 60 s are caught.
  const scriptedNormCounts = new Map<string, number>();
  for (const turn of turns) {
    const key = normalize(turn.text);
    if (key) scriptedNormCounts.set(key, (scriptedNormCounts.get(key) ?? 0) + 1);
  }
  const seenLongCue = new Map<string, { text: string; startMs: number; speaker: string | null }>();

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (!cue) continue;
    if (isSameSide(cue.speaker, "me")) meCueCount++;
    else if (isSameSide(cue.speaker, "them")) themCueCount++;

    const norm = normalize(cue.text);
    for (const { kw, side } of uniqueSideKw) {
      if (norm.includes(kw) && !isSameSide(cue.speaker, side)) {
        wrongSideCues.push({
          text: cue.text,
          expected: side === "me" ? "Me" : "Them",
          actual: cue.speaker,
          startMs: cue.startMs,
        });
        break;
      }
    }

    const prev = cues[i - 1];
    if (prev) {
      if (cue.startMs < prev.startMs) nonMonotonicCount++;
      const gap = cue.startMs - prev.endMs;
      if (gap > maxGapMs) maxGapMs = gap;
      const prevNorm = normalize(prev.text);
      if (
        norm.length >= 12 &&
        norm === prevNorm &&
        cue.speaker === prev.speaker &&
        cue.startMs - prev.endMs < 2000
      ) {
        doubledCues.push({ first: prev.text, second: cue.text, startMs: cue.startMs });
      }
    }
    if (norm.length >= 24 && (scriptedNormCounts.get(norm) ?? 0) <= 1) {
      const prior = seenLongCue.get(norm);
      if (
        prior &&
        prior.speaker === cue.speaker &&
        cue.startMs - prior.startMs > 2000 &&
        cue.startMs - prior.startMs < 60_000
      ) {
        doubledCues.push({ first: prior.text, second: cue.text, startMs: cue.startMs });
      }
      seenLongCue.set(norm, { text: cue.text, startMs: cue.startMs, speaker: cue.speaker });
    }
  }

  const expectedDurationMs = turns.reduce(
    (sum, t) => sum + t.durationMs + (t.pauseAfterMs ?? 0),
    0,
  );
  const transcriptEndMs = cues.reduce((max, c) => Math.max(max, c.endMs), 0);

  return {
    expectedTurns: turns.length,
    actualCues: cues.length,
    expectedDurationMs,
    transcriptEndMs,
    keywordTotal,
    keywordMatched,
    keywordRecall: keywordTotal > 0 ? keywordMatched / keywordTotal : 1,
    lostKeywords,
    wrongSideCues,
    doubledCues,
    nonMonotonicCount,
    maxGapMs,
    meCueCount,
    themCueCount,
  };
}

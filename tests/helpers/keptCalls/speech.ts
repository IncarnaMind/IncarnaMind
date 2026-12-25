/**
 * What is said in a made call (#5203): sentences whose every word has its own sound, so whoever
 * reads the audio, live, after a crash or from the recording, knows which word it was, who said it
 * and when. A word is two pairs of tones and a short quiet; each side has tones of its own, so one
 * side heard on the other's track is known too.
 */
import { MEETING_SAMPLE_RATE } from "../../../src/core/adapters";
import type { AudioSource } from "../../../src/core/api";
import { random } from "../random";

export type Spoken = "en" | "zh-CN" | "both";

export interface Word {
  /** Its place in the call's words, which its sound says. */
  id: number;
  source: AudioSource;
  text: string;
  /** Its first sample, from the call's start, pauses and sleeps counted too. */
  at: number;
}

const samplesIn = (ms: number) => (ms * MEETING_SAMPLE_RATE) / 1000;
/** One pair of tones: 70 ms. */
const TONES = samplesIn(70);
/** The sound of a word, and the quiet after it, long enough for the host to cut long speech in. */
export const WORD_SOUND = 2 * TONES;
export const WORD = WORD_SOUND + samplesIn(100);
export const MOST_WORDS = 1 << 16;

const LEVEL = 5000;
const FADE = samplesIn(5);
/** 40 ms, in which every tone goes round a whole number of times. */
const WINDOW = samplesIn(40);
const LOW = 400;
const HIGH = 2100;
const STEP = 100;
/** The other side's tones lie between the User's. */
const OFFSET: Record<AudioSource, number> = { microphone: 0, system: STEP / 2 };

const wave = (hertz: number, length: number) =>
  Float32Array.from({ length }, (_, i) =>
    Math.sin((2 * Math.PI * hertz * i) / MEETING_SAMPLE_RATE),
  );
const frequencies = (source: AudioSource, base: number) =>
  Array.from({ length: 16 }, (_, n) => base + OFFSET[source] + n * STEP);
const waves = (source: AudioSource, base: number) =>
  frequencies(source, base).map((hertz) => wave(hertz, TONES));
const TABLES: Record<AudioSource, { low: Float32Array[]; high: Float32Array[] }> = {
  microphone: { low: waves("microphone", LOW), high: waves("microphone", HIGH) },
  system: { low: waves("system", LOW), high: waves("system", HIGH) },
};

/** The word's sound at sample `at` of it. */
function sampleOf(word: Word, at: number): number {
  const second = at >= TONES;
  const code = second ? word.id & 255 : word.id >> 8;
  const i = second ? at - TONES : at;
  const { low, high } = TABLES[word.source];
  const fade = Math.min(1, (i + 1) / FADE, (TONES - i) / FADE);
  const sum = (low[code & 15]?.[i] ?? 0) + (high[code >> 4]?.[i] ?? 0);
  return LEVEL * fade * sum;
}

/** `samples` with what `words`, in order, sound like from sample `from` of the call added to them. */
export function speak(samples: Int16Array, words: readonly Word[], from: number): void {
  let first = 0;
  for (let last = words.length; first < last; ) {
    const middle = (first + last) >> 1;
    if ((words[middle]?.at ?? 0) + WORD_SOUND <= from) first = middle + 1;
    else last = middle;
  }
  for (let n = first; n < words.length; n++) {
    const word = words[n] as Word;
    if (word.at >= from + samples.length) return;
    const start = Math.max(from, word.at);
    const end = Math.min(from + samples.length, word.at + WORD_SOUND);
    for (let at = start; at < end; at++) {
      samples[at - from] = (samples[at - from] ?? 0) + sampleOf(word, at - word.at);
    }
  }
}

function power(samples: Float32Array, from: number, hertz: number): number {
  const turn = 2 * Math.cos((2 * Math.PI * hertz) / MEETING_SAMPLE_RATE);
  let one = 0;
  let two = 0;
  for (let i = from; i < from + WINDOW; i++) {
    const next = (samples[i] ?? 0) + turn * one - two;
    two = one;
    one = next;
  }
  return one * one + two * two - turn * one * two;
}

function loudest(samples: Float32Array, from: number, hertz: readonly number[]) {
  const powers = hertz.map((each) => power(samples, from, each));
  const most = Math.max(...powers);
  return { n: powers.indexOf(most), power: most };
}

const BANDS = (["microphone", "system"] as const).map((source) => ({
  source,
  low: frequencies(source, LOW),
  high: frequencies(source, HIGH),
}));

function pairAt(samples: Float32Array, from: number) {
  const [mine, theirs] = BANDS.map(({ source, low, high }) => {
    const first = loudest(samples, from, low);
    const second = loudest(samples, from, high);
    return { source, code: first.n + (second.n << 4), power: first.power + second.power };
  });
  if (!mine || !theirs) throw new Error("There are two sides.");
  return mine.power >= theirs.power ? mine : theirs;
}

/** Of a window's sound, the share its two loudest tones have to be: cut or mixed sounds have less. */
const PURE = 0.25;

function pure(samples: Float32Array, from: number, power: number): boolean {
  let energy = 0;
  for (let i = from; i < from + WINDOW; i++) energy += (samples[i] ?? 0) ** 2;
  return power >= PURE * WINDOW * energy;
}

/** A stretch under this share of the loudest is the quiet between words. */
const QUIET = 0.25;
const HOP = samplesIn(5);
/** Two tones dip together now and then: only a longer quiet ends a word. */
const DIP = 6;

/** The words whole in `samples`, by their sound: a word cut in two is in neither part. */
export function wordsIn(samples: Float32Array): { source: AudioSource; id: number; at: number }[] {
  const levels: number[] = [];
  for (let at = 0; at + HOP <= samples.length; at += HOP) {
    let sum = 0;
    for (let i = at; i < at + HOP; i++) sum += (samples[i] ?? 0) ** 2;
    levels.push(Math.sqrt(sum / HOP));
  }
  const floor = QUIET * Math.max(0.002, ...levels);
  const found: { source: AudioSource; id: number; at: number }[] = [];
  for (let n = 0; n < levels.length; ) {
    if ((levels[n] ?? 0) < floor) {
      n++;
      continue;
    }
    const start = n;
    let end = n;
    for (; n < levels.length && n - end <= DIP; n++) if ((levels[n] ?? 0) >= floor) end = n;
    const at = start * HOP;
    if ((end + 1 - start) * HOP < WORD_SOUND - samplesIn(20)) continue;
    const middle = at + (TONES - WINDOW) / 2;
    const first = pairAt(samples, middle);
    const second = pairAt(samples, middle + TONES);
    if (first.source !== second.source) continue;
    if (!pure(samples, middle, first.power) || !pure(samples, middle + TONES, second.power))
      continue;
    found.push({ source: first.source, id: (first.code << 8) + second.code, at });
  }
  return found;
}

const EN = {
  who: [
    "The budget review",
    "Our second supplier",
    "The Leeds office",
    "Marketing",
    "The design team",
    "Their finance lead",
    "The warehouse in Porto",
    "The partner preview",
    "Customer support",
    "The security audit",
    "Everyone on the call",
    "The new contractor",
  ],
  does: [
    "moves ahead with",
    "still waits for",
    "has signed off on",
    "wants to postpone",
    "found a mistake in",
    "asked twice about",
    "will send us",
    "can't pay for",
    "agreed to change",
    "never received",
  ],
  what: [
    "order",
    "invoice",
    "ticket",
    "draft",
    "contract",
    "report",
    "shipment",
    "request",
    "room",
    "release",
  ],
  when: [
    "before the end of March.",
    "by Friday at the latest.",
    "as soon as the tests are green.",
    "after the holidays.",
    "without telling the others.",
    "for half of the price.",
    "once the lawyers have read it.",
    "in the first week of June.",
    "because the date slipped.",
    "and I don't see a problem with that.",
  ],
  short: ["Right.", "Yes, exactly.", "I agree.", "Good point.", "Go on.", "Not yet."],
  theirShort: ["Okay then.", "Sure.", "That works.", "Let me check.", "One moment.", "Fine by us."],
};

const ZH = {
  who: [
    "预算 评审",
    "第二家 供应商",
    "利兹 办公室",
    "市场部",
    "设计 团队",
    "他们的 财务 负责人",
    "波尔图 仓库",
    "合作伙伴 预览",
    "客服 小组",
    "安全 审计",
    "在座的 各位",
    "新来的 承包商",
  ],
  does: [
    "继续 推进",
    "还在 等",
    "已经 批准了",
    "想 推迟",
    "发现 有误的是",
    "问了 两次",
    "会 发给 我们",
    "付不起",
    "同意 修改",
    "一直 没有 收到",
  ],
  what: ["订单", "发票", "工单", "草稿", "合同", "报告", "货物", "申请", "会议室", "版本"],
  when: [
    "三月底 之前 完成。",
    "最晚 星期五。",
    "等 测试 全部 通过。",
    "假期 之后 再说。",
    "没有 告诉 其他人。",
    "价格 只要 一半。",
    "等 律师 看完。",
    "六月 第一周 开始。",
    "因为 日期 改了。",
    "我 觉得 没有 问题。",
  ],
  short: ["对。", "没错 就是 这样。", "我 同意。", "说得 好。", "请 继续。", "还 没有。"],
  theirShort: ["好的 那就 这样。", "可以。", "没问题。", "我 看一下。", "稍等。", "我们 都行。"],
};

/** Writes words as a line: Chinese has no spaces, the rest one between two words. */
export function lineOf(words: readonly string[]): string {
  const cjk = /[\p{Script=Han}，。]/u;
  return words.reduce((line, word) => {
    if (!line) return word;
    const joined = cjk.test(line.at(-1) ?? "") || cjk.test(word[0] ?? "");
    return joined ? line + word : `${line} ${word}`;
  }, "");
}

/** Everything both sides say in `ms` of the call, by the seed. */
export function script(
  seed: number,
  ms: number,
  spoken: Spoken,
  { systemAudio = true, overlap = 0.15 }: { systemAudio?: boolean; overlap?: number } = {},
): Word[] {
  const { next, pick } = random(seed ^ 0x5ca11);
  const words: Word[] = [];
  let number = 1000 + Math.floor(next() * 1000);
  const sentence = (source: AudioSource): string[] => {
    const chinese = spoken === "zh-CN" || (spoken === "both" && next() < 0.5);
    const say = chinese ? ZH : EN;
    if (next() < 0.15) return pick(source === "microphone" ? say.short : say.theirShort).split(" ");
    const parts = chinese
      ? [pick(say.who), pick(say.does), "第", String(++number), `号${pick(say.what)}，`]
      : [pick(say.who), pick(say.does), pick(say.what), String(++number)];
    return [...parts, pick(say.when)].join(" ").split(" ");
  };
  const end = samplesIn(ms);
  const free: Record<AudioSource, number> = { microphone: 0, system: 0 };
  let source: AudioSource = systemAudio && next() < 0.5 ? "system" : "microphone";
  let at = samplesIn(1500);
  while (at < end) {
    // One turn: a few sentences, some of them run together with hardly a breath.
    for (let left = 1 + Math.floor(next() * (next() < 0.1 ? 9 : 3)); left > 0; left--) {
      for (const text of sentence(source)) {
        words.push({ id: words.length, source, text, at });
        at += WORD;
      }
      // A breath as short as the engine cuts long speech in, or a pause.
      at += Math.round(samplesIn(next() < 0.4 ? 210 + next() * 150 : 600 + next() * 1500));
    }
    free[source] = at;
    if (systemAudio) source = source === "microphone" ? "system" : "microphone";
    const early = systemAudio && next() < overlap ? samplesIn(2000 * next()) : 0;
    const quiet = next() < 0.04 ? samplesIn(20_000 + next() * 40_000) : samplesIn(next() * 1200);
    at = Math.max(free[source], Math.round(at + quiet - early));
  }
  if (words.length > MOST_WORDS) throw new Error("More words than there are sounds for.");
  return words;
}

export const wordsOf = (words: readonly Word[], source: AudioSource): Word[] =>
  words.filter((word) => word.source === source);

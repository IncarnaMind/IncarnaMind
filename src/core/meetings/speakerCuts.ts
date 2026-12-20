import { lineKey } from "../../shared/speakers";
import { timeAt } from "../../shared/wordTimes";
import type { VoiceTurn } from "../adapters";
import type { Cue, WordTime } from "../documents/formats/vtt";

export type TimeRange = Pick<Cue, "startMs" | "endMs">;

export const overlap = (cue: TimeRange, turn: TimeRange) =>
  Math.max(0, Math.min(cue.endMs, turn.endMs) - Math.max(cue.startMs, turn.startMs));

export function mostOverlap(cue: TimeRange, turns: readonly VoiceTurn[]): number | null {
  const shared = new Map<number, { duration: number; centerDistance: number }>();
  let longest = 0;
  for (const turn of turns) {
    const ms = overlap(cue, turn);
    if (ms === 0) continue;
    const previous = shared.get(turn.voice);
    const duration = (previous?.duration ?? 0) + ms;
    let centerDistance = previous?.centerDistance ?? Infinity;
    if (turn.startMs <= cue.startMs && turn.endMs >= cue.endMs) {
      const distance = Math.abs((turn.startMs + turn.endMs - cue.startMs - cue.endMs) / 2);
      centerDistance = Math.min(centerDistance, distance);
    }
    shared.set(turn.voice, { duration, centerDistance });
    longest = Math.max(longest, duration);
  }
  const tied = [...shared].filter(([, match]) => match.duration === longest);
  if (tied.length > 1 && tied.every(([, match]) => Number.isFinite(match.centerDistance))) {
    tied.sort(([, a], [, b]) => a.centerDistance - b.centerDistance);
  }
  return tied[0]?.[0] ?? null;
}

const ONE_WORD =
  /^\s*(?:[\p{Script=Latin}\p{N}]+(?:['’][\p{Script=Latin}\p{N}]+)*|\p{Script=Han})[\p{P}\s]*$/u;
const STARTS_INSIDE_WORD = /[\p{Script=Latin}\p{N}]{2}/u;
const CLAUSE_BREAK = /[。？！；，.?!;,]/gu;
const SENTENCE_END = /[.?!。？！]/u;
const SENTENCE_SNAP_MS = 900;
const PUNCT_SNAP_MS = 1500;
const PUNCT_MIN_PART_MS = 1500;
const PUNCT_MIN_PART_CHARS = 4;

function snapToSentenceEnd(
  cue: Cue,
  before: WordTime,
  left: WordTime,
  right: WordTime,
  after: WordTime,
  boundary: number,
): WordTime {
  if (SENTENCE_END.test(cue.text.slice(left.at, right.at))) return right;
  const candidates: WordTime[] = [];
  if (
    after.at > 0 &&
    after.at < cue.text.length &&
    after.ms < cue.endMs &&
    SENTENCE_END.test(cue.text.slice(right.at, after.at)) &&
    Math.abs(after.ms - boundary) <= SENTENCE_SNAP_MS
  ) {
    candidates.push(after);
  }
  if (
    left.at > 0 &&
    left.at < cue.text.length &&
    left.ms > cue.startMs &&
    SENTENCE_END.test(cue.text.slice(before.at, left.at)) &&
    Math.abs(left.ms - boundary) <= SENTENCE_SNAP_MS
  ) {
    candidates.push(left);
  }
  if (candidates.length === 0) return right;
  candidates.sort((a, b) => Math.abs(a.ms - boundary) - Math.abs(b.ms - boundary));
  return candidates[0] as WordTime;
}

function adjacentWords(text: string, before: WordTime, after: WordTime): boolean {
  return (
    !STARTS_INSIDE_WORD.test(text.slice(Math.max(0, before.at - 1), before.at + 1)) &&
    !STARTS_INSIDE_WORD.test(text.slice(after.at - 1, after.at + 1)) &&
    ONE_WORD.test(text.slice(before.at, after.at))
  );
}

function wordAlignedCuts(
  cue: Cue,
  own: readonly VoiceTurn[],
  used: ReadonlySet<string>,
): WordTime[] {
  if (!cue.speaker || !cue.words?.length) return [];
  const cuts: (WordTime & { previousVoice: number; nextVoice: number })[] = [];
  for (const [index, next] of own.entries()) {
    const previous = own[index - 1];
    if (!previous || previous.voice === next.voice) continue;
    const boundary = (previous.endMs + next.startMs) / 2;
    const at = cue.words.findIndex((word) => word.ms >= boundary);
    const before = cue.words[at - 2];
    const left = cue.words[at - 1];
    const right = cue.words[at];
    const after = cue.words[at + 1];
    if (
      !before ||
      !left ||
      !right ||
      !after ||
      right.at <= 0 ||
      right.at >= cue.text.length ||
      before.ms < previous.startMs ||
      left.ms > previous.endMs ||
      right.ms < next.startMs ||
      after.ms >= Math.min(cue.endMs, next.endMs)
    )
      return [];
    // Overlap between the turns can still leave an exclusive word start on each side.
    if (
      own.some(
        (turn) =>
          (turn.voice !== previous.voice && turn.startMs <= left.ms && left.ms < turn.endMs) ||
          (turn.voice !== next.voice && turn.startMs <= right.ms && right.ms < turn.endMs),
      )
    )
      return [];
    // An unaligned word or a long pause leaves the speaker boundary ambiguous.
    if (
      right.ms - left.ms > 1000 ||
      !adjacentWords(cue.text, before, left) ||
      !adjacentWords(cue.text, left, right) ||
      !adjacentWords(cue.text, right, after)
    )
      return [];
    const cut = snapToSentenceEnd(cue, before, left, right, after, boundary);
    const previousCut = cuts.at(-1);
    if (
      used.has(lineKey(cut.ms, cue.speaker)) ||
      (previousCut && (cut.at <= previousCut.at || cut.ms <= previousCut.ms))
    )
      return [];
    cuts.push({ ...cut, previousVoice: previous.voice, nextVoice: next.voice });
  }
  for (const [index, cut] of cuts.entries()) {
    const before = { startMs: cuts[index - 1]?.ms ?? cue.startMs, endMs: cut.ms };
    const after = { startMs: cut.ms, endMs: cuts[index + 1]?.ms ?? cue.endMs };
    if (mostOverlap(before, own) !== cut.previousVoice || mostOverlap(after, own) !== cut.nextVoice)
      return [];
  }
  return cuts.map(({ at, ms }) => ({ at, ms }));
}

function punctuationCuts(
  cue: Cue,
  own: readonly VoiceTurn[],
  used: ReadonlySet<string>,
): WordTime[] {
  if (!cue.speaker || !cue.text.trim()) return [];
  const candidates: WordTime[] = [];
  for (const match of cue.text.matchAll(CLAUSE_BREAK)) {
    let at = (match.index ?? 0) + match[0].length;
    while (at < cue.text.length && /\s/.test(cue.text[at] ?? "")) at++;
    if (at <= 0 || at >= cue.text.length) continue;
    const ms = Math.round(timeAt(cue, at));
    if (ms > cue.startMs && ms < cue.endMs) candidates.push({ at, ms });
  }
  if (candidates.length === 0) return [];
  const cuts: WordTime[] = [];
  for (const [index, next] of own.entries()) {
    const previous = own[index - 1];
    if (!previous || previous.voice === next.voice || previous.endMs > next.startMs) continue;
    const boundary = (previous.endMs + next.startMs) / 2;
    if (boundary - cue.startMs < PUNCT_MIN_PART_MS || cue.endMs - boundary < PUNCT_MIN_PART_MS) {
      continue;
    }
    let chosen: WordTime | null = null;
    let bestDistance = PUNCT_SNAP_MS;
    for (const candidate of candidates) {
      const distance = Math.abs(candidate.ms - boundary);
      if (distance <= bestDistance) {
        bestDistance = distance;
        chosen = candidate;
      }
    }
    if (!chosen) continue;
    const previousCut = cuts.at(-1);
    const fromAt = previousCut?.at ?? 0;
    const fromMs = previousCut?.ms ?? cue.startMs;
    if (
      chosen.at <= fromAt ||
      chosen.ms <= fromMs ||
      cue.text.slice(fromAt, chosen.at).trim().length < PUNCT_MIN_PART_CHARS ||
      cue.text.slice(chosen.at).trim().length < PUNCT_MIN_PART_CHARS ||
      chosen.ms - fromMs < PUNCT_MIN_PART_MS ||
      cue.endMs - chosen.ms < PUNCT_MIN_PART_MS ||
      used.has(lineKey(chosen.ms, cue.speaker))
    )
      continue;
    cuts.push(chosen);
  }
  let kept = cuts;
  while (kept.length > 0) {
    const edges = [cue.startMs, ...kept.map((cut) => cut.ms), cue.endMs];
    const voices = edges
      .slice(0, -1)
      .map((startMs, index) => mostOverlap({ startMs, endMs: edges[index + 1] as number }, own));
    const filtered = kept.filter(
      (_cut, index) =>
        voices[index] !== null && voices[index + 1] !== null && voices[index] !== voices[index + 1],
    );
    if (filtered.length === kept.length) break;
    kept = filtered;
  }
  return kept;
}

/**
 * Splits a Transcript line where distinct voices hand off: strict word-aligned cuts come first,
 * falling back to sentence or clause punctuation within 1.5 s when every part stays at least
 * 1.5 s and 4 characters long. Empty-text lines are never split.
 */
export function speakerCuts(cue: Cue, turns: readonly VoiceTurn[], used: Set<string>): WordTime[] {
  if (!cue.speaker) return [];
  const own = turns.filter((turn) => overlap(cue, turn) > 0);
  const wordCuts = wordAlignedCuts(cue, own, used);
  const splits = wordCuts.length > 0 ? wordCuts : punctuationCuts(cue, own, used);
  for (const split of splits) used.add(lineKey(split.ms, cue.speaker));
  return splits;
}

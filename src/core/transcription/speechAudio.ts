/**
 * Pure audio-buffer helpers shared by the speech host and recognizers (#136, #1031).
 */
import { MEETING_SAMPLE_RATE } from "../adapters";

/** Long speech is cut at the middle of its quietest `QUIET_MS` in the last `CUT_SEARCH_MS` it may run. */
const QUIET_MS = 100;
const QUIET_STEP_MS = 10;
/**
 * Quiet audio is raised before speech is looked for, towards this peak, by
 * at most `MAX_GAIN` (30 dB): the detector misses a quiet voice, such as a
 * meeting app turned down. The level is the recent peak, halving each
 * `LEVEL_HALF_LIFE_MS`.
 */
const TARGET_PEAK = 0.5;
const MAX_GAIN = 30;
const LEVEL_HALF_LIFE_MS = 1500;

const samplesOf = (ms: number) => Math.round((ms * MEETING_SAMPLE_RATE) / 1000);

/** 16-bit PCM as the engines read it. */
export function toFloat(samples: Int16Array): Float32Array {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = (samples[i] as number) / 32768;
  return out;
}

/** One stream's audio raised towards `TARGET_PEAK` by its recent level (see `MAX_GAIN`), chunk by chunk. */
export function createLeveler(): (samples: Float32Array) => Float32Array {
  let recent = 0;
  return (samples) => {
    let peak = 0;
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
    const decay = 0.5 ** (samples.length / samplesOf(LEVEL_HALF_LIFE_MS));
    recent = Math.max(peak, recent * decay);
    if (recent === 0) return samples;
    const gain = Math.min(MAX_GAIN, Math.max(1, TARGET_PEAK / recent));
    if (gain === 1) return samples;
    return samples.map((sample) => Math.max(-1, Math.min(1, sample * gain)));
  };
}

/**
 * The middle of the quietest `QUIET_MS` of `samples` between sample `from` and sample `to`, the
 * latest of equals: where speech is cut. `to` when there is less than `QUIET_MS` between them.
 */
export function quietestCut(samples: Float32Array, from: number, to: number): number {
  const step = samplesOf(QUIET_STEP_MS);
  const width = Math.round(QUIET_MS / QUIET_STEP_MS);
  const steps = Math.floor(Math.min(to, samples.length) / step);
  const first = Math.max(0, Math.floor(from / step));
  if (steps - first < width) return to;
  const energy: number[] = [];
  for (let at = first; at < steps; at++) {
    let sum = 0;
    for (let i = at * step; i < (at + 1) * step; i++) sum += (samples[i] as number) ** 2;
    energy.push(sum);
  }
  let window = 0;
  let least = Number.POSITIVE_INFINITY;
  let quietest = 0;
  for (const [at, each] of energy.entries()) {
    window += each - (at >= width ? (energy[at - width] as number) : 0);
    if (at >= width - 1 && window <= least) {
      least = window;
      quietest = at - width + 1;
    }
  }
  return (first + quietest) * step + samplesOf(QUIET_MS) / 2;
}

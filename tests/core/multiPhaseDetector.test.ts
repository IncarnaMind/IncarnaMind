import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { evalCache } from "../../eval/lib/cache";
import { monoSamples } from "../../eval/lib/wav";
import { MEETING_SAMPLE_RATE } from "../../src/core/adapters";
import { withBackupPhases } from "../../src/core/transcription/multiPhaseDetector";
import { SHERPA } from "../../src/core/transcription/sherpa";
import { stretchSileroDetector } from "../../src/core/transcription/sileroVad";
import {
  createSpeechHost,
  SPEECH_PAD_MS,
  type VoiceDetector,
} from "../../src/core/transcription/speech";

const WINDOW = 512;
const BACKUP_PHASES = [Math.round(WINDOW / 3), Math.round((2 * WINDOW) / 3)] as const;
const ms = (n: number) => Math.round((n * MEETING_SAMPLE_RATE) / 1000);
const PAD_SAMPLES = ms(SPEECH_PAD_MS);
const FRAME = ms(100);

/**
 * Deterministic 512-sample windowed detector that mimics Silero's phase sensitivity (#4520):
 * it requires two consecutive windows whose mean energy meets `threshold` to open a stretch,
 * and `silenceWindows` quiet windows in a row to close it.
 */
function phaseSensitiveDetector(threshold: number, silenceWindows = 16): VoiceDetector {
  let waiting = new Float32Array(0);
  let cursor = 0;
  let active = false;
  let consecutiveSpeech = 0;
  let consecutiveSilence = 0;
  let speechStart = 0;
  let buffer: Float32Array[] = [];
  const ended: { start: number; samples: Float32Array }[] = [];

  const finish = () => {
    if (!active) return;
    const total = buffer.reduce((sum, chunk) => sum + chunk.length, 0);
    const out = new Float32Array(total);
    let at = 0;
    for (const chunk of buffer) {
      out.set(chunk, at);
      at += chunk.length;
    }
    ended.push({ start: speechStart, samples: out });
    active = false;
    consecutiveSpeech = 0;
    consecutiveSilence = 0;
    buffer = [];
  };

  const step = (frame: Float32Array) => {
    let sum = 0;
    for (const sample of frame) sum += Math.abs(sample);
    const isSpeech = sum / frame.length >= threshold;
    if (!active) {
      if (isSpeech) {
        consecutiveSpeech++;
        buffer.push(frame.slice());
        if (consecutiveSpeech === 1) speechStart = cursor;
        if (consecutiveSpeech >= 2) {
          active = true;
          consecutiveSilence = 0;
        }
      } else {
        consecutiveSpeech = 0;
        buffer = [];
      }
    } else {
      buffer.push(frame.slice());
      if (isSpeech) {
        consecutiveSilence = 0;
      } else {
        consecutiveSilence++;
        if (consecutiveSilence >= silenceWindows) {
          buffer = buffer.slice(0, buffer.length - consecutiveSilence);
          finish();
        }
      }
    }
    cursor += frame.length;
  };

  return {
    accept(samples) {
      const all = new Float32Array(waiting.length + samples.length);
      all.set(waiting);
      all.set(samples, waiting.length);
      let at = 0;
      for (; at + WINDOW <= all.length; at += WINDOW) step(all.subarray(at, at + WINDOW));
      waiting = all.slice(at);
    },
    speaking: () => active,
    next: () => ended.shift() ?? null,
    flush() {
      if (waiting.length > 0) {
        const padded = new Float32Array(WINDOW);
        padded.set(waiting);
        step(padded);
        waiting = new Float32Array(0);
      }
      finish();
    },
  };
}

function scriptedDetector(
  stretches: readonly { start: number; end: number; releaseAt: number; speakingFrom?: number }[],
): VoiceDetector {
  let received = 0;
  let emitted = 0;
  const ready: { start: number; samples: Float32Array }[] = [];
  const all: Float32Array[] = [];

  const slice = (from: number, to: number) => {
    const out = new Float32Array(to - from);
    let at = 0;
    let written = 0;
    for (const chunk of all) {
      const end = at + chunk.length;
      if (end > from && at < to) {
        const part = chunk.subarray(Math.max(0, from - at), Math.min(chunk.length, to - at));
        out.set(part, written);
        written += part.length;
      }
      at = end;
    }
    return out;
  };

  const emitDue = (force: boolean) => {
    while (emitted < stretches.length) {
      const next = stretches[emitted] as { start: number; end: number; releaseAt: number };
      if (!force && received < next.releaseAt) break;
      ready.push({ start: next.start, samples: slice(next.start, next.end) });
      emitted++;
    }
  };

  return {
    accept(samples) {
      all.push(samples.slice());
      received += samples.length;
      emitDue(false);
    },
    speaking: () =>
      stretches.some(
        (stretch, index) =>
          index >= emitted &&
          received >= (stretch.speakingFrom ?? stretch.start) &&
          received < stretch.releaseAt,
      ),
    next: () => ready.shift() ?? null,
    flush() {
      emitDue(true);
    },
  };
}

async function firstLineStartMs(
  detector: () => VoiceDetector,
  audio: Float32Array,
): Promise<number | undefined> {
  const starts: number[] = [];
  const host = createSpeechHost(
    {
      detector,
      recognizer: { decode: async () => "对，总价是80万元。" },
      longestMs: 15_000,
      close: () => {},
    },
    {
      segment: (segment) => {
        if (segment.final) starts.push(segment.startMs);
      },
      progress: () => {},
      failed: () => {},
    },
  );
  for (let at = 0; at < audio.length; at += FRAME) host.push("mic", audio.subarray(at, at + FRAME));
  await host.finish("mic");
  return starts[0];
}

describe("Backup-phase speech detection (#4520)", () => {
  test("catches a short first word at every window phase where a single detector misses it", async () => {
    // Two brief pulses (each 220 samples) spaced 512 samples apart mimic a short clipped first
    // word: when 512-sample windows straddle each pulse, two consecutive windows fail to reach
    // threshold, followed 0.4 s later by a steady phrase.
    const wordStart = ms(1000);
    const phraseStart = wordStart + ms(650);
    const audio = new Float32Array(ms(3000));
    audio.fill(0.8, wordStart, wordStart + 220);
    audio.fill(0.8, wordStart + 512, wordStart + 732);
    audio.fill(0.8, phraseStart, phraseStart + ms(600));

    const makeSingle = () => phaseSensitiveDetector(0.32);
    const makeMulti = () => withBackupPhases(makeSingle, BACKUP_PHASES, PAD_SAMPLES, WINDOW);

    let singleMisses = 0;
    let multiMisses = 0;
    for (let offset = 0; offset < WINDOW; offset += 8) {
      const deadlineMs = ((wordStart - offset) * 1000) / MEETING_SAMPLE_RATE + 250;
      const singleStart = await firstLineStartMs(makeSingle, audio.subarray(offset));
      const multiStart = await firstLineStartMs(makeMulti, audio.subarray(offset));
      if (singleStart === undefined || singleStart > deadlineMs) singleMisses++;
      if (multiStart === undefined || multiStart > deadlineMs) multiMisses++;
    }
    expect(singleMisses).toBeGreaterThan(0);
    expect(multiMisses).toBe(0);
  });

  test("preserves primary edges within SPEECH_PAD_MS, extends starts > SPEECH_PAD_MS earlier, and emits missed standalone stretches", () => {
    const scripts = [
      // Primary: hears stretch 1 at 5000..16000, misses standalone 25000..28000, hears stretch 2 at 46000..54000
      [
        { start: 5000, end: 16_000, releaseAt: 20_000 },
        { start: 46_000, end: 54_000, releaseAt: 60_000 },
      ],
      // Backup 1 (offset 171): starts stretch 1 only 1500 samples (< 4000 pad) earlier, catches standalone,
      // and starts stretch 2 at 40000 (> 4000 pad earlier than 46000)
      [
        { start: 3500 - 171, end: 16_500 - 171, releaseAt: 20_200 - 171 },
        { start: 25_000 - 171, end: 28_000 - 171, releaseAt: 31_000 - 171 },
        { start: 40_000 - 171, end: 54_200 - 171, releaseAt: 60_200 - 171 },
      ],
      // Backup 2 (offset 341): bridges into stretch 2 from 39500..41000 so primary must not emit duplicate audio
      [
        { start: 5100 - 341, end: 15_900 - 341, releaseAt: 20_000 - 341 },
        { start: 39_500 - 341, end: 41_000 - 341, releaseAt: 44_000 - 341 },
      ],
    ];
    let made = 0;
    const detector = withBackupPhases(
      () => scriptedDetector(scripts[made++] ?? []),
      BACKUP_PHASES,
      PAD_SAMPLES,
      WINDOW,
    );
    const audio = new Float32Array(70_000);
    for (let i = 0; i < audio.length; i++) audio[i] = (i % 100) / 100;
    const emitted: { start: number; end: number; firstSample: number }[] = [];
    for (let at = 0; at < audio.length; at += FRAME) {
      detector.accept(audio.subarray(at, at + FRAME));
      for (let found = detector.next(); found; found = detector.next()) {
        emitted.push({
          start: found.start,
          end: found.start + found.samples.length,
          firstSample: found.samples[0] ?? -1,
        });
      }
    }
    detector.flush();
    for (let found = detector.next(); found; found = detector.next()) {
      emitted.push({
        start: found.start,
        end: found.start + found.samples.length,
        firstSample: found.samples[0] ?? -1,
      });
    }
    expect(emitted).toEqual([
      // Primary stretch 1 kept byte-for-byte unchanged (backup was only 1500 < 4000 earlier)
      { start: 5000, end: 16_000, firstSample: audio[5000] },
      // Standalone stretch missed by primary
      { start: 25_000, end: 28_000, firstSample: audio[25_000] },
      // Primary stretch 2 extended back to 39500 via bridged backups, primary end (54000) preserved, no duplicate
      { start: 39_500, end: 54_000, firstSample: audio[39_500] },
    ]);
  });

  test("does not block a finished primary stretch when a backup starts a new stretch later", () => {
    const scripts = [
      [{ start: 1000, end: 5000, releaseAt: 9000 }],
      [
        { start: 1000 - 171, end: 5000 - 171, releaseAt: 9000 - 171 },
        { start: 12_000 - 171, end: 20_000 - 171, releaseAt: 25_000 - 171 },
      ],
      [{ start: 1000 - 341, end: 5000 - 341, releaseAt: 9000 - 341 }],
    ];
    let made = 0;
    const detector = withBackupPhases(
      () => scriptedDetector(scripts[made++] ?? []),
      BACKUP_PHASES,
      PAD_SAMPLES,
      WINDOW,
    );
    detector.accept(new Float32Array(15_000));
    const first = detector.next();
    expect(first?.start).toBe(1000);
    expect(first?.samples.length).toBe(4000);
  });

  test("releases primary stretches immediately even while a backup stays continuously speaking across pauses", async () => {
    const scripts = [
      [
        { start: ms(1000), end: ms(12_000), releaseAt: ms(12_500) },
        { start: ms(13_000), end: ms(24_000), releaseAt: ms(24_500) },
        { start: ms(25_000), end: ms(35_000), releaseAt: ms(35_500) },
      ],
      [{ start: ms(1000) - 171, end: ms(35_200) - 171, releaseAt: ms(36_000) - 171 }],
      [{ start: ms(1000) - 341, end: ms(35_200) - 341, releaseAt: ms(36_000) - 341 }],
    ];
    let made = 0;
    const segments: { startMs: number; endMs: number }[] = [];
    const host = createSpeechHost(
      {
        detector: () =>
          withBackupPhases(
            () => scriptedDetector(scripts[made++] ?? []),
            BACKUP_PHASES,
            PAD_SAMPLES,
            WINDOW,
          ),
        recognizer: { decode: async () => "ok" },
        longestMs: 15_000,
        close: () => {},
      },
      {
        segment: (segment) => {
          if (segment.final) segments.push({ startMs: segment.startMs, endMs: segment.endMs });
        },
        progress: () => {},
        failed: () => {},
      },
    );
    const audio = new Float32Array(ms(37_000));
    for (let at = 0; at < audio.length; at += FRAME)
      host.push("mic", audio.subarray(at, at + FRAME));
    await host.finish("mic");
    expect(segments).toEqual([
      { startMs: 750, endMs: 12_000 },
      { startMs: 12_750, endMs: 24_000 },
      { startMs: 24_750, endMs: 35_000 },
    ]);
  });

  test("holds a standalone backup stretch while the primary detector is speaking so sherpa-onnx lookback does not duplicate speech", () => {
    // Models the R8003 1139 s overlap: primary's stretch starts 1152 + 511 samples before its
    // first speaking() window, inside a backup stretch that just closed.
    const scripts = [
      [{ start: 13_755, end: 25_000, releaseAt: 30_000, speakingFrom: 13_755 + 1152 + 511 }],
      [{ start: 10_000 - 171, end: 14_200 - 171, releaseAt: 22_200 - 171 }],
      [],
    ];
    let made = 0;
    const detector = withBackupPhases(
      () => scriptedDetector(scripts[made++] ?? []),
      BACKUP_PHASES,
      PAD_SAMPLES,
      WINDOW,
    );
    const audio = new Float32Array(32_000);
    const emitted: { start: number; end: number }[] = [];
    for (let at = 0; at < audio.length; at += FRAME) {
      detector.accept(audio.subarray(at, at + FRAME));
      for (let found = detector.next(); found; found = detector.next()) {
        emitted.push({ start: found.start, end: found.start + found.samples.length });
      }
    }
    detector.flush();
    for (let found = detector.next(); found; found = detector.next()) {
      emitted.push({ start: found.start, end: found.start + found.samples.length });
    }
    expect(emitted).toEqual([{ start: 13_755, end: 25_000 }]);
  });

  test("releases backup-only stretches both live and on flush when no primary stretch exists", () => {
    const scripts = [
      [],
      [
        { start: 2000 - 171, end: 5000 - 171, releaseAt: 10_000 - 171 },
        { start: 14_000 - 171, end: 17_000 - 171, releaseAt: 99_999 },
      ],
      [],
    ];
    let made = 0;
    const detector = withBackupPhases(
      () => scriptedDetector(scripts[made++] ?? []),
      BACKUP_PHASES,
      PAD_SAMPLES,
      WINDOW,
    );
    detector.accept(new Float32Array(12_000));
    const live = detector.next();
    expect(live ? { start: live.start, end: live.start + live.samples.length } : null).toEqual({
      start: 2000,
      end: 5000,
    });
    detector.accept(new Float32Array(6000));
    expect(detector.next()).toBeNull();
    detector.flush();
    const atStop = detector.next();
    expect(
      atStop ? { start: atStop.start, end: atStop.start + atStop.samples.length } : null,
    ).toEqual({ start: 14_000, end: 17_000 });
  });

  test("releases a held backup stretch on flush even if another detector still reports speaking", () => {
    let made = 0;
    const alwaysSpeakingNoSegment: VoiceDetector = {
      accept: () => {},
      speaking: () => true,
      next: () => null,
      flush: () => {},
    };
    const backup = scriptedDetector([
      { start: 2000 - 171, end: 5000 - 171, releaseAt: 9000 - 171 },
    ]);
    const detector = withBackupPhases(
      () => {
        const index = made++;
        if (index === 0) return alwaysSpeakingNoSegment;
        if (index === 1) return backup;
        return scriptedDetector([]);
      },
      BACKUP_PHASES,
      PAD_SAMPLES,
      WINDOW,
    );
    detector.accept(new Float32Array(12_000));
    expect(detector.next()).toBeNull();
    detector.flush();
    const released = detector.next();
    expect(
      released ? { start: released.start, end: released.start + released.samples.length } : null,
    ).toEqual({ start: 2000, end: 5000 });
  });

  test("clamps early backup prefix at emittedEnd so a new stretch cannot re-emit already emitted audio", () => {
    const scripts = [
      [
        { start: 1000, end: 10_000, releaseAt: 10_200 },
        { start: 15_000, end: 20_000, releaseAt: 20_500 },
      ],
      [
        // Backup opens at 10_300 right after stretch 1 (emittedEnd=10_000); its estimated
        // activeStart (received - 2*512 - 171) falls before 10_000 and must be clamped to 10_000.
        { start: 10_300 - 171, end: 25_000 - 171, releaseAt: 30_000 - 171 },
      ],
      [],
    ];
    let made = 0;
    const detector = withBackupPhases(
      () => scriptedDetector(scripts[made++] ?? []),
      BACKUP_PHASES,
      PAD_SAMPLES,
      WINDOW,
    );
    const audio = new Float32Array(22_000);
    const emitted: { start: number; end: number }[] = [];
    for (let at = 0; at < audio.length; at += WINDOW) {
      detector.accept(audio.subarray(at, Math.min(audio.length, at + WINDOW)));
      for (let found = detector.next(); found; found = detector.next()) {
        emitted.push({ start: found.start, end: found.start + found.samples.length });
      }
    }
    expect(emitted).toEqual([
      { start: 1000, end: 10_000 },
      { start: 10_000, end: 20_000 },
    ]);
  });

  test("reports speaking when an unabsorbed backup runs past minEarlierSamples while primary is silent", () => {
    const scripts = [[], [{ start: 1000 - 171, end: 20_000 - 171, releaseAt: 30_000 - 171 }], []];
    let made = 0;
    const detector = withBackupPhases(
      () => scriptedDetector(scripts[made++] ?? []),
      BACKUP_PHASES,
      PAD_SAMPLES,
      WINDOW,
    );
    detector.accept(new Float32Array(2000));
    expect(detector.speaking()).toBe(false);
    detector.accept(new Float32Array(6000));
    expect(detector.speaking()).toBe(true);
  });

  test("trims sample history past 30 s so memory stays bounded on long meetings", () => {
    const scripts = [
      [{ start: ms(33_000), end: ms(34_000), releaseAt: ms(34_500) }],
      [{ start: ms(1000) - 171, end: ms(36_000) - 171, releaseAt: ms(40_000) - 171 }],
      [],
    ];
    let made = 0;
    const detector = withBackupPhases(
      () => scriptedDetector(scripts[made++] ?? []),
      BACKUP_PHASES,
      PAD_SAMPLES,
      WINDOW,
    );
    const chunk = new Float32Array(FRAME);
    let emitted: { start: number; end: number } | null = null;
    for (let at = 0; at < ms(35_000); at += FRAME) {
      detector.accept(chunk);
      const found = detector.next();
      if (found) emitted = { start: found.start, end: found.start + found.samples.length };
    }
    expect(emitted).not.toBeNull();
    // 30 s history bound keeps the start near 34.5 s - 30 s = 4.5 s, never back at 1 s.
    expect(emitted?.start).toBeGreaterThanOrEqual(ms(4000));
    expect(emitted?.end).toBe(ms(34_000));
  });

  test("does not drop the trailing part at Stop when a held backup stretch releases after cutSpeech with decoding behind", async () => {
    const scripts = [
      // Primary starts at 8.6 s and stays speaking past longestMs (15 s) until Stop at 25 s.
      [{ start: ms(8600), end: ms(25_000), releaseAt: ms(99_000) }],
      // Backup catches a short word 8.0..8.2 s and closes at 8.7 s while primary is already speaking,
      // so it is held until primary flushes at Stop.
      [{ start: ms(8000) - 171, end: ms(8200) - 171, releaseAt: ms(8700) - 171 }],
      [],
    ];
    let made = 0;
    const gate = Promise.withResolvers<void>();
    const decoded: { startMs: number; endMs: number; text: string }[] = [];
    let calls = 0;
    const host = createSpeechHost(
      {
        detector: () =>
          withBackupPhases(
            () => scriptedDetector(scripts[made++] ?? []),
            BACKUP_PHASES,
            PAD_SAMPLES,
            WINDOW,
          ),
        recognizer: {
          decode: async (samples) => {
            const call = ++calls;
            // Hold the first cut's decode in flight until Stop has flushed the stream.
            if (call === 1) await gate.promise;
            return `part-${call} (${Math.round((samples.length * 1000) / MEETING_SAMPLE_RATE)}ms)`;
          },
        },
        longestMs: 15_000,
        close: () => {},
      },
      {
        segment: (segment) => {
          if (segment.final) {
            decoded.push({ startMs: segment.startMs, endMs: segment.endMs, text: segment.text });
          }
        },
        progress: () => {},
        failed: () => {},
      },
    );
    const audio = new Float32Array(ms(25_000));
    for (let at = 0; at < audio.length; at += FRAME) {
      host.push("mic", audio.subarray(at, at + FRAME));
    }
    const finished = host.finish("mic");
    gate.resolve();
    await finished;
    expect(decoded).toHaveLength(2);
    expect(decoded[0]?.endMs).toBe(decoded[1]?.startMs);
    expect(decoded[1]?.endMs).toBe(25_000);
    const tailMs = Math.round(25_000 - (decoded[1]?.startMs ?? 0));
    expect(tailMs).toBeGreaterThan(2000);
    expect(decoded[1]?.text).toMatch(new RegExp(`${tailMs}ms`));
  });

  test("does not drop a second stretch starting at cutAt when an earlier stretch ended before the cut and decoding is behind at Stop (#4843)", async () => {
    const stretches = [
      // Speech starts at 1.0 s (stream.speech.start = 0.6 s), cutSpeech cuts at 15.55 s, then this
      // stretch closes at 16.0 s having ended at 15.4 s (before cutAt) -> queues an empty final at 15.55 s.
      { start: ms(1000), end: ms(15_400), releaseAt: ms(16_000) },
      // Next stretch starts within SPEECH_PAD_MS of cutAt, so its padded start also clamps to 15.55 s.
      { start: ms(15_650), end: ms(17_000), releaseAt: ms(99_000) },
    ];
    const gate = Promise.withResolvers<void>();
    const decoded: { id: number; startMs: number; endMs: number; text: string }[] = [];
    let calls = 0;
    const host = createSpeechHost(
      {
        detector: () => scriptedDetector(stretches),
        recognizer: {
          decode: async (samples) => {
            const call = ++calls;
            if (call === 1) await gate.promise;
            return `part-${call} (${Math.round((samples.length * 1000) / MEETING_SAMPLE_RATE)}ms)`;
          },
        },
        longestMs: 15_000,
        close: () => {},
      },
      {
        segment: (segment) => {
          if (segment.final) {
            decoded.push({
              id: segment.id,
              startMs: segment.startMs,
              endMs: segment.endMs,
              text: segment.text,
            });
          }
        },
        progress: () => {},
        failed: () => {},
      },
    );
    const audio = new Float32Array(ms(17_000));
    for (let at = 0; at < audio.length; at += FRAME) {
      host.push("mic", audio.subarray(at, at + FRAME));
    }
    const finished = host.finish("mic");
    gate.resolve();
    await finished;
    const spoken = decoded.filter((segment) => segment.endMs > segment.startMs);
    expect(spoken).toHaveLength(2);
    expect(spoken[0]?.endMs).toBe(15_550);
    expect(spoken[1]?.startMs).toBe(15_550);
    expect(spoken[1]?.endMs).toBe(17_000);
    expect(spoken[1]?.text).toMatch(/1450ms/);
  });

  test("skips a held backup stretch ending exactly at cutAt so it does not steal the trailing stretch id or live words (#4843)", async () => {
    const cutAt = ms(8000) - 7 * WINDOW - 171 + ms(14_950);
    const cutAtMs = (cutAt * 1000) / MEETING_SAMPLE_RATE;
    const scripts = [
      // Primary starts at 22.8 s (after cutAt) and stays speaking until Stop at 25 s.
      [{ start: ms(22_800), end: ms(25_000), releaseAt: ms(99_000) }],
      // Backup speaks from 8.0 s and ends at exact cutAt, closing at 23.3 s while primary is
      // speaking so it is held until flush alongside primary.
      [{ start: ms(8000) - 171, end: cutAt - 171, releaseAt: ms(23_300) - 171 }],
      [],
    ];
    let made = 0;
    let liveCount = 0;
    const finals: { id: number; startMs: number; endMs: number; text: string; words?: number }[] =
      [];
    const partials: { id: number; startMs: number; text: string }[] = [];
    const host = createSpeechHost(
      {
        detector: () =>
          withBackupPhases(
            () => scriptedDetector(scripts[made++] ?? []),
            BACKUP_PHASES,
            PAD_SAMPLES,
            WINDOW,
          ),
        live: () => {
          const idx = ++liveCount;
          return {
            hear: () => `live-${idx}`,
            end: () => `live-${idx}`,
            timedWords: () => [{ text: `live-${idx}`, ms: 100 }],
          };
        },
        recognizer: {
          decode: async (samples) =>
            `final (${Math.round((samples.length * 1000) / MEETING_SAMPLE_RATE)}ms)`,
        },
        longestMs: 15_000,
        close: () => {},
      },
      {
        segment: (segment) => {
          if (segment.final) {
            finals.push({
              id: segment.id,
              startMs: segment.startMs,
              endMs: segment.endMs,
              text: segment.text,
              words: segment.words?.length,
            });
          } else {
            partials.push({ id: segment.id, startMs: segment.startMs, text: segment.text });
          }
        },
        progress: () => {},
        failed: () => {},
      },
    );
    const audio = new Float32Array(ms(25_000));
    for (let at = 0; at < audio.length; at += FRAME) {
      host.push("mic", audio.subarray(at, at + FRAME));
    }
    await host.finish("mic");
    expect(finals).toHaveLength(2);
    expect(finals[0]?.endMs).toBe(cutAtMs);
    expect(finals[1]?.startMs).toBe(cutAtMs);
    expect(finals[1]?.endMs).toBe(25_000);
    expect(finals[1]?.id).toBe(2);
    expect(finals[1]?.words).toBe(1);
    expect(partials.some((partial) => partial.text.includes("live-2"))).toBe(true);
  });

  test("keeps the recovered prefix of a long line starting within half a second of the previous stretch without overlapping it (#4843)", async () => {
    const scripts = [
      [
        { start: ms(1000), end: ms(5000), releaseAt: ms(5500), speakingFrom: ms(1100) },
        { start: ms(5450), end: ms(23_450), releaseAt: ms(23_950), speakingFrom: ms(5550) },
      ],
      [
        {
          start: ms(5050) - 171,
          end: ms(23_450) - 171,
          releaseAt: ms(23_950) - 171,
          speakingFrom: ms(5200) - 171,
        },
      ],
      [],
    ];
    let made = 0;
    const finals: { startMs: number; endMs: number }[] = [];
    const host = createSpeechHost(
      {
        detector: () =>
          withBackupPhases(
            () => scriptedDetector(scripts[made++] ?? []),
            BACKUP_PHASES,
            PAD_SAMPLES,
            WINDOW,
          ),
        recognizer: { decode: async () => "line" },
        longestMs: 15_000,
        close: () => {},
      },
      {
        segment: (segment) => {
          if (segment.final && segment.endMs > segment.startMs) {
            finals.push({ startMs: segment.startMs, endMs: segment.endMs });
          }
        },
        progress: () => {},
        failed: () => {},
      },
    );
    const audio = new Float32Array(ms(24_500));
    for (let at = 0; at < audio.length; at += FRAME) {
      host.push("mic", audio.subarray(at, at + FRAME));
    }
    await host.finish("mic");
    expect(finals).toHaveLength(3);
    expect(finals[0]?.endMs).toBe(5000);
    expect(finals[1]?.startMs).toBeGreaterThanOrEqual(5000);
    expect(finals[1]?.startMs).toBeLessThanOrEqual(5050);
    expect(finals[2]?.startMs).toBe(finals[1]?.endMs);
    expect(finals[2]?.endMs).toBe(23_450);
  });
});

const EVAL_VAD = join(evalCache(), "models", "silero-vad-v5", "silero_vad_v5.onnx");
const CLEAN_FIXTURE = fileURLToPath(
  new URL("../fixtures/speech/short-first-words-zh.wav", import.meta.url),
);

describe.runIf(existsSync(EVAL_VAD))("Real Silero backup-phase detection (#4520)", () => {
  test("never misses the short first word on short-first-words-zh.wav across 64 offsets", {
    timeout: 180_000,
  }, async () => {
    const sherpa = await SHERPA.load();
    const detector = () => stretchSileroDetector(sherpa, EVAL_VAD);
    const speech = monoSamples(await readFile(CLEAN_FIXTURE), CLEAN_FIXTURE).subarray(0, ms(4000));
    const silenceMs = 7000;
    const wordEndMs = 1300;
    for (const gain of [1, 4]) {
      const audio = new Float32Array(ms(silenceMs) + speech.length);
      for (let i = 0; i < speech.length; i++) {
        audio[ms(silenceMs) + i] = Math.max(-1, Math.min(1, (speech[i] ?? 0) * gain));
      }
      const lost: number[] = [];
      for (let offset = 0; offset < WINDOW; offset += 8) {
        const start = await firstLineStartMs(detector, audio.subarray(offset));
        const deadline = silenceMs + wordEndMs - (offset * 1000) / MEETING_SAMPLE_RATE;
        if (start === undefined || start > deadline) lost.push(offset);
      }
      expect(lost, `gain ${gain}`).toEqual([]);
    }
  });
});

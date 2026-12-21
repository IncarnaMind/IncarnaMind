import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { evalCache } from "../../eval/lib/cache";
import { encodeWav, monoSamples, toPcm16 } from "../../eval/lib/wav";
import { MEETING_SAMPLE_RATE } from "../../src/core/adapters";
import type { Cue } from "../../src/core/documents/formats/vtt";
import { speakerLabels } from "../../src/core/meetings/speakerPass";
import { createSherpaSeparator } from "../../src/core/transcription/diarization";
import { SPEAKER_UNKNOWN, speakerOf } from "../../src/shared/speakers";

const SEG_MODEL = join(evalCache(), "models", "pyannote-segmentation-3.0", "model.int8.onnx");
const EMB_MODEL = join(
  evalCache(),
  "models",
  "3dspeaker-campplus-zh-en",
  "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
);
const TWO_VOICES = fileURLToPath(new URL("../fixtures/speech/two-voices.wav", import.meta.url));
const SHORT_ZH = fileURLToPath(
  new URL("../fixtures/speech/short-first-words-zh.wav", import.meta.url),
);

const at = (seconds: number) => Math.round(seconds * MEETING_SAMPLE_RATE);
const ms = (samples: number) => Math.round((samples / MEETING_SAMPLE_RATE) * 1000);

function concat(...parts: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const baseCues = (): Cue[] => [
  {
    startMs: 165,
    endMs: 14_400,
    text: "Four score and seven years ago ...",
    speaker: SPEAKER_UNKNOWN,
  },
  {
    startMs: 15_145,
    endMs: 22_645,
    text: "Thank you. Our next meeting ...",
    speaker: SPEAKER_UNKNOWN,
  },
];

describe.runIf(existsSync(SEG_MODEL) && existsSync(EMB_MODEL))(
  "Short final words in a room Meeting (#3708)",
  { timeout: 120_000 },
  () => {
    const base = monoSamples(readFileSync(TWO_VOICES), TWO_VOICES);
    const thirdVoice = monoSamples(readFileSync(SHORT_ZH), SHORT_ZH);
    const model = { segmentation: SEG_MODEL, embedding: EMB_MODEL, threads: 4 };

    async function runCase(samples: Float32Array, cues: readonly Cue[]) {
      const separate = await createSherpaSeparator();
      const folder = mkdtempSync(join(tmpdir(), "incarnamind-3708-"));
      try {
        const wavPath = join(folder, "recording.wav");
        writeFileSync(wavPath, encodeWav(toPcm16(samples)));
        const spans = cues.map(({ startMs, endMs }) => ({ startMs, endMs }));
        const turnsWithoutSpans = separate({ parts: [{ path: wavPath, offsetMs: 0 }], model });
        const turnsWithSpans = separate({
          parts: [{ path: wavPath, offsetMs: 0 }],
          model,
          spans,
        });
        const labelsWithoutSpans = speakerLabels(cues, turnsWithoutSpans, false);
        const labelsWithSpans = speakerLabels(cues, turnsWithSpans, false);
        const mapLabels = (labels: ReturnType<typeof speakerLabels>) =>
          cues.map((cue) => speakerOf(labels, cue.startMs, cue.speaker ?? SPEAKER_UNKNOWN));
        return {
          withoutSpans: mapLabels(labelsWithoutSpans),
          withSpans: mapLabels(labelsWithSpans),
          splitsWithoutSpans: labelsWithoutSpans?.splits,
          splitsWithSpans: labelsWithSpans?.splits,
        };
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }

    test("returning speaker's clipped final word never invents Speaker 3 or silently takes Speaker 2", async () => {
      for (const appended of [8800, 11_520, 11_600, 14_400]) {
        const samples = concat(base, base.subarray(0, appended));
        const cues: Cue[] = [
          ...baseCues(),
          { startMs: 23_941, endMs: ms(samples.length), text: "Four.", speaker: SPEAKER_UNKNOWN },
        ];
        const result = await runCase(samples, cues);
        for (const assigned of [result.withoutSpans, result.withSpans]) {
          expect(assigned.slice(0, 2), `N=${appended}`).toEqual(["Speaker 1", "Speaker 2"]);
          expect(["Speaker 1", SPEAKER_UNKNOWN], `N=${appended}`).toContain(assigned[2]);
        }
        expect(result.splitsWithoutSpans).toBeUndefined();
        expect(result.splitsWithSpans).toBeUndefined();
      }

      // When enough of the returning speaker's word is present, it attributes to Speaker 1.
      const enough = concat(base, base.subarray(0, 20_000));
      const enoughCues: Cue[] = [
        ...baseCues(),
        {
          startMs: 23_941,
          endMs: ms(enough.length),
          text: "Four score.",
          speaker: SPEAKER_UNKNOWN,
        },
      ];
      const attributed = await runCase(enough, enoughCues);
      expect(attributed.withoutSpans).toEqual(["Speaker 1", "Speaker 2", "Speaker 1"]);
      expect(attributed.withSpans).toEqual(["Speaker 1", "Speaker 2", "Speaker 1"]);
    });

    test("unseen short words from the same person stay unidentified when weak and match when supported, without inventing Speaker 3", async () => {
      // Remove Speaker 1's closing words from turn 1 so the final cue shares no waveform with turn 1.
      const v1Shortened = concat(base.subarray(0, at(13.4)), base.subarray(at(14.4)));
      const tailStartMs = ms(v1Shortened.length);

      for (const [sliceFrom, sliceTo, text] of [
        [13.85, 14.35, "equal."],
        [13.55, 14.35, "created equal."],
      ] as const) {
        const tail = base.subarray(at(sliceFrom), at(sliceTo));
        const cues: Cue[] = [
          { startMs: 165, endMs: 13_400, text: "Four score ...", speaker: SPEAKER_UNKNOWN },
          { startMs: 14_145, endMs: 21_645, text: "Thank you ...", speaker: SPEAKER_UNKNOWN },
          {
            startMs: tailStartMs,
            endMs: tailStartMs + ms(tail.length),
            text,
            speaker: SPEAKER_UNKNOWN,
          },
        ];
        const result = await runCase(concat(v1Shortened, tail), cues);
        for (const assigned of [result.withoutSpans, result.withSpans]) {
          expect(assigned.slice(0, 2), text).toEqual(["Speaker 1", "Speaker 2"]);
          expect(["Speaker 1", SPEAKER_UNKNOWN], text).toContain(assigned[2]);
        }
      }

      // Unseen 700 ms phrase from Speaker 2 with a clear voiceprint attributes to Speaker 2.
      const v2Shortened = concat(base.subarray(0, at(21.7)), new Float32Array(at(1.2)));
      const v2TailStartMs = ms(v2Shortened.length);
      const v2Tail = base.subarray(at(21.9), at(22.6));
      const v2Result = await runCase(concat(v2Shortened, v2Tail), [
        { startMs: 165, endMs: 14_400, text: "Four score ...", speaker: SPEAKER_UNKNOWN },
        { startMs: 15_145, endMs: 21_700, text: "Thank you ...", speaker: SPEAKER_UNKNOWN },
        {
          startMs: v2TailStartMs,
          endMs: v2TailStartMs + ms(v2Tail.length),
          text: "questions.",
          speaker: SPEAKER_UNKNOWN,
        },
      ]);
      expect(v2Result.withoutSpans).toEqual(["Speaker 1", "Speaker 2", "Speaker 2"]);
      expect(v2Result.withSpans).toEqual(["Speaker 1", "Speaker 2", "Speaker 2"]);
    });

    test("a genuine brief third speaker gets Speaker 3 once enough speech is present, and stays unidentified when too short", async () => {
      // 400 ms single word from a 3rd speaker: too little evidence, must not be misattributed to Speaker 2.
      const tooShort = thirdVoice.subarray(at(0.95), at(1.35));
      const shortResult = await runCase(concat(base, tooShort), [
        ...baseCues(),
        {
          startMs: ms(base.length),
          endMs: ms(base.length + tooShort.length),
          text: "对。",
          speaker: SPEAKER_UNKNOWN,
        },
      ]);
      expect(shortResult.withoutSpans).toEqual(["Speaker 1", "Speaker 2", SPEAKER_UNKNOWN]);
      expect(shortResult.withSpans).toEqual(["Speaker 1", "Speaker 2", SPEAKER_UNKNOWN]);

      // 1.2 s and 2.0 s from the same 3rd speaker: enough evidence to introduce Speaker 3.
      for (const [endSec, text] of [
        [2.9, "总价是八十"],
        [3.7, "总价是八十万元。"],
      ] as const) {
        const clip = thirdVoice.subarray(at(1.7), at(endSec));
        const result = await runCase(concat(base, clip), [
          ...baseCues(),
          {
            startMs: ms(base.length),
            endMs: ms(base.length + clip.length),
            text,
            speaker: SPEAKER_UNKNOWN,
          },
        ]);
        expect(result.withoutSpans, text).toEqual(["Speaker 1", "Speaker 2", "Speaker 3"]);
        expect(result.withSpans, text).toEqual(["Speaker 1", "Speaker 2", "Speaker 3"]);
      }
    });

    test("a silent ending keeps two speakers intact and leaves a trailing cue over silence unidentified", async () => {
      const noCue = await runCase(concat(base, new Float32Array(at(1.0))), baseCues());
      expect(noCue.withoutSpans).toEqual(["Speaker 1", "Speaker 2"]);
      expect(noCue.withSpans).toEqual(["Speaker 1", "Speaker 2"]);

      const silentCue = await runCase(concat(base, new Float32Array(at(0.5))), [
        ...baseCues(),
        { startMs: 23_900, endMs: 24_276, text: "...", speaker: SPEAKER_UNKNOWN },
      ]);
      expect(silentCue.withoutSpans).toEqual(["Speaker 1", "Speaker 2", SPEAKER_UNKNOWN]);
      expect(silentCue.withSpans).toEqual(["Speaker 1", "Speaker 2", SPEAKER_UNKNOWN]);
    });
  },
);

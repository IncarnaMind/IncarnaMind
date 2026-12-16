import { afterEach, describe, expect, test, vi } from "vitest";
import { MEETING_SAMPLE_RATE, type SpeechSegment } from "../../src/core/adapters";
import { createSpeechHost, type SpeechEngine } from "../../src/core/transcription/speech";
import {
  skippedSpeechSpan,
  transcriptionThreads,
} from "../../src/core/transcription/speechRecovery";
import type { HeardWord } from "../../src/shared/wordTimes";

let decodeCalls: Float32Array[] = [];
let answer: (samples: Float32Array) => string = () => "";

vi.mock("sherpa-onnx-node", () => ({
  default: {
    OfflineRecognizer: {
      createAsync: async () => ({
        createStream: () => {
          let held: Float32Array = new Float32Array(0);
          return {
            acceptWaveform: ({ samples }: { samples: Float32Array }) => {
              held = samples;
            },
            setOption: () => {},
            get samples() {
              return held;
            },
            handle: {},
          };
        },
        decodeAsync: async (stream: { samples: Float32Array }) => {
          decodeCalls.push(stream.samples);
          return { lang: "", text: answer(stream.samples), tokens: [] };
        },
      }),
    },
    OnlineRecognizer: class {},
    Vad: class {},
    OfflineSpeakerDiarization: class {},
    SpeakerEmbeddingExtractor: class {},
  },
}));

vi.mock("sherpa-onnx-node/addon.js", () => ({
  default: {
    getOfflineStreamResultAsJson: () => "",
    getOnlineStreamResultAsJson: () => "",
    offlineStreamSetOption: () => {},
  },
}));

const { createSherpaEngine } = await import("../../src/core/transcription/sherpa");

const MODEL = {
  engine: "qwen3-asr",
  files: { convFrontend: "a", encoder: "b", decoder: "c", tokenizer: "d" },
  vad: "v",
  threads: 2,
};

const SPEAKER_ONE =
  "Conceived in liberty, and dedicated to the proposition that all men are created equal.";
const SPEAKER_TWO =
  "Thank you. Our next meeting is on Thursday morning, and I will send the agenda tonight. Please read both reports before then.";

/** Streaming-model words for a 12.46 s two-speaker handoff at 6.6 s (same shape as #1741). */
function handoffHeardWords(offsetMs = 0): HeardWord[] {
  const first = SPEAKER_ONE.replace(/[.,]/g, "").split(" ");
  const second = SPEAKER_TWO.replace(/[.,]/g, "").split(" ");
  return [
    ...first.map((text, index) => ({ text, ms: offsetMs + 250 + index * 420 })),
    ...second.map((text, index) => ({ text, ms: offsetMs + 6626 + index * 250 })),
  ];
}

/** 12.46 s buffer with a quiet handoff dip at 6.6 s so `quietestCut` splits between speakers. */
function handoffAudio(): Float32Array {
  const samples = new Float32Array(Math.round(12.462 * MEETING_SAMPLE_RATE));
  samples.fill(0.2);
  const dipStart = Math.round(6.55 * MEETING_SAMPLE_RATE);
  const dipEnd = Math.round(6.7 * MEETING_SAMPLE_RATE);
  samples.fill(0.001, dipStart, dipEnd);
  return samples;
}

describe("Speech decoding recovery and live backlog bounds (#1741)", () => {
  afterEach(() => {
    decodeCalls = [];
    answer = () => "";
  });

  // protects=when Qwen3-ASR skips the first speaker of a long stretch that the streaming model heard live, createSherpaEngine splits at the quietest cut in the middle fifth and recovers both speakers; fails_when=Speaker 1 is silently dropped or a healthy single-pass decode pays an extra retry.
  test("recovers a skipped leading speaker by retrying in two parts when live words span the full stretch", async () => {
    const engine = await createSherpaEngine(MODEL);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const full = handoffAudio();
    const heard = handoffHeardWords();

    let call = 0;
    answer = (samples) => {
      call++;
      if (call === 1 && samples.length === full.length) return SPEAKER_TWO;
      return call === 2 ? SPEAKER_ONE : SPEAKER_TWO;
    };

    const recovered = await engine.recognizer.decode(full, "meeting-1:microphone", [], heard);
    expect(recovered).toBe(`${SPEAKER_ONE} ${SPEAKER_TWO}`);
    expect(decodeCalls).toHaveLength(3);

    // Healthy reading with both speakers present does not retry.
    decodeCalls = [];
    answer = () => `${SPEAKER_ONE} ${SPEAKER_TWO}`;
    const healthy = await engine.recognizer.decode(full, "meeting-1:microphone", [], heard);
    expect(healthy).toBe(`${SPEAKER_ONE} ${SPEAKER_TWO}`);
    expect(decodeCalls).toHaveLength(1);
    warned.mockRestore();
  });

  // protects=a two-part retry only replaces the first reading when it recovers substantial real speech, never on a short stretch or a looping/empty retry.
  test("recovers a skipped trailing speaker and rejects retries that do not add real speech", async () => {
    const engine = await createSherpaEngine(MODEL);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const full = handoffAudio();
    const heard = handoffHeardWords();

    let call = 0;
    answer = () => {
      call++;
      if (call === 1) return SPEAKER_ONE;
      return call === 2 ? SPEAKER_ONE : SPEAKER_TWO;
    };
    expect(await engine.recognizer.decode(full, "meeting-2:microphone", [], heard)).toBe(
      `${SPEAKER_ONE} ${SPEAKER_TWO}`,
    );

    // Retry that recovers no extra words keeps the first reading.
    decodeCalls = [];
    answer = () => SPEAKER_TWO;
    expect(await engine.recognizer.decode(full, "meeting-3:microphone", [], heard)).toBe(
      SPEAKER_TWO,
    );

    // Short stretch under 6 s never triggers skippedSpeechSpan.
    expect(skippedSpeechSpan(SPEAKER_TWO, new Float32Array(5 * MEETING_SAMPLE_RATE), heard)).toBe(
      false,
    );
    // Leading silence (not active speech) before 6.6 s does not falsely trigger.
    const quietLead = handoffAudio();
    quietLead.fill(0, 0, Math.round(6.5 * MEETING_SAMPLE_RATE));
    expect(skippedSpeechSpan(SPEAKER_TWO, quietLead, heard)).toBe(false);
    // Even if the streaming model emitted only Speaker 2 starting at 6.6 s, active speech energy in
    // 0..6.6 s still triggers recovery.
    const secondSpeakerOnly = heard.filter((word) => word.ms >= 6600);
    expect(skippedSpeechSpan(SPEAKER_TWO, full, secondSpeakerOnly)).toBe(true);
    warned.mockRestore();
  });

  // protects=createSpeechHost passes stream-shifted live timedWords into Recognizer.decode so the recognizer can compare its reading against what the streaming model heard.
  test("SpeechHost passes stretch-relative live timedWords to Recognizer.decode", async () => {
    const received: (readonly HeardWord[] | undefined)[] = [];
    const segments: SpeechSegment[] = [];
    const offsetSamples = Math.round(1.0 * MEETING_SAMPLE_RATE);
    const stretchSamples = Math.round(12.0 * MEETING_SAMPLE_RATE);
    let emitted = false;
    let flushed = false;
    const engine: SpeechEngine = {
      longestMs: 15_000,
      detector: () => ({
        accept: () => {},
        speaking: () => !flushed,
        next: () => {
          if (!flushed || emitted) return null;
          emitted = true;
          return { start: offsetSamples, samples: new Float32Array(stretchSamples) };
        },
        flush: () => {
          flushed = true;
        },
      }),
      live: () => ({
        hear: () => `${SPEAKER_ONE} ${SPEAKER_TWO}`,
        end: () => `${SPEAKER_ONE} ${SPEAKER_TWO}`,
        timedWords: () => handoffHeardWords(0),
      }),
      recognizer: {
        decode: async (_samples, _stream, _words, heardWords) => {
          received.push(heardWords);
          return `${SPEAKER_ONE} ${SPEAKER_TWO}`;
        },
      },
      close: () => {},
    };
    const host = createSpeechHost(engine, {
      segment: (seg) => segments.push(seg),
      progress: () => {},
      failed: () => {},
    });
    host.push("mic", new Float32Array(offsetSamples + stretchSamples));
    await host.finish("mic");

    expect(received).toHaveLength(1);
    const words = received[0] ?? [];
    expect(words.length).toBeGreaterThan(20);
    // Relative timestamps start near 0, not shifted by the 1 s lead-in.
    expect(words[0]?.ms).toBeLessThan(1_000);
    expect(words.at(-1)?.ms).toBeGreaterThan(10_000);
  });

  // protects=3-core machines (such as hosted macOS runners) use 2 decoding threads instead of 1 while leaving a core for capture and the app, and 4+ core machines keep their existing two-core reserve.
  test("transcriptionThreads gives 3-core machines 2 threads and preserves 4+ core sizing", () => {
    expect(transcriptionThreads(1)).toBe(1);
    expect(transcriptionThreads(2)).toBe(1);
    expect(transcriptionThreads(3)).toBe(2);
    expect(transcriptionThreads(4)).toBe(2);
    expect(transcriptionThreads(5)).toBe(3);
    expect(transcriptionThreads(6)).toBe(4);
    expect(transcriptionThreads(12)).toBe(4);
  });
});

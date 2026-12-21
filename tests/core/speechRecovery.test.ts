import { afterEach, describe, expect, test, vi } from "vitest";
import { MEETING_SAMPLE_RATE, type SpeechSegment } from "../../src/core/adapters";
import { createSpeechHost, type SpeechEngine } from "../../src/core/transcription/speech";
import {
  shouldKeepPartsRecovery,
  skippedSpeechSpan,
  transcriptionThreads,
} from "../../src/core/transcription/speechRecovery";
import type { HeardWord } from "../../src/shared/wordTimes";

type Options = Record<string, string>;
let decodeCalls: { samples: Float32Array; options: Options }[] = [];
let answer: (samples: Float32Array, options: Options) => string = () => "";

vi.mock("sherpa-onnx-node", () => ({
  default: {
    OfflineRecognizer: {
      createAsync: async () => ({
        createStream: () => {
          let held: Float32Array = new Float32Array(0);
          const options: Options = {};
          return {
            acceptWaveform: ({ samples }: { samples: Float32Array }) => {
              held = samples;
            },
            setOption: (key: string, value: string) => {
              options[key] = value;
            },
            get reading() {
              return { samples: held, options };
            },
            handle: {},
          };
        },
        decodeAsync: async (stream: { reading: { samples: Float32Array; options: Options } }) => {
          const { samples, options } = stream.reading;
          decodeCalls.push({ samples, options: { ...options } });
          return { lang: "", text: answer(samples, options), tokens: [] };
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
const CHINESE_ONE = "我们先确认一下这个季度的采购预算和交付时间安排。";
const CHINESE_TWO = "好的，今天下午三点我把更新后的合同草案发给大家审阅。";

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

const audio = (seconds: number) => new Float32Array(Math.round(seconds * MEETING_SAMPLE_RATE));

describe("Speech decoding recovery and live backlog bounds (#1741)", () => {
  afterEach(() => {
    decodeCalls = [];
    answer = () => "";
  });

  // protects=when Qwen3-ASR skips the first speaker of a long stretch that the streaming model heard live, createSherpaEngine splits at the quietest cut in the middle fifth, logs one distinct kept line without spoken words, and recovers both speakers; fails_when=Speaker 1 is silently dropped, the shared log line is used, or a healthy single-pass decode pays an extra retry.
  test("recovers a skipped leading speaker and logs one distinct line when kept", async () => {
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
    expect(warned.mock.calls).toEqual([
      [
        "A stretch that skipped live speech was retried in two parts.",
        expect.objectContaining({ outcome: "kept", seconds: 12.5 }),
      ],
    ]);
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/liberty|Thursday|agenda/);

    // Healthy reading with both speakers present does not retry or warn.
    decodeCalls = [];
    warned.mockClear();
    answer = () => `${SPEAKER_ONE} ${SPEAKER_TWO}`;
    const healthy = await engine.recognizer.decode(full, "meeting-1:microphone", [], heard);
    expect(healthy).toBe(`${SPEAKER_ONE} ${SPEAKER_TWO}`);
    expect(decodeCalls).toHaveLength(1);
    expect(warned).not.toHaveBeenCalled();
    warned.mockRestore();
  });

  // protects=opening and closing anchors are checked independently so a missing last live word never turns off leading-skip detection, and a missing first live word never turns off trailing-skip detection (#1741).
  test("checks opening and closing anchors separately when one end of live words is missing", async () => {
    const engine = await createSherpaEngine(MODEL);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const full = handoffAudio();
    const heard = handoffHeardWords();

    // Drop the last live word ("then") so the closing pair ("before then") cannot match.
    const missingLastWord = heard.slice(0, -1);
    expect(skippedSpeechSpan(SPEAKER_TWO, full, missingLastWord)).toBe(true);

    let call = 0;
    answer = () => {
      call++;
      if (call === 1) return SPEAKER_TWO;
      return call === 2 ? SPEAKER_ONE : SPEAKER_TWO;
    };
    expect(
      await engine.recognizer.decode(full, "meeting-open-anchor:microphone", [], missingLastWord),
    ).toBe(`${SPEAKER_ONE} ${SPEAKER_TWO}`);

    // Drop the first live word ("Conceived") so the opening pair cannot match on a skipped tail.
    const missingFirstWord = heard.slice(1);
    expect(skippedSpeechSpan(SPEAKER_ONE, full, missingFirstWord)).toBe(true);

    call = 0;
    answer = () => {
      call++;
      if (call === 1) return SPEAKER_ONE;
      return call === 2 ? SPEAKER_ONE : SPEAKER_TWO;
    };
    expect(
      await engine.recognizer.decode(full, "meeting-close-anchor:microphone", [], missingFirstWord),
    ).toBe(`${SPEAKER_ONE} ${SPEAKER_TWO}`);
    warned.mockRestore();
  });

  // protects=a two-part retry is kept only when it shares words with the first reading, adds at least 4 spoken units, has no replacement characters, and does not loop; rejected retries log one distinct rejected line instead of the shared line (#1741).
  test("enforces shared words, the 4-unit margin, and the replacement-character guard", async () => {
    const engine = await createSherpaEngine(MODEL);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const full = handoffAudio();
    const heard = handoffHeardWords();

    // Exact 4-unit margin: +3 is rejected, +4 (sharing words with plain) is kept.
    expect(shouldKeepPartsRecovery(SPEAKER_TWO, `One two three. ${SPEAKER_TWO}`)).toBe(false);
    expect(shouldKeepPartsRecovery(SPEAKER_TWO, `One two three four. ${SPEAKER_TWO}`)).toBe(true);

    // Replacement character guard: pure \uFFFD and mixed \uFFFD are both rejected.
    expect(shouldKeepPartsRecovery(SPEAKER_TWO, "\uFFFD")).toBe(false);
    expect(shouldKeepPartsRecovery(SPEAKER_TWO, `${SPEAKER_ONE} \uFFFD ${SPEAKER_TWO}`)).toBe(
      false,
    );

    // Shared-words guard: wholly different words or a single coincidental word are rejected.
    const unrelated =
      "Harbour vessels departed early after the fog lifted across the outer channel and every ferry kept its schedule through midnight.";
    expect(shouldKeepPartsRecovery(SPEAKER_TWO, unrelated)).toBe(false);
    expect(shouldKeepPartsRecovery(SPEAKER_TWO, `Thank ${unrelated}`)).toBe(false);
    expect(shouldKeepPartsRecovery(CHINESE_TWO, `${CHINESE_ONE}${CHINESE_TWO}`)).toBe(true);
    expect(
      shouldKeepPartsRecovery(
        CHINESE_TWO,
        "今天天气晴朗微风吹过湖面游船缓缓驶离码头旅客们纷纷拍照留念并欣赏沿岸风景",
      ),
    ).toBe(false);

    // Through createSherpaEngine: a rejected retry keeps plain and logs one distinct rejected line.
    let call = 0;
    answer = () => {
      call++;
      if (call === 1) return SPEAKER_TWO;
      return call === 2 ? "Harbour vessels departed early after the fog lifted." : unrelated;
    };
    expect(await engine.recognizer.decode(full, "meeting-reject:microphone", [], heard)).toBe(
      SPEAKER_TWO,
    );
    expect(warned.mock.calls).toEqual([
      [
        "A stretch that skipped live speech was retried in two parts.",
        expect.objectContaining({ outcome: "rejected", seconds: 12.5 }),
      ],
    ]);

    // When a part throws during the skipped-speech retry, logs the same distinct rejected line.
    warned.mockClear();
    call = 0;
    answer = () => {
      call++;
      if (call === 1) return SPEAKER_TWO;
      throw new Error("decoder stopped");
    };
    expect(await engine.recognizer.decode(full, "meeting-throw:microphone", [], heard)).toBe(
      SPEAKER_TWO,
    );
    expect(warned.mock.calls).toEqual([
      [
        "A stretch that skipped live speech was retried in two parts.",
        expect.objectContaining({ outcome: "rejected", reason: "Error", seconds: 12.5 }),
      ],
    ]);

    // Short stretch under 6 s and leading silence never trigger skippedSpeechSpan.
    expect(skippedSpeechSpan(SPEAKER_TWO, audio(5), heard)).toBe(false);
    const quietLead = handoffAudio();
    quietLead.fill(0, 0, Math.round(6.5 * MEETING_SAMPLE_RATE));
    expect(skippedSpeechSpan(SPEAKER_TWO, quietLead, heard)).toBe(false);
    const secondSpeakerOnly = heard.filter((word) => word.ms >= 6600);
    expect(skippedSpeechSpan(SPEAKER_TWO, full, secondSpeakerOnly)).toBe(true);
    warned.mockRestore();
  });

  // protects=a rejected skipped-speech retry restores the stream's learned language state so rejected parts cannot teach the wrong language, while a kept retry keeps what its parts taught (#1741).
  test("restores the stream language state when a skipped-speech retry is rejected", async () => {
    const engine = await createSherpaEngine(MODEL);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const full = handoffAudio();
    const heard = handoffHeardWords();

    // Seed stream with two agreeing English readings so its learned language is English.
    const stream = "meeting-lang-restore:microphone";
    answer = () => SPEAKER_ONE;
    await engine.recognizer.decode(audio(5), stream, []);
    await engine.recognizer.decode(audio(5), stream, []);

    // Trigger a skipped-speech retry whose two >= 4 s parts decode as Chinese and are rejected
    // (wholly different words from SPEAKER_TWO).
    let call = 0;
    answer = () => {
      call++;
      if (call === 1) return SPEAKER_TWO;
      return call === 2 ? CHINESE_ONE : CHINESE_TWO;
    };
    expect(await engine.recognizer.decode(full, stream, [], heard)).toBe(SPEAKER_TWO);

    // Next short (< 3 s) stretch must still be told English, not Chinese.
    decodeCalls = [];
    answer = () => "Yes.";
    await engine.recognizer.decode(audio(1.5), stream, []);
    expect(decodeCalls[0]?.options.language).toBe("English");

    // Also on a brand-new stream (no prior language): a rejected retry returning two Chinese parts
    // must leave the stream with only what plain (English, 1 reading) taught, never Chinese.
    const freshStream = "meeting-lang-fresh:microphone";
    call = 0;
    answer = () => {
      call++;
      if (call === 1) return SPEAKER_TWO;
      return call === 2 ? CHINESE_ONE : CHINESE_TWO;
    };
    expect(await engine.recognizer.decode(full, freshStream, [], heard)).toBe(SPEAKER_TWO);
    decodeCalls = [];
    answer = () => "Yes.";
    await engine.recognizer.decode(audio(1.5), freshStream, []);
    expect(decodeCalls[0]?.options.language).toBeUndefined();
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

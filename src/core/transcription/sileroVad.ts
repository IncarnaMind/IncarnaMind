import { MEETING_SAMPLE_RATE } from "../adapters";
import { withBackupPhases } from "./multiPhaseDetector";
import type { VoiceDetector } from "./speech";

/** Silero's window at 16 kHz: it reads audio 512 samples at a time. */
export const SILERO_WINDOW = 512;

/**
 * How long speech must go on unbroken, in seconds, before the detector counts it. sherpa-onnx
 * starts a stretch only then, a little before that point, and forgets a shorter run. At a quarter
 * second, a short first word before a pause or a stop ("对。", "可以。", "Good.") was left out of
 * its line, so this computer's stretches count from Silero's first windows of speech (#2305).
 * OpenAI's turns keep the quarter second: they start 1.2 s ahead of the detector anyway.
 */
export const STRETCH_MIN_SPEECH = SILERO_WINDOW / MEETING_SAMPLE_RATE;
export const TURN_MIN_SPEECH = 0.25;

export interface SherpaVadModule {
  Vad: new (
    config: {
      sileroVad: {
        model: string;
        threshold: number;
        minSpeechDuration: number;
        minSilenceDuration: number;
        maxSpeechDuration: number;
        windowSize: number;
      };
      sampleRate: number;
      numThreads: number;
      debug: number;
    },
    bufferSizeInSeconds: number,
  ) => {
    acceptWaveform(samples: Float32Array): void;
    isDetected(): boolean;
    isEmpty(): boolean;
    front(enableExternalBuffer: boolean): { start: number; samples: Float32Array };
    pop(): void;
    flush(): void;
  };
}

export function sileroDetector(
  sherpa: SherpaVadModule,
  vadFile: string,
  minSpeech: number,
): VoiceDetector {
  const vad = new sherpa.Vad(
    {
      sileroVad: {
        model: vadFile,
        threshold: 0.5,
        minSpeechDuration: minSpeech,
        minSilenceDuration: 0.5,
        // Past this, sherpa-onnx only looks harder for a pause: a stretch can run on well beyond
        // it, so the speech host cuts long speech itself (`longestMs`, #1031).
        maxSpeechDuration: 20,
        windowSize: SILERO_WINDOW,
      },
      sampleRate: MEETING_SAMPLE_RATE,
      numThreads: 1,
      debug: 0,
    },
    60,
  );
  let waiting = new Float32Array(0);
  return {
    accept(samples) {
      const all = new Float32Array(waiting.length + samples.length);
      all.set(waiting);
      all.set(samples, waiting.length);
      let at = 0;
      for (; at + SILERO_WINDOW <= all.length; at += SILERO_WINDOW) {
        vad.acceptWaveform(all.subarray(at, at + SILERO_WINDOW));
      }
      waiting = all.slice(at);
    },
    speaking: () => vad.isDetected(),
    next() {
      if (vad.isEmpty()) return null;
      const segment = vad.front(false);
      vad.pop();
      return { start: segment.start, samples: segment.samples };
    },
    flush() {
      if (waiting.length > 0) {
        const padded = new Float32Array(SILERO_WINDOW);
        padded.set(waiting);
        vad.acceptWaveform(padded);
        waiting = new Float32Array(0);
      }
      vad.flush();
    },
  };
}

/** Silero VAD with backup phases, as the local speech engine runs it (#4520). */
export function stretchSileroDetector(sherpa: SherpaVadModule, vadFile: string): VoiceDetector {
  return withBackupPhases(() => sileroDetector(sherpa, vadFile, STRETCH_MIN_SPEECH));
}

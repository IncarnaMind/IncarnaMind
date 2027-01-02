/**
 * The call of the recording: a test recording in synthetic voices, played into the built app's
 * capture as the packaged transcription check plays its own, so the transcript is the app's own
 * speech engine on the audio it hears. The other side comes in on the computer's sound, the User
 * on the microphone. No real person's voice is used.
 */
import { execFile } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ElectronApplication } from "@playwright/test";
import { wavSamples } from "../../src/core/meetings/fakeCapture";

const run = promisify(execFile);

const SAMPLE_RATE = 16_000;
const TICK_MS = 100;

/** A line spoken by a macOS voice, as 16 kHz mono samples. */
export async function speech(folder: string, name: string, voice: string, text: string) {
  await mkdir(folder, { recursive: true });
  const spoken = join(folder, `${name}.aiff`);
  const wav = join(folder, `${name}.wav`);
  await run("say", ["-v", voice, "-r", "165", "-o", spoken, text]);
  await run("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-i",
    spoken,
    "-ar",
    String(SAMPLE_RATE),
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    wav,
  ]);
  return Array.from(wavSamples(await readFile(wav)));
}

interface CallCapture {
  say(source: "microphone" | "system", samples: number[]): void;
  lines: number[][];
}

/**
 * Makes the capture of the app's test build play what `sayLine` hands over, in real time, and
 * silence between: the other side on the computer's sound, the User on the microphone.
 */
export async function connectCall(app: ElectronApplication): Promise<void> {
  await app.evaluate(
    (_electron, { tick, rate }) => {
      const holder = globalThis as unknown as {
        incarnamindFakeAudio: {
          start(
            request: { systemAudio: boolean },
            sink: {
              audio(source: string, samples: Int16Array, at: number): void;
              state(source: string, state: string): void;
            },
          ): { setMicrophone(on: boolean): void; stop(): Promise<void> };
        };
        demoCall?: CallCapture;
      };
      const queues: Record<string, number[]> = { microphone: [], system: [] };
      const per = Math.round((tick * rate) / 1000);
      holder.demoCall = {
        lines: [],
        say(source, samples) {
          const queue = queues[source];
          if (!queue) return;
          for (const sample of samples) queue.push(sample);
        },
      };
      holder.incarnamindFakeAudio.start = (request, sink) => {
        sink.state("microphone", "recording");
        if (request.systemAudio) sink.state("system", "recording");
        let microphoneOn = true;
        let due = Date.now();
        const timer = setInterval(() => {
          for (const now = Date.now(); due <= now; due += tick) {
            for (const source of request.systemAudio ? ["microphone", "system"] : ["microphone"]) {
              const taken = (queues[source] ?? []).splice(0, per);
              const samples = new Int16Array(per);
              samples.set(taken);
              if (source !== "microphone" || microphoneOn) sink.audio(source, samples, due);
            }
          }
        }, tick);
        return {
          setMicrophone(on) {
            microphoneOn = on;
          },
          stop: async () => clearInterval(timer),
        };
      };
    },
    { tick: TICK_MS, rate: SAMPLE_RATE },
  );
}

/** Hands the app the call's lines before it starts so streaming audio never stalls the capture. */
export async function learnLines(app: ElectronApplication, lines: number[][]): Promise<void> {
  for (const samples of lines) {
    await app.evaluate((_electron, audio) => {
      (globalThis as unknown as { demoCall: CallCapture }).demoCall.lines.push(audio);
    }, samples);
  }
}

/** Has a side say the line `learnLines` put at `index`, and resolves when the app has its audio. */
export async function sayLine(
  app: ElectronApplication,
  source: "microphone" | "system",
  index: number,
): Promise<void> {
  const length = await app.evaluate(
    (_electron, { side, line }) => {
      const call = (globalThis as unknown as { demoCall: CallCapture }).demoCall;
      const samples = call.lines[line] ?? [];
      call.say(side, samples);
      return samples.length;
    },
    { side: source, line: index },
  );
  await new Promise((resolve) => setTimeout(resolve, (length / SAMPLE_RATE) * 1000));
}

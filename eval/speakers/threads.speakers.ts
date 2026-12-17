// Throwaway measurement for #687: the speaker pass at a given thread count, one process per arm.
// BENCH_WAV, BENCH_THREADS, BENCH_OUT; BENCH_MAKE=<say cache> makes the 62-minute call into BENCH_WAV.
import { test } from "vitest";
import { buildLongCallTurns } from "../../e2e/stress/meetings/audio";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { availableParallelism, cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { silentLogger } from "../../src/core/activityLog";
import { writePart } from "../../src/core/meetings/audioFiles";
import { createSherpaSeparator } from "../../src/core/transcription/diarization";
import { createSpeakerModel } from "../../src/core/transcription/speakerModel";

const wav = process.env.BENCH_WAV ?? "";
const out = process.env.BENCH_OUT ?? "";
const threads = Number(process.env.BENCH_THREADS ?? "2");
const RATE = 16_000;
const PART = 10 * RATE;

function samplesOf(path: string): Int16Array {
  const bytes = readFileSync(path);
  let at = 12;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString("ascii", at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (id === "data") {
      const body = bytes.subarray(at + 8, Math.min(bytes.length, at + 8 + size));
      const copy = new Uint8Array(body.byteLength - (body.byteLength % 2));
      copy.set(body.subarray(0, copy.byteLength));
      return new Int16Array(copy.buffer);
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`${path} has no data chunk`);
}

async function bench() {
const samples = samplesOf(wav);
const folder = await mkdtemp(join(tmpdir(), "threads-bench-"));
const parts = [];
for (let at = 0; at < samples.length; at += PART) {
  const part = writePart(folder, "system", (at * 1000) / RATE, samples.subarray(at, at + PART));
  parts.push({ path: part.path, offsetMs: part.offsetMs });
}
const dataDir = process.env.BENCH_MODELS_DIR ?? (await mkdtemp(join(tmpdir(), "threads-models-")));
const files = await createSpeakerModel({ dataDir, log: silentLogger }).files();
const separate = await createSherpaSeparator();
const rssBefore = process.resourceUsage().maxRSS;
const started = performance.now();
const turns = separate({ parts, model: { ...files, threads } });
const seconds = (performance.now() - started) / 1000;
const rounded = turns.map((t) => [Math.round(t.startMs), Math.round(t.endMs), t.voice]);
const result = {
  wav,
  threads,
  cores: availableParallelism(),
  cpu: cpus()[0]?.model ?? "",
  audioMinutes: samples.length / RATE / 60,
  seconds,
  maxRssMbBefore: rssBefore / 1024,
  maxRssMb: process.resourceUsage().maxRSS / 1024,
  turns: turns.length,
  voices: new Set(turns.map((t) => t.voice)).size,
  hash: createHash("sha256").update(JSON.stringify(rounded)).digest("hex").slice(0, 16),
};
writeFileSync(out, JSON.stringify({ ...result, rounded }));
console.log(`BENCH687 ${JSON.stringify(result)}`);
}
async function make(cache: string, out: string) {
const RATE = 16_000;
const turns = await buildLongCallTurns(cache, "en", 62 * 60_000, 1500);
const total = turns.reduce((sum, t) => sum + t.samples.length + ((t.pauseAfterMs ?? 0) * RATE) / 1000, 0);
const pcm = new Int16Array(total);
let at = 0;
for (const turn of turns) {
  pcm.set(turn.samples, at);
  at += turn.samples.length + ((turn.pauseAfterMs ?? 0) * RATE) / 1000;
}
const header = Buffer.alloc(44);
header.write("RIFF", 0);
header.writeUInt32LE(36 + pcm.byteLength, 4);
header.write("WAVEfmt ", 8);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20);
header.writeUInt16LE(1, 22);
header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * 2, 28);
header.writeUInt16LE(2, 32);
header.writeUInt16LE(16, 34);
header.write("data", 36);
header.writeUInt32LE(pcm.byteLength, 40);
writeFileSync(out, Buffer.concat([header, Buffer.from(pcm.buffer)]));
console.log(`made ${out}: ${(pcm.length / RATE / 60).toFixed(1)} min, ${turns.length} turns`);
}

test("bench", async () => {
  if (process.env.BENCH_MAKE) await make(process.env.BENCH_MAKE, wav);
  else await bench();
}, 3 * 60 * 60_000);

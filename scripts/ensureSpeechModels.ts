/**
 * Ensures the local speech and speaker models used by the meetings stress suites are present in
 * `INCARNAMIND_MODEL_CACHE` (default `~/.cache/incarnamind-packaged-models`), reusing the app's
 * own pinned revisions, sizes, and SHA-256 verification. Instant no-op on a warm cache hit.
 */
import { mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { downloadModel, isModelDownloaded } from "../src/core/embedding/download";
import {
  QWEN3_ASR_0_6B,
  SILERO_VAD,
  STREAMING_ZIPFORMER_ZH_EN,
} from "../src/core/transcription/model";
import { SPEAKER_EMBEDDING, SPEAKER_SEGMENTATION } from "../src/core/transcription/speakerModel";

const MODELS = [
  { folder: QWEN3_ASR_0_6B.folder, source: QWEN3_ASR_0_6B.source },
  { folder: SILERO_VAD.folder, source: SILERO_VAD.source },
  { folder: STREAMING_ZIPFORMER_ZH_EN.folder, source: STREAMING_ZIPFORMER_ZH_EN.source },
  { folder: SPEAKER_SEGMENTATION.folder, source: SPEAKER_SEGMENTATION.source },
  { folder: SPEAKER_EMBEDDING.folder, source: SPEAKER_EMBEDDING.source },
] as const;

export async function ensureSpeechModels(cacheRoot: string): Promise<void> {
  const modelsRoot = join(cacheRoot, "models");
  mkdirSync(modelsRoot, { recursive: true });
  const controller = new AbortController();
  for (const model of MODELS) {
    const directory = join(modelsRoot, model.folder);
    if (isModelDownloaded(directory, model.source.files)) {
      console.log(`cached: ${model.folder}`);
      continue;
    }
    console.log(`downloading: ${model.folder}`);
    await downloadModel({
      directory,
      source: model.source,
      signal: controller.signal,
      onProgress: () => undefined,
    });
    console.log(`ready: ${model.folder}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const cacheRoot =
    process.env.INCARNAMIND_MODEL_CACHE ?? join(homedir(), ".cache", "incarnamind-packaged-models");
  await ensureSpeechModels(cacheRoot);
}

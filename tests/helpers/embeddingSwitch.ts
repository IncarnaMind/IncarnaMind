import type { Core, CoreAdapters, EmbeddingSettings } from "../../src/core";
import { createMemoryKeychain, createTempDataFolder, startCore } from "./core";
import { addAndProcess, writeSourceFile } from "./documents";
import { createControlledEmbedder, turnOnEmbeddings } from "./embedding";
import { mockEmbeddingModels } from "./embeddingProviders";

export const PLANTS = `Photosynthesis converts light energy into chemical energy stored in glucose.

Chlorophyll absorbs mostly blue and red light.`;

export const MARKETS = `The central bank raised interest rates to fight inflation.

Bond yields rose after the announcement.`;

export const LOCAL_SERVER_A = "http://127.0.0.1:10/v1";
export const LOCAL_SERVER_B = "http://127.0.0.1:11/v1";
/** Two Documents embedded by the built-in model, before any switch (#2879). */
export async function setUp(
  options: { dimensions?: number; overrides?: Partial<CoreAdapters> } = {},
) {
  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const embeddings = mockEmbeddingModels({ dimensions: options.dimensions });
  const embedder = createControlledEmbedder();
  const keychain = createMemoryKeychain();
  const start = () =>
    startCore(dataDir, {
      embedder,
      keychain,
      createEmbeddingModel: embeddings.createEmbeddingModel,
      ...options.overrides,
    });
  const core = start();
  await turnOnEmbeddings(core);
  const [plants, markets] = await addAndProcess(core, [
    await writeSourceFile(sources, "Plants.md", PLANTS),
    await writeSourceFile(sources, "Markets.md", MARKETS),
  ]);
  if (!plants || !markets) throw new Error("Nothing was added.");
  return { core, dataDir, sources, embeddings, embedder, keychain, plants, markets, start };
}

export function rebuildFinished(core: Core, timeout = 10_000): Promise<EmbeddingSettings> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error("The rebuild didn't finish."));
    }, timeout);
    const stop = core.on("embedding.changed", (settings) => {
      if (settings.rebuild !== null) return;
      clearTimeout(timer);
      stop();
      resolve(settings);
    });
  });
}

export function waitForDone(
  core: Core,
  target: number,
  timeout = 10_000,
): Promise<EmbeddingSettings> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`Rebuild didn't reach done=${target}.`));
    }, timeout);
    const check = (settings: EmbeddingSettings) => {
      if (settings.rebuild && settings.rebuild.done >= target) {
        clearTimeout(timer);
        stop();
        resolve(settings);
      }
    };
    const stop = core.on("embedding.changed", check);
    void core.getEmbeddingSettings().then(check);
  });
}

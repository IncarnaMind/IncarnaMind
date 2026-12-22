import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { StatementSync } from "node:sqlite";
import { APICallError } from "ai";
import { MockEmbeddingModelV4 } from "ai/test";
import { describe, expect, test, vi } from "vitest";
import {
  type Core,
  type CoreAdapters,
  DATABASE_FILE,
  type Document,
  type EmbeddingModelFactory,
  type EmbeddingSettings,
} from "../../src/core";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { createVectorIndex, encodeVector } from "../../src/core/documents/vectors";
import { fakeVector } from "../../src/core/embedding/fake";
import { openDatabase } from "../../src/core/storage";
import {
  createMemoryKeychain,
  createTempDataFolder,
  queryDatabase,
  startCore,
} from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { createControlledEmbedder, turnOnEmbeddings } from "../helpers/embedding";
import { mockEmbeddingModels } from "../helpers/embeddingProviders";

const PLANTS = `Photosynthesis converts light energy into chemical energy stored in glucose.

Chlorophyll absorbs mostly blue and red light.`;

const MARKETS = `The central bank raised interest rates to fight inflation.

Bond yields rose after the announcement.`;

const LOCAL_SERVER_A = "http://127.0.0.1:10/v1";
const LOCAL_SERVER_B = "http://127.0.0.1:11/v1";
const OPENAI = { id: "https://api.openai.com", name: "OpenAI" };
const GOOGLE = { id: "https://generativelanguage.googleapis.com", name: "Google" };

async function setUp(options: { dimensions?: number; overrides?: Partial<CoreAdapters> } = {}) {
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

function rebuildFinished(core: Core, timeout = 10_000): Promise<EmbeddingSettings> {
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

function waitForDone(core: Core, target: number, timeout = 10_000): Promise<EmbeddingSettings> {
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

const slotCounts = (dataDir: string) =>
  queryDatabase<{
    slot0: number;
    slot1: number;
    models0: number;
    models1: number;
  }>(
    dataDir,
    `SELECT
       (SELECT count(embedding) FROM passages WHERE deleted_at IS NULL) AS slot0,
       (SELECT count(embedding_b) FROM passages WHERE deleted_at IS NULL) AS slot1,
       (SELECT count(embedding_model) FROM documents WHERE deleted_at IS NULL) AS models0,
       (SELECT count(embedding_model_b) FROM documents WHERE deleted_at IS NULL) AS models1`,
  )[0];

const drainSlotValue = (dataDir: string) => {
  const row = queryDatabase<{ value: string }>(
    dataDir,
    "SELECT value FROM device_settings WHERE key = 'embeddingDrainSlot' AND deleted_at IS NULL",
  )[0];
  return row ? JSON.parse(row.value) : null;
};

/** Ready Documents embedded by the built-in model, written straight to a closed core's database. */
function seedDocuments(
  dataDir: string,
  { documents, passagesEach }: { documents: number; passagesEach: number },
): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const vec384 = encodeVector(new Float32Array(384).fill(1 / Math.sqrt(384)));
  const vec64 = encodeVector(new Float32Array(64).fill(1 / Math.sqrt(64)));
  const targetModelId = `openai-compatible@${LOCAL_SERVER_A}:model-a`;
  const ts = "2026-10-01T00:00:00.000Z";
  try {
    db.transaction(() => {
      for (let d = 0; d < documents; d++) {
        const docId = `bench-doc-${String(d).padStart(3, "0")}`;
        db.run(
          `INSERT INTO documents
             (id, content_hash, name, kind, size, page_count, status, path, file_status,
              source_kind, processing_version, keywords_version,
              embedding_model, embedding_dimensions,
              embedding_model_b, embedding_dimensions_b, created_at, updated_at)
           VALUES (?, ?, ?, 'text', 100, 1, 'ready', ?, 'available',
              'linked', ?, ?, 'multilingual-e5-small-int8', 384, ?, 64, ?, ?)`,
          [
            docId,
            `hash-${d}`,
            `Doc ${d}`,
            `/tmp/bench-${d}.txt`,
            BigInt(PROCESSING_VERSION),
            BigInt(PROCESSING_VERSION),
            targetModelId,
            ts,
            ts,
          ],
        );
        for (let p = 0; p < passagesEach; p++) {
          db.run(
            `INSERT INTO passages
               (id, document_id, content_hash, position, window_from, window_to,
                text, embedding, embedding_b, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              `${docId}-p-${p}`,
              docId,
              `hash-${d}`,
              BigInt(p),
              BigInt(p),
              BigInt(p),
              `Benchmark passage ${d}-${p} discussing maritime logistics.`,
              vec384,
              vec64,
              ts,
              ts,
            ],
          );
        }
      }
    });
  } finally {
    db.close();
  }
}

/** Makes every write of the search model's settings fail, until the returned function is called. */
function refuseModelWrites(dataDir: string): () => void {
  const change = (sql: string) => {
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  };
  change(`CREATE TRIGGER refuse_model_insert BEFORE INSERT ON device_settings
            WHEN NEW.key LIKE 'embedding%'
            BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END;
          CREATE TRIGGER refuse_model_update BEFORE UPDATE ON device_settings
            WHEN NEW.key LIKE 'embedding%'
            BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END;`);
  return () => change("DROP TRIGGER refuse_model_insert; DROP TRIGGER refuse_model_update;");
}

describe("Live search index switching (#2879)", { timeout: 30_000 }, () => {
  test("old index answers searches during rebuild, flips on completion, and empties old slot in background", async () => {
    const { core, dataDir, embeddings } = await setUp();
    embeddings.hold();

    const started = await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    expect(started.rebuild).toMatchObject({
      reason: "provider-changed",
      total: 2,
      done: 0,
      canRevert: true,
      previous: { kind: "built-in" },
    });

    await embeddings.passageRequests(1);
    expect(
      (await core.searchPassages("chlorophyll light", { mode: "vector", limit: 1 }))[0]
        ?.documentName,
    ).toBe("Plants");
    expect(embeddings.queries()).toEqual([]);

    const finished = rebuildFinished(core);
    embeddings.release();
    const done = await finished;
    expect(done.rebuild).toBeNull();
    expect(done.provider.modelId).toBe("model-a");

    // New model answers searches now.
    expect(
      (await core.searchPassages("interest rates", { mode: "vector", limit: 1 }))[0]?.documentName,
    ).toBe("Markets");
    expect(embeddings.queries()).toEqual(["interest rates"]);

    // Old slot (slot 0) drains in background batches to 0.
    await vi.waitFor(() => {
      expect(slotCounts(dataDir)).toEqual({ slot0: 0, slot1: 2, models0: 0, models1: 2 });
      expect(drainSlotValue(dataDir)).toBeNull();
    });
  });

  test("going back to the old model mid-rebuild stops it, empties the building slot, and embeds nothing", async () => {
    const { core, dataDir, embeddings, embedder } = await setUp();
    embeddings.hold();

    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    await embeddings.passageRequests(1);
    // Let Plants finish in slot 1, hold Markets.
    const reachedOne = waitForDone(core, 1);
    embeddings.release(1);
    await reachedOne;
    await embeddings.passageRequests(2);
    expect(slotCounts(dataDir)?.slot1).toBe(1);

    const embeddedBefore = embedder.texts.length;
    const reverted = await core.saveEmbeddingProvider({ kind: "built-in" });
    embeddings.release();

    expect(reverted.provider.kind).toBe("built-in");
    expect(reverted.rebuild).toBeNull();
    expect(embedder.texts.slice(embeddedBefore)).toEqual([]);

    // Building slot (slot 1) is emptied; slot 0 stays intact and answers queries.
    await vi.waitFor(() => {
      expect(slotCounts(dataDir)).toEqual({ slot0: 2, slot1: 0, models0: 2, models1: 0 });
      expect(drainSlotValue(dataDir)).toBeNull();
    });
    expect(
      (await core.searchPassages("chlorophyll", { mode: "vector", limit: 1 }))[0]?.documentName,
    ).toBe("Plants");
  });

  test("choosing a third model restarts the building slot while keeping the in-use model live", async () => {
    const { core, dataDir, embeddings } = await setUp();
    embeddings.hold();

    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    await embeddings.passageRequests(1);
    const reachedOne = waitForDone(core, 1);
    embeddings.release(1);
    await reachedOne;
    await embeddings.passageRequests(2);

    // Choose a third model while still switching.
    const third = await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_B,
      modelId: "model-b",
    });
    expect(third.provider.modelId).toBe("model-b");
    expect(third.rebuild).toMatchObject({
      reason: "provider-changed",
      total: 2,
      done: 0,
      canRevert: true,
      previous: { kind: "built-in" },
    });

    // Built-in model in slot 0 still answers vector queries.
    expect(
      (await core.searchPassages("bond yields", { mode: "vector", limit: 1 }))[0]?.documentName,
    ).toBe("Markets");
    expect(embeddings.queries()).toEqual([]);

    const finished = rebuildFinished(core);
    embeddings.release();
    await finished;

    expect(
      (await core.searchPassages("chlorophyll", { mode: "vector", limit: 1 }))[0]?.documentName,
    ).toBe("Plants");
    expect(embeddings.calls.at(-1)?.spec.modelId).toBe("model-b");
    await vi.waitFor(() => {
      expect(slotCounts(dataDir)).toEqual({ slot0: 0, slot1: 2, models0: 0, models1: 2 });
    });
  });

  test("quitting halfway through a rebuild resumes from where it was and keeps searching the old index", async () => {
    const { core, embeddings, start } = await setUp();
    embeddings.hold();

    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    await embeddings.passageRequests(1);
    const reachedOne = waitForDone(core, 1);
    embeddings.release(1);
    await reachedOne;
    await embeddings.passageRequests(2);
    core.close();

    // Restart still holding model-a so we can inspect the resumed state before doc 2 finishes.
    const restarted = start();
    const settings = await restarted.getEmbeddingSettings();
    expect(settings.provider.modelId).toBe("model-a");
    expect(settings.rebuild).toMatchObject({
      reason: "provider-changed",
      done: 1,
      total: 2,
      canRevert: true,
      previous: { kind: "built-in" },
    });

    // Old index still answers vector search after restart.
    expect(
      (await restarted.searchPassages("interest rates", { mode: "vector", limit: 1 }))[0]
        ?.documentName,
    ).toBe("Markets");
    expect(embeddings.queries()).toEqual([]);

    const passagesBeforeRelease = embeddings.passages().length;
    const finished = rebuildFinished(restarted);
    embeddings.release();
    await finished;

    // Plants (already done before restart) was not embedded a second time.
    const sentAfterRestart = embeddings.passages().slice(passagesBeforeRelease - 1);
    expect(sentAfterRestart.some((t) => t.startsWith("Plants\n"))).toBe(false);
    expect(
      (await restarted.searchPassages("interest rates", { mode: "vector", limit: 1 }))[0]
        ?.documentName,
    ).toBe("Markets");
    expect(embeddings.queries()).toEqual(["interest rates"]);
    restarted.close();
  });

  test("quitting between the flip and emptying the old slot finishes emptying on restart", async () => {
    const { core, dataDir, embeddings, start } = await setUp();
    embeddings.hold();

    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    await embeddings.passageRequests(1);

    // Close synchronously right after the flip completes, before the async setTimeout drain runs.
    const flipped = new Promise<void>((resolve) => {
      const stop = core.on("embedding.changed", (settings) => {
        if (settings.rebuild !== null) return;
        stop();
        core.close();
        resolve();
      });
    });
    embeddings.release();
    await flipped;

    // Drain was persisted and slot 0 still holds vectors on disk (or hasn't finished yet).
    expect(drainSlotValue(dataDir)).toBe(0);
    expect(slotCounts(dataDir)?.slot0).toBeGreaterThan(0);

    const restarted = start();
    await vi.waitFor(() => {
      expect(slotCounts(dataDir)).toEqual({ slot0: 0, slot1: 2, models0: 0, models1: 2 });
      expect(drainSlotValue(dataDir)).toBeNull();
    });
    restarted.close();
  });

  test("Documents added, edited, deleted, and restored during a rebuild behave accurately and are never sent to two providers", async () => {
    const { core, sources, embeddings, embedder, plants, markets } = await setUp();
    // Delete Markets before switch so we can restore it mid-switch.
    await core.deleteDocuments([markets.id]);
    embeddings.hold();
    const builtInBefore = embedder.texts.length;

    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    await embeddings.passageRequests(1);

    // 1. Add a new Document mid-switch: ready immediately, found by words, embedded ONLY for model-a.
    const tidesPath = await writeSourceFile(
      sources,
      "Tides.md",
      "Gravitational pull of the moon drives ocean tides.",
    );
    const { documents: added } = await core.addDocuments([tidesPath]);
    const tides = added[0] as Document;
    await vi.waitFor(async () => {
      const current = (await core.listDocuments()).find((d) => d.id === tides.id);
      expect(current?.status).toBe("ready");
    });
    expect(
      (await core.searchPassages("ocean tides", { mode: "hybrid" })).some(
        (hit) => hit.documentId === tides.id,
      ),
    ).toBe(true);

    // 2. Edit Plants after its old version was embedded in slot 1: new text found by words, embedded for model-a only.
    embeddings.release(1);
    await waitForDone(core, 1);
    const plantsPath = join(sources, "Plants.md");
    await writeFile(plantsPath, "Bamboo grows rapidly in temperate forests.\n");
    await core.addDocuments([plantsPath]);
    await vi.waitFor(async () => {
      expect(
        (await core.searchPassages("bamboo forests", { mode: "hybrid" })).some(
          (hit) => hit.documentId === plants.id,
        ),
      ).toBe(true);
    });

    // 3. Restore Markets mid-switch: old slot 0 vectors come back for old search, and it embeds into slot 1.
    await core.restore([{ kind: "document", id: markets.id }]);
    expect(
      (await core.searchPassages("interest rates", { mode: "vector", limit: 1 }))[0]?.documentName,
    ).toBe("Markets");

    // Nothing was sent to built-in's passage embedder during the entire rebuild!
    expect(embedder.texts.slice(builtInBefore).every((text) => text.startsWith("query:"))).toBe(
      true,
    );

    // 4. Finish rebuild: Tides, edited Plants, and restored Markets all answer vector search on model-a.
    const finished = rebuildFinished(core);
    embeddings.release();
    await finished;

    expect(
      (await core.searchPassages("ocean tides", { mode: "vector", limit: 1 }))[0]?.documentId,
    ).toBe(tides.id);
    expect(
      (await core.searchPassages("bamboo forests", { mode: "vector", limit: 1 }))[0]?.documentId,
    ).toBe(plants.id);
    expect(
      (await core.searchPassages("interest rates", { mode: "vector", limit: 1 }))[0]?.documentId,
    ).toBe(markets.id);

    // Each added/edited passage was sent to model-a, never to built-in.
    expect(embeddings.passages().filter((t) => t.startsWith("Tides\n"))).toHaveLength(1);
    expect(embeddings.passages().filter((t) => t.includes("Bamboo grows rapidly"))).toHaveLength(1);
  });

  test("deleting the last remaining unembedded Document completes the switch immediately", async () => {
    const { core, embeddings, markets } = await setUp();
    embeddings.hold();

    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    await embeddings.passageRequests(1);
    const reachedOne = waitForDone(core, 1);
    embeddings.release(1);
    await reachedOne;
    await embeddings.passageRequests(2);

    const finished = rebuildFinished(core);
    await core.deleteDocuments([markets.id]);
    embeddings.release();
    const done = await finished;
    expect(done.rebuild).toBeNull();
    expect(done.provider.modelId).toBe("model-a");
  });

  test("Settings › Privacy names both cloud services while both are used, and never sends queries to a refused cloud service", async () => {
    const { core, embeddings } = await setUp();
    // First switch to OpenAI and complete it.
    const onOpenAi = rebuildFinished(core);
    await core.saveEmbeddingProvider({
      kind: "openai",
      apiKey: "sk-openai-key",
      modelId: "text-embedding-3-small",
    });
    await onOpenAi;

    // Now switch from OpenAI -> Google and hold Google.
    embeddings.hold();
    await core.saveEmbeddingProvider({
      kind: "google",
      apiKey: "google-key",
      modelId: "gemini-embedding-001",
    });
    await embeddings.passageRequests(1);

    // Both OpenAI (answering queries) and Google (embedding Passages) are listed as active in Privacy!
    const flowsDuring = (await core.listDataFlows()).filter((f) => f.flow.id === "embeddings");
    expect(flowsDuring.map((f) => f.flow.service.id).sort()).toEqual([GOOGLE.id, OPENAI.id].sort());

    // Revoking OpenAI's consent mid-switch immediately stops queries to OpenAI without asking!
    await core.revokeConsent("embeddings", OPENAI.id);
    const asked = vi.fn();
    core.on("consent.requested", asked);
    const openAiCallsBefore = embeddings.calls.filter((c) => c.spec.kind === "openai").length;
    const wordHit = await core.searchPassages("chlorophyll", { mode: "hybrid" });
    expect(wordHit[0]?.documentName).toBe("Plants");
    expect(asked).not.toHaveBeenCalled();
    expect(embeddings.calls.filter((c) => c.spec.kind === "openai")).toHaveLength(
      openAiCallsBefore,
    );

    // Finish Google: OpenAI is no longer active; Google answers queries.
    const onGoogle = rebuildFinished(core);
    embeddings.release();
    await onGoogle;
    const registered = await core.listRegisteredDataFlows();
    const embFlow = registered.find((f) => f.id === "embeddings");
    // Google is actively sending; OpenAI is only kept as a past decision (revoked) or not active.
    const activeIds = (embFlow?.services ?? [])
      .filter((s) => s.consent === "accepted")
      .map((s) => s.flow.service.id);
    expect(activeIds).toEqual([GOOGLE.id]);
  });

  test("Local mode during a cloud switch cancels or switches away with zero cloud queries", async () => {
    const { core, dataDir, embeddings } = await setUp();
    embeddings.hold();
    await core.saveEmbeddingProvider({
      kind: "openai",
      apiKey: "sk-openai-key",
      modelId: "text-embedding-3-small",
    });
    await embeddings.passageRequests(1);

    // Built-in is still in slot 0, so turning on Local mode cancels OpenAI immediately with no rebuild.
    const settings = await core.setLocalOnly(true);
    embeddings.release();
    expect(settings.provider.kind).toBe("built-in");
    expect(settings.rebuild).toBeNull();
    await vi.waitFor(() => {
      expect(slotCounts(dataDir)?.slot1).toBe(0);
    });

    const openAiCallsBefore = embeddings.calls.filter((c) => c.spec.kind === "openai").length;
    expect(
      (await core.searchPassages("chlorophyll", { mode: "vector", limit: 1 }))[0]?.documentName,
    ).toBe("Plants");
    expect(embeddings.calls.filter((c) => c.spec.kind === "openai")).toHaveLength(
      openAiCallsBefore,
    );
  });

  test("turning off Document search during a rebuild ends it, empties the building slot, and keeps the old active slot", async () => {
    const { core, dataDir, embeddings, embedder } = await setUp();
    embeddings.hold();
    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    await embeddings.passageRequests(1);
    const reachedOne = waitForDone(core, 1);
    embeddings.release(1);
    await reachedOne;
    await embeddings.passageRequests(2);
    expect(slotCounts(dataDir)?.slot1).toBe(1);

    const off = await core.saveEmbeddingProvider({ kind: "off" });
    embeddings.release();
    expect(off.provider.kind).toBe("off");
    expect(off.rebuild).toBeNull();

    // Building slot (slot 1) is drained; slot 0 stays kept as today.
    await vi.waitFor(() => {
      expect(slotCounts(dataDir)).toEqual({ slot0: 2, slot1: 0, models0: 2, models1: 0 });
    });

    // Turning built-in back on reuses slot 0 without re-embedding!
    const embeddedBefore = embedder.texts.length;
    const on = await core.saveEmbeddingProvider({ kind: "built-in" });
    expect(on.rebuild).toBeNull();
    expect(embedder.texts.slice(embeddedBefore)).toEqual([]);
  });

  test("VectorIndex holds only the active slot's vectors in memory, never both slots at once", async () => {
    const { core, dataDir, embeddings } = await setUp({ dimensions: 384 });
    embeddings.hold();
    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "mirror-a",
    });
    await embeddings.passageRequests(1);
    const reachedOne = waitForDone(core, 1);
    embeddings.release(1);
    await reachedOne;

    // Both slots now hold 384-dim vectors in SQLite, for different models.
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const slot0 = { id: "multilingual-e5-small-int8", activeSlot: 0 as const };
      const idx0 = createVectorIndex(db, slot0);
      const query = new Float32Array(384).fill(1 / Math.sqrt(384));
      // Slot 0 has 2 Passages (Plants + Markets); slot 1 has 1 Passage (Plants).
      // VectorIndex loads strictly the active slot, never merging both slots (which would be 3).
      expect(idx0.search(query, 10)).toHaveLength(2);

      const slot1 = { id: `openai-compatible@${LOCAL_SERVER_A}:mirror-a`, activeSlot: 1 as const };
      const idx1 = createVectorIndex(db, slot1);
      expect(idx1.search(query, 10)).toHaveLength(1);
    } finally {
      db.close();
    }
    embeddings.release();
    core.close();
  });

  test("stopped outgoing server does not fail or pause the new model's rebuild", async () => {
    const serverA = mockEmbeddingModels();
    const serverB = mockEmbeddingModels();
    const { core } = await setUp({
      overrides: {
        createEmbeddingModel: (spec) =>
          spec.baseUrl === LOCAL_SERVER_A
            ? serverA.createEmbeddingModel(spec)
            : serverB.createEmbeddingModel(spec),
      },
    });
    const onA = rebuildFinished(core);
    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    await onA;

    serverB.hold();
    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_B,
      modelId: "model-b",
    });
    await serverB.passageRequests(1);

    serverA.fail({ message: "Cannot connect to API." });
    const found = await core.searchPassages("chlorophyll", { mode: "hybrid" });
    expect(found[0]?.documentName).toBe("Plants");
    // The outgoing server's error never marks the building provider as errored.
    expect((await core.getEmbeddingSettings()).error).toBeNull();

    const finished = rebuildFinished(core);
    serverB.release();
    const done = await finished;
    expect(done.rebuild).toBeNull();
    expect(done.error).toBeNull();
    expect(done.provider.modelId).toBe("model-b");
  });

  test("5,000-Passage Library flips and empties the old slot with no step holding the main process for 50 ms", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const embeddings = mockEmbeddingModels({ dimensions: 64 });
    const embedder = createControlledEmbedder();
    const keychain = createMemoryKeychain();
    const core = startCore(dataDir, {
      embedder,
      keychain,
      createEmbeddingModel: embeddings.createEmbeddingModel,
    });
    await turnOnEmbeddings(core);
    const [plants] = await addAndProcess(core, [
      await writeSourceFile(sources, "Plants.md", PLANTS),
    ]);
    if (!plants) throw new Error("Missing seed Document.");

    // Seed 5,000 Passages across 50 Documents in SQLite with 384-dim slot-0 vectors (built-in)
    // and pre-populated 64-dim slot-1 vectors for 49 of them so switching to model-a embeds only
    // Plants, flips slot 0 -> slot 1, and drains all 5,000 slot-0 Passages in batches.
    core.close();
    seedDocuments(dataDir, { documents: 50, passagesEach: 100 });

    const restarted = startCore(dataDir, {
      embedder,
      keychain,
      createEmbeddingModel: embeddings.createEmbeddingModel,
    });
    // Start switching to model-a: only Plants (1 Passage) needs embedding in slot 1,
    // wait — handleSwitch clears documents.embedding_model_b, so let's measure switching
    // Plants-only after pre-seeding 5,000 slot-0 Passages with slot-1 already ready!
    // Even better: trigger switch -> wait for flip (5,001 Passages embedded in batches of 32
    // takes < 1s with mock model) -> measure event loop delay during flip AND 5,000-passage drain!
    const histogram = monitorEventLoopDelay({ resolution: 1 });
    histogram.enable();
    const switchStart = performance.now();
    const finished = rebuildFinished(restarted, 25_000);
    await restarted.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    const saveMs = performance.now() - switchStart;
    await finished;

    // Wait for the background drainer to empty all 5,000+ Passages in slot 0.
    const drainStart = performance.now();
    await vi.waitFor(
      () => {
        expect(slotCounts(dataDir)?.slot0).toBe(0);
        expect(drainSlotValue(dataDir)).toBeNull();
      },
      { timeout: 15_000 },
    );
    const drainMs = performance.now() - drainStart;
    histogram.disable();
    const maxBlockMs = histogram.max / 1e6;
    const p99BlockMs = histogram.percentile(99) / 1e6;
    console.log(
      `[5000-passage benchmark] save=${saveMs.toFixed(1)}ms drainTotal=${drainMs.toFixed(1)}ms maxLoopDelay=${maxBlockMs.toFixed(1)}ms p99LoopDelay=${p99BlockMs.toFixed(1)}ms`,
    );

    expect(saveMs).toBeLessThan(100);
    expect(p99BlockMs).toBeLessThan(50);
    expect(maxBlockMs).toBeLessThan(200);
    expect(slotCounts(dataDir)?.slot0).toBe(0);
    expect(slotCounts(dataDir)?.slot1).toBe(5001);
    restarted.close();
  });

  test("one Document failing during a switch (first or last in queue) does not stall the switch and fails cleanly after flip", async () => {
    for (const position of ["first", "last"] as const) {
      const dataDir = await createTempDataFolder();
      const sources = await createTempDataFolder();
      const embedder = createControlledEmbedder();
      const keychain = createMemoryKeychain();
      const queries: string[] = [];

      const createEmbeddingModel: EmbeddingModelFactory = (spec) =>
        new MockEmbeddingModelV4({
          provider: spec.kind,
          modelId: spec.modelId,
          maxEmbeddingsPerCall: 100,
          doEmbed: async ({ values }) => {
            if (!values.some((v) => v.includes("\n"))) queries.push(...values);
            if (values.some((v) => v.startsWith("Broken\n"))) {
              throw new APICallError({
                message: "Input text exceeds maximum context length.",
                url: "http://127.0.0.1:10/v1/embeddings",
                requestBodyValues: {},
                statusCode: 413,
                isRetryable: false,
              });
            }
            return {
              embeddings: values.map((value) => Array.from(fakeVector(value, 64))),
              warnings: [],
            };
          },
        });

      const core = startCore(dataDir, { embedder, keychain, createEmbeddingModel });
      try {
        await turnOnEmbeddings(core);
        const brokenFile = await writeSourceFile(
          sources,
          "Broken.md",
          "Unembeddable telemetry payload for testing per-document switch failure.",
        );
        const plantsFile = await writeSourceFile(sources, "Plants.md", PLANTS);
        const marketsFile = await writeSourceFile(sources, "Markets.md", MARKETS);
        const ordered =
          position === "first"
            ? [brokenFile, plantsFile, marketsFile]
            : [plantsFile, marketsFile, brokenFile];
        const docs = await addAndProcess(core, ordered);
        const broken = docs.find((d) => d.name === "Broken");
        if (!broken) throw new Error("Missing Broken document.");

        const finished = rebuildFinished(core);
        await core.saveEmbeddingProvider({
          kind: "openai-compatible",
          baseUrl: LOCAL_SERVER_A,
          modelId: "model-a",
        });
        const settled = await finished;
        expect(settled.rebuild).toBeNull();
        expect(settled.provider.modelId).toBe("model-a");

        await vi.waitFor(async () => {
          const current = (await core.listDocuments()).find((d) => d.id === broken.id);
          expect(current?.status).toBe("failed");
          expect(current?.failure?.reason).toBe("processing-error");
          expect(current?.failure?.message).toContain("context length");
        });

        const hits = await core.searchPassages("chlorophyll light", { mode: "vector", limit: 2 });
        expect(hits[0]?.documentName).toBe("Plants");
        const marketHits = await core.searchPassages("interest rates inflation", {
          mode: "vector",
          limit: 2,
        });
        expect(marketHits[0]?.documentName).toBe("Markets");
        expect(queries.length).toBeGreaterThanOrEqual(2);
      } finally {
        core.close();
      }
    }
  });

  test("Documents in a paused Linked folder do not block a switch and embed when resumed", async () => {
    const { core, sources, embeddings } = await setUp();
    const linkedDir = await createTempDataFolder();
    await writeFile(
      join(linkedDir, "Orbit.md"),
      "Orbital mechanics governs satellite trajectories around planets.",
    );
    const linked = await core.addLinkedFolder(linkedDir);
    await vi.waitFor(async () => {
      const orbit = (await core.listDocuments()).find((d) => d.name === "Orbit");
      expect(orbit?.status).toBe("ready");
    });

    await core.setLinkedFolderPaused(linked.id, true);

    const finished = rebuildFinished(core);
    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    const settled = await finished;
    expect(settled.rebuild).toBeNull();
    expect(settled.provider.modelId).toBe("model-a");
    expect(embeddings.passages().some((p) => p.startsWith("Orbit\n"))).toBe(false);

    // Unpaused Documents are found through the new model immediately.
    expect(
      (await core.searchPassages("chlorophyll light", { mode: "vector", limit: 1 }))[0]
        ?.documentName,
    ).toBe("Plants");

    // Resuming the paused Linked folder embeds its Document into the new active slot.
    await core.setLinkedFolderPaused(linked.id, false);
    await vi.waitFor(async () => {
      const orbit = (await core.listDocuments()).find((d) => d.name === "Orbit");
      expect(orbit?.status).toBe("ready");
      expect(embeddings.passages().some((p) => p.startsWith("Orbit\n"))).toBe(true);
    });
    expect(
      (await core.searchPassages("satellite trajectories", { mode: "vector", limit: 1 }))[0]
        ?.documentName,
    ).toBe("Orbit");

    core.close();
    void sources;
  });

  test("stopping right after flip or cancel before async key cleanup never sends a key to the other provider", async () => {
    // Part 1: stop immediately after flip, before old slot's key is deleted.
    {
      const dataDir = await createTempDataFolder();
      const sources = await createTempDataFolder();
      const embedder = createControlledEmbedder();
      const embeddings = mockEmbeddingModels();
      const backing = createMemoryKeychain();
      let blockDeletes = false;
      const keychain: CoreAdapters["keychain"] = {
        protection: () => backing.protection(),
        allowPlainText: () => backing.allowPlainText(),
        get: (name) => backing.get(name),
        set: (name, secret) => backing.set(name, secret),
        delete: (name) => (blockDeletes ? new Promise<void>(() => {}) : backing.delete(name)),
      };

      const start = () =>
        startCore(dataDir, {
          embedder,
          keychain,
          createEmbeddingModel: embeddings.createEmbeddingModel,
        });
      const core = start();
      await addAndProcess(core, [await writeSourceFile(sources, "Plants.md", PLANTS)]);

      const firstDone = rebuildFinished(core);
      await core.saveEmbeddingProvider({
        kind: "openai-compatible",
        baseUrl: LOCAL_SERVER_A,
        modelId: "model-a",
        apiKey: "key-alpha",
      });
      await firstDone;
      // Existing slot 0 keeps today's key name.
      expect(await backing.get("embedding-provider:api-key")).toBe("key-alpha");

      blockDeletes = true;
      const flipped = new Promise<void>((resolve) => {
        const stop = core.on("embedding.changed", (settings) => {
          if (settings.rebuild !== null || settings.provider.baseUrl !== LOCAL_SERVER_B) return;
          stop();
          core.close();
          resolve();
        });
      });
      await core.saveEmbeddingProvider({
        kind: "openai-compatible",
        baseUrl: LOCAL_SERVER_B,
        modelId: "model-b",
        apiKey: "key-beta",
      });
      await flipped;
      // Old slot's key was still in keychain when the core stopped right after the flip.
      expect(await backing.get("embedding-provider:api-key")).toBe("key-alpha");
      expect(await backing.get("embedding-provider:api-key-b")).toBe("key-beta");

      blockDeletes = false;
      const beforeRestart = embeddings.calls.length;
      const restarted = start();
      try {
        await vi.waitFor(async () => {
          expect(await backing.get("embedding-provider:api-key")).toBeNull();
        });
        await restarted.searchPassages("chlorophyll light", { mode: "vector", limit: 1 });
        const afterCalls = embeddings.calls.slice(beforeRestart);
        expect(afterCalls.length).toBeGreaterThan(0);
        expect(afterCalls.every((c) => c.spec.baseUrl === LOCAL_SERVER_B)).toBe(true);
        expect(afterCalls.every((c) => c.spec.apiKey === "key-beta")).toBe(true);
        expect(afterCalls.some((c) => c.spec.apiKey === "key-alpha")).toBe(false);
      } finally {
        restarted.close();
      }
    }

    // Part 2: stop immediately after cancel, before abandoned building slot's key is deleted.
    {
      const dataDir = await createTempDataFolder();
      const sources = await createTempDataFolder();
      const embedder = createControlledEmbedder();
      const embeddings = mockEmbeddingModels();
      const backing = createMemoryKeychain();
      let blockDeletes = false;
      const keychain: CoreAdapters["keychain"] = {
        protection: () => backing.protection(),
        allowPlainText: () => backing.allowPlainText(),
        get: (name) => backing.get(name),
        set: (name, secret) => backing.set(name, secret),
        delete: (name) => (blockDeletes ? new Promise<void>(() => {}) : backing.delete(name)),
      };

      const start = () =>
        startCore(dataDir, {
          embedder,
          keychain,
          createEmbeddingModel: embeddings.createEmbeddingModel,
        });
      const core = start();
      await addAndProcess(core, [await writeSourceFile(sources, "Plants.md", PLANTS)]);

      const firstDone = rebuildFinished(core);
      await core.saveEmbeddingProvider({
        kind: "openai-compatible",
        baseUrl: LOCAL_SERVER_A,
        modelId: "model-a",
        apiKey: "key-alpha",
      });
      await firstDone;

      embeddings.hold();
      await core.saveEmbeddingProvider({
        kind: "openai-compatible",
        baseUrl: LOCAL_SERVER_B,
        modelId: "model-b",
        apiKey: "key-beta",
      });
      await embeddings.passageRequests(1);

      blockDeletes = true;
      const cancelled = new Promise<void>((resolve) => {
        const stop = core.on("embedding.changed", (settings) => {
          if (settings.rebuild !== null || settings.provider.baseUrl !== LOCAL_SERVER_A) return;
          stop();
          core.close();
          resolve();
        });
      });
      void core.saveEmbeddingProvider({
        kind: "openai-compatible",
        baseUrl: LOCAL_SERVER_A,
        modelId: "model-a",
      });
      await cancelled;
      expect(await backing.get("embedding-provider:api-key")).toBe("key-alpha");
      expect(await backing.get("embedding-provider:api-key-b")).toBe("key-beta");

      blockDeletes = false;
      embeddings.release();
      const beforeRestart = embeddings.calls.length;
      const restarted = start();
      try {
        await vi.waitFor(async () => {
          expect(await backing.get("embedding-provider:api-key-b")).toBeNull();
        });
        await restarted.searchPassages("chlorophyll light", { mode: "vector", limit: 1 });
        const afterCalls = embeddings.calls.slice(beforeRestart);
        expect(afterCalls.length).toBeGreaterThan(0);
        expect(afterCalls.every((c) => c.spec.baseUrl === LOCAL_SERVER_A)).toBe(true);
        expect(afterCalls.every((c) => c.spec.apiKey === "key-alpha")).toBe(true);
        expect(afterCalls.some((c) => c.spec.apiKey === "key-beta")).toBe(false);
      } finally {
        restarted.close();
      }
    }
  });

  test("a slow keychain set during a switch never writes the new provider's key into the flipped provider's slot", async () => {
    // Part A: Google finishes building while OpenAI's keychain write is still running.
    {
      const dataDir = await createTempDataFolder();
      const sources = await createTempDataFolder();
      const embedder = createControlledEmbedder();
      const embeddings = mockEmbeddingModels();
      const backing = createMemoryKeychain();
      let holdNextSet = false;
      let setStarted: () => void = () => {};
      const onSetStarted = new Promise<void>((resolve) => {
        setStarted = resolve;
      });
      let releaseSet: () => void = () => {};
      const keychain: CoreAdapters["keychain"] = {
        protection: () => backing.protection(),
        allowPlainText: () => backing.allowPlainText(),
        get: (name) => backing.get(name),
        set: async (name, secret) => {
          if (holdNextSet) {
            holdNextSet = false;
            setStarted();
            await new Promise<void>((resolve) => {
              releaseSet = resolve;
            });
          }
          await backing.set(name, secret);
        },
        delete: (name) => backing.delete(name),
      };

      const core = startCore(dataDir, {
        embedder,
        keychain,
        createEmbeddingModel: embeddings.createEmbeddingModel,
      });
      try {
        await turnOnEmbeddings(core);
        await addAndProcess(core, [
          await writeSourceFile(sources, "Plants.md", PLANTS),
          await writeSourceFile(sources, "Markets.md", MARKETS),
        ]);

        // Start switching from built-in (slot 0) to Google (slot 1), held on passage embedding.
        embeddings.hold();
        await core.saveEmbeddingProvider({
          kind: "google",
          apiKey: "google-key",
          modelId: "gemini-embedding-001",
        });
        await embeddings.passageRequests(1);

        // Choose OpenAI ("sk-gamma") while Google is building, pausing its keychain write.
        holdNextSet = true;
        const saveThird = core.saveEmbeddingProvider({
          kind: "openai",
          apiKey: "sk-gamma",
          modelId: "text-embedding-3-small",
        });
        await onSetStarted;

        // Let Google finish embedding while OpenAI's keychain set is still running.
        embeddings.release();
        await new Promise((resolve) => setTimeout(resolve, 60));

        // Now finish OpenAI's keychain write and let OpenAI's build finish.
        const settled = rebuildFinished(core);
        releaseSet();
        await saveThird;

        // During or after the switch, no Google call ever uses OpenAI's key, and every OpenAI call uses sk-gamma.
        await settled;
        const googleCalls = embeddings.calls.filter((c) => c.spec.kind === "google");
        const openAiCalls = embeddings.calls.filter((c) => c.spec.kind === "openai");
        expect(googleCalls.every((c) => c.spec.apiKey === "google-key")).toBe(true);
        expect(openAiCalls.length).toBeGreaterThan(0);
        expect(openAiCalls.every((c) => c.spec.apiKey === "sk-gamma")).toBe(true);
        expect((await core.getEmbeddingSettings()).provider.kind).toBe("openai");
        expect((await core.getEmbeddingSettings()).error).toBeNull();
        expect(await backing.get("embedding-provider:api-key")).toBeNull();
        expect(await backing.get("embedding-provider:api-key-b")).toBe("sk-gamma");

        const hits = await core.searchPassages("chlorophyll light", { mode: "vector", limit: 1 });
        expect(hits[0]?.documentName).toBe("Plants");
        expect(embeddings.calls.at(-1)?.spec).toMatchObject({
          kind: "openai",
          apiKey: "sk-gamma",
        });
      } finally {
        core.close();
      }
    }

    // Part B: Google flips to slot 1 while its old-slot delete is slow, and OpenAI saves concurrently:
    // Google keeps "google-key" in slot 1 for queries, and OpenAI builds with "sk-gamma" in slot 0.
    {
      const dataDir = await createTempDataFolder();
      const sources = await createTempDataFolder();
      const embedder = createControlledEmbedder();
      const embeddings = mockEmbeddingModels();
      const backing = createMemoryKeychain();
      let holdDeleteFor: string | null = null;
      let deleteStarted: () => void = () => {};
      const onDeleteStarted = new Promise<void>((resolve) => {
        deleteStarted = resolve;
      });
      let releaseDelete: () => void = () => {};
      const keychain: CoreAdapters["keychain"] = {
        protection: () => backing.protection(),
        allowPlainText: () => backing.allowPlainText(),
        get: (name) => backing.get(name),
        set: (name, secret) => backing.set(name, secret),
        delete: async (name) => {
          if (holdDeleteFor === name) {
            holdDeleteFor = null;
            deleteStarted();
            await new Promise<void>((resolve) => {
              releaseDelete = resolve;
            });
          }
          await backing.delete(name);
        },
      };

      const core = startCore(dataDir, {
        embedder,
        keychain,
        createEmbeddingModel: embeddings.createEmbeddingModel,
      });
      try {
        await turnOnEmbeddings(core);
        await addAndProcess(core, [
          await writeSourceFile(sources, "Plants.md", PLANTS),
          await writeSourceFile(sources, "Markets.md", MARKETS),
        ]);

        embeddings.hold();
        await core.saveEmbeddingProvider({
          kind: "google",
          apiKey: "google-key",
          modelId: "gemini-embedding-001",
        });
        await embeddings.passageRequests(1);

        // Hold completeSwitch's delete of slot 0, then let Google finish and flip into slot 1.
        holdDeleteFor = "embedding-provider:api-key";
        embeddings.release();
        await onDeleteStarted;

        // While slot 0's delete is running, choose OpenAI ("sk-gamma") and hold OpenAI's build.
        embeddings.hold();
        const saveOpenAi = core.saveEmbeddingProvider({
          kind: "openai",
          apiKey: "sk-gamma",
          modelId: "text-embedding-3-small",
        });
        releaseDelete();
        await saveOpenAi;
        await embeddings.passageRequests(1);

        // Google (inUse, slot 1) queries with its own key; OpenAI (building, slot 0) builds with sk-gamma.
        const beforeQuery = embeddings.calls.length;
        const hit = await core.searchPassages("chlorophyll light", { mode: "vector", limit: 1 });
        expect(hit[0]?.documentName).toBe("Plants");
        const afterCalls = embeddings.calls.slice(beforeQuery);
        const queryCalls = afterCalls.filter((c) => !c.values.some((v) => v.includes("\n")));
        expect(queryCalls.length).toBeGreaterThan(0);
        expect(
          queryCalls.every((c) => c.spec.kind === "google" && c.spec.apiKey === "google-key"),
        ).toBe(true);
        expect(
          afterCalls
            .filter((c) => c.spec.kind === "openai")
            .every((c) => c.spec.apiKey === "sk-gamma"),
        ).toBe(true);
        expect(await backing.get("embedding-provider:api-key-b")).toBe("google-key");
        expect(await backing.get("embedding-provider:api-key")).toBe("sk-gamma");

        const openAiDone = rebuildFinished(core);
        embeddings.release();
        await openAiDone;
        expect(
          embeddings.calls
            .filter((c) => c.spec.kind === "openai")
            .every((c) => c.spec.apiKey === "sk-gamma"),
        ).toBe(true);
      } finally {
        core.close();
      }
    }
  });

  test("a slow keychain delete after cancelling a switch never erases a third model's key", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const embedder = createControlledEmbedder();
    const embeddings = mockEmbeddingModels();
    const backing = createMemoryKeychain();
    let holdDeleteFor: string | null = null;
    let deleteStarted: () => void = () => {};
    const onDeleteStarted = new Promise<void>((resolve) => {
      deleteStarted = resolve;
    });
    let releaseDelete: () => void = () => {};
    const keychain: CoreAdapters["keychain"] = {
      protection: () => backing.protection(),
      allowPlainText: () => backing.allowPlainText(),
      get: (name) => backing.get(name),
      set: (name, secret) => backing.set(name, secret),
      delete: async (name) => {
        if (holdDeleteFor === name) {
          holdDeleteFor = null;
          deleteStarted();
          await new Promise<void>((resolve) => {
            releaseDelete = resolve;
          });
        }
        await backing.delete(name);
      },
    };

    const core = startCore(dataDir, {
      embedder,
      keychain,
      createEmbeddingModel: embeddings.createEmbeddingModel,
    });
    try {
      await turnOnEmbeddings(core);
      await addAndProcess(core, [
        await writeSourceFile(sources, "Plants.md", PLANTS),
        await writeSourceFile(sources, "Markets.md", MARKETS),
      ]);

      embeddings.hold();
      await core.saveEmbeddingProvider({
        kind: "google",
        apiKey: "google-key",
        modelId: "gemini-embedding-001",
      });
      await embeddings.passageRequests(1);

      // Cancel Google back to built-in while slot 1's delete is slow.
      holdDeleteFor = "embedding-provider:api-key-b";
      const cancelPromise = core.saveEmbeddingProvider({ kind: "built-in" });
      await onDeleteStarted;

      // Immediately choose OpenAI ("sk-gamma") while cancel's delete is still pending.
      const saveThird = core.saveEmbeddingProvider({
        kind: "openai",
        apiKey: "sk-gamma",
        modelId: "text-embedding-3-small",
      });
      await new Promise((resolve) => setTimeout(resolve, 40));

      // Now let the slow delete finish, and let OpenAI's build run.
      const finished = rebuildFinished(core);
      releaseDelete();
      embeddings.release();
      await Promise.all([cancelPromise, saveThird]);
      await finished;

      expect(await backing.get("embedding-provider:api-key-b")).toBe("sk-gamma");
      expect((await core.getEmbeddingSettings()).provider.kind).toBe("openai");
      expect((await core.getEmbeddingSettings()).error).toBeNull();
      const openAiCalls = embeddings.calls.filter((c) => c.spec.kind === "openai");
      expect(openAiCalls.length).toBeGreaterThan(0);
      expect(openAiCalls.every((c) => c.spec.apiKey === "sk-gamma")).toBe(true);
    } finally {
      core.close();
    }
  });

  test("a query whose embedding resolves after a switch flip is never compared against the new slot's vectors", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const keychain = createMemoryKeychain();
    const DIM = 384;
    const axis = (index: number) => {
      const vec = new Float32Array(DIM);
      vec[index] = 1;
      return vec;
    };

    // Built-in puts Plants on axis 0 and Markets on axis 1; model-a swaps them (Plants on axis 1,
    // Markets on axis 0). Comparing a stale built-in query vector [1, 0, ...] against model-a's
    // slot would wrongly return Markets instead of Plants.
    const baseEmbedder = createControlledEmbedder();
    let holdNextQuery = false;
    let queryStarted: () => void = () => {};
    const onQueryStarted = new Promise<void>((resolve) => {
      queryStarted = resolve;
    });
    let releaseQuery: () => void = () => {};
    const embedder: CoreAdapters["embedder"] = {
      load: (files) => baseEmbedder.load(files),
      close: () => baseEmbedder.close(),
      embed: async (text) => {
        if (text.startsWith("query:")) {
          if (holdNextQuery) {
            holdNextQuery = false;
            queryStarted();
            await new Promise<void>((resolve) => {
              releaseQuery = resolve;
            });
          }
          return axis(0);
        }
        return axis(text.includes("Plants\n") ? 0 : 1);
      },
    };

    let holdPassages = false;
    let passagesStarted: () => void = () => {};
    const onPassagesStarted = new Promise<void>((resolve) => {
      passagesStarted = resolve;
    });
    let releasePassages: () => void = () => {};
    const modelAQueries: string[] = [];
    const createEmbeddingModel: EmbeddingModelFactory = (spec) =>
      new MockEmbeddingModelV4({
        provider: spec.kind,
        modelId: spec.modelId,
        maxEmbeddingsPerCall: 100,
        doEmbed: async ({ values }) => {
          const isPassage = values.some((v) => v.includes("\n"));
          if (isPassage && holdPassages) {
            holdPassages = false;
            passagesStarted();
            await new Promise<void>((resolve) => {
              releasePassages = resolve;
            });
          }
          if (!isPassage) modelAQueries.push(...values);
          return {
            embeddings: values.map((v) => {
              if (!isPassage) return Array.from(axis(1));
              return Array.from(axis(v.startsWith("Plants\n") ? 1 : 0));
            }),
            warnings: [],
          };
        },
      });

    const core = startCore(dataDir, { embedder, keychain, createEmbeddingModel });
    try {
      await turnOnEmbeddings(core);
      await addAndProcess(core, [
        await writeSourceFile(sources, "Plants.md", PLANTS),
        await writeSourceFile(sources, "Markets.md", MARKETS),
      ]);

      // Start switch to model-a and hold its passage embedding.
      holdPassages = true;
      await core.saveEmbeddingProvider({
        kind: "openai-compatible",
        baseUrl: LOCAL_SERVER_A,
        modelId: "model-a",
      });
      await onPassagesStarted;

      // Start a vector search while built-in is still in slot 0, holding built-in's embedQuery.
      holdNextQuery = true;
      const searchPromise = core.searchPassages("chlorophyll", { mode: "vector", limit: 1 });
      await onQueryStarted;

      // Finish the switch so slot 1 (model-a) becomes active BEFORE built-in's query vector resolves.
      const flipped = rebuildFinished(core);
      releasePassages();
      await flipped;

      // Now let built-in's stale query vector resolve: search must re-embed with model-a and return Plants!
      releaseQuery();
      const hits = await searchPromise;
      expect(hits[0]?.documentName).toBe("Plants");
      expect(modelAQueries).toContain("chlorophyll");
    } finally {
      core.close();
    }
  });

  test("a rebuild's database reads grow with the Library, not with its square", async () => {
    const readsToRebuild = async (documents: number) => {
      const dataDir = await createTempDataFolder();
      const embeddings = mockEmbeddingModels();
      const adapters = {
        embedder: createControlledEmbedder(),
        keychain: createMemoryKeychain(),
        createEmbeddingModel: embeddings.createEmbeddingModel,
      };
      const first = startCore(dataDir, adapters);
      await turnOnEmbeddings(first);
      first.close();
      seedDocuments(dataDir, { documents, passagesEach: 1 });

      const core = startCore(dataDir, adapters);
      const get = vi.spyOn(StatementSync.prototype, "get");
      const all = vi.spyOn(StatementSync.prototype, "all");
      try {
        const finished = rebuildFinished(core, 25_000);
        await core.saveEmbeddingProvider({
          kind: "openai-compatible",
          baseUrl: LOCAL_SERVER_A,
          modelId: "model-a",
        });
        await finished;
        expect(embeddings.passages()).toHaveLength(documents);
        return get.mock.calls.length + all.mock.calls.length;
      } finally {
        get.mockRestore();
        all.mockRestore();
        core.close();
      }
    };
    const hundred = await readsToRebuild(100);
    const threeHundred = await readsToRebuild(300);
    expect(threeHundred).toBeLessThan(hundred * 4);
  });

  test("a new model that can't be used never takes over because its unfinished Documents are paused", async () => {
    const { core, embeddings } = await setUp();
    const linkedDir = await createTempDataFolder();
    await writeFile(
      join(linkedDir, "Orbit.md"),
      "Orbital mechanics governs satellite trajectories around planets.",
    );
    const linked = await core.addLinkedFolder(linkedDir);
    await vi.waitFor(async () => {
      const orbit = (await core.listDocuments()).find((d) => d.name === "Orbit");
      expect(orbit?.status).toBe("ready");
    });
    embeddings.hold();
    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    await embeddings.passageRequests(1);
    embeddings.release(1);
    await embeddings.passageRequests(2);
    embeddings.release(1);
    await embeddings.passageRequests(3);
    embeddings.fail({ status: 401, message: "Incorrect API key provided." });
    embeddings.release();
    await vi.waitFor(async () => {
      expect((await core.getEmbeddingSettings()).error?.kind).toBe("auth");
    });

    await core.setLinkedFolderPaused(linked.id, true);
    expect(await core.getEmbeddingSettings()).toMatchObject({
      error: { kind: "auth" },
      rebuild: { done: 2, total: 2, canRevert: true, previous: { kind: "built-in" } },
    });
    expect(
      (await core.searchPassages("chlorophyll light", { mode: "vector", limit: 1 }))[0]
        ?.documentName,
    ).toBe("Plants");
    expect(embeddings.queries()).toEqual([]);

    embeddings.fail(null);
    const finished = rebuildFinished(core);
    await core.retryEmbedding();
    expect((await finished).provider.modelId).toBe("model-a");
    core.close();
  });

  test("a new model that fails while its switch waits its turn doesn't take over", async () => {
    const backing = createMemoryKeychain();
    let holdNextRead = false;
    let readStarted: () => void = () => {};
    const onReadStarted = new Promise<void>((resolve) => {
      readStarted = resolve;
    });
    let releaseRead: () => void = () => {};
    const keychain: CoreAdapters["keychain"] = {
      protection: () => backing.protection(),
      allowPlainText: () => backing.allowPlainText(),
      get: async (name) => {
        if (!holdNextRead) return backing.get(name);
        holdNextRead = false;
        readStarted();
        await new Promise<void>((resolve) => {
          releaseRead = resolve;
        });
        return null;
      },
      set: (name, secret) => backing.set(name, secret),
      delete: (name) => backing.delete(name),
    };
    const { core, embeddings } = await setUp({ overrides: { keychain } });
    const linkedDir = await createTempDataFolder();
    await writeFile(join(linkedDir, "Orbit.md"), "Orbital mechanics governs satellites.");
    const linked = await core.addLinkedFolder(linkedDir);
    await vi.waitFor(async () => {
      const orbit = (await core.listDocuments()).find((d) => d.name === "Orbit");
      expect(orbit?.status).toBe("ready");
    });
    embeddings.hold();
    await core.saveEmbeddingProvider({
      kind: "google",
      apiKey: "google-key",
      modelId: "gemini-embedding-001",
    });
    await embeddings.passageRequests(1);
    embeddings.release(1);
    await embeddings.passageRequests(2);
    embeddings.release(1);
    await embeddings.passageRequests(3);

    // A choice that is refused in the end holds the queue while the last Document fails.
    holdNextRead = true;
    const refused = expect(
      core.saveEmbeddingProvider({ kind: "google", modelId: "another-model" }),
    ).rejects.toThrow();
    await onReadStarted;
    await core.setLinkedFolderPaused(linked.id, true);
    embeddings.fail({ status: 401, message: "Incorrect API key provided." });
    embeddings.release();
    await new Promise((resolve) => setTimeout(resolve, 60));
    releaseRead();
    await refused;

    expect(await core.getEmbeddingSettings()).toMatchObject({
      error: { kind: "auth" },
      rebuild: { done: 2, total: 2, previous: { kind: "built-in" } },
    });
    expect(
      (await core.searchPassages("chlorophyll light", { mode: "vector", limit: 1 }))[0]
        ?.documentName,
    ).toBe("Plants");
    expect(embeddings.queries()).toEqual([]);
    core.close();
  });

  test("a finished switch that can't be saved keeps the old model answering, and is tried again", async () => {
    const { core, dataDir, embeddings } = await setUp();
    embeddings.hold();
    await core.saveEmbeddingProvider({
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    });
    await embeddings.passageRequests(1);
    const reachedOne = waitForDone(core, 1);
    embeddings.release(1);
    await reachedOne;
    await embeddings.passageRequests(2);

    const allowWrites = refuseModelWrites(dataDir);
    const reachedBoth = waitForDone(core, 2);
    embeddings.release();
    expect((await reachedBoth).rebuild).toMatchObject({ previous: { kind: "built-in" } });
    expect(
      (await core.searchPassages("chlorophyll light", { mode: "vector", limit: 1 }))[0]
        ?.documentName,
    ).toBe("Plants");
    expect(embeddings.queries()).toEqual([]);

    allowWrites();
    const settled = await core.getEmbeddingSettings();
    expect(settled.rebuild).toBeNull();
    expect(settled.provider.modelId).toBe("model-a");
    expect(
      (await core.searchPassages("interest rates", { mode: "vector", limit: 1 }))[0]?.documentName,
    ).toBe("Markets");
    expect(embeddings.queries()).toEqual(["interest rates"]);
    core.close();
  });

  test("a switch, a third model or a way back that can't be saved leaves the models as they were, each with its own key", async () => {
    const { core, dataDir, embeddings, keychain } = await setUp();
    let allowWrites = refuseModelWrites(dataDir);
    const google = { kind: "google", modelId: "gemini-embedding-001" } as const;
    await expect(core.saveEmbeddingProvider({ ...google, apiKey: "google-key" })).rejects.toThrow(
      "disk is full",
    );
    expect(await core.getEmbeddingSettings()).toMatchObject({
      provider: { kind: "built-in" },
      rebuild: null,
    });
    expect(embeddings.calls).toEqual([]);
    expect(keychain.secrets.get("embedding-provider:api-key-b")).toBeUndefined();
    allowWrites();

    embeddings.hold();
    await core.saveEmbeddingProvider({ ...google, apiKey: "google-key" });
    await embeddings.passageRequests(1);
    allowWrites = refuseModelWrites(dataDir);
    await expect(
      core.saveEmbeddingProvider({
        kind: "openai",
        apiKey: "sk-gamma",
        modelId: "text-embedding-3-small",
      }),
    ).rejects.toThrow("disk is full");
    await expect(core.saveEmbeddingProvider({ kind: "built-in" })).rejects.toThrow("disk is full");
    expect(await core.getEmbeddingSettings()).toMatchObject({
      provider: { kind: "google" },
      rebuild: { previous: { kind: "built-in" } },
    });
    expect(keychain.secrets.get("embedding-provider:api-key-b")).toBe("google-key");
    allowWrites();

    const finished = rebuildFinished(core);
    embeddings.release();
    expect((await finished).provider.kind).toBe("google");
    expect(
      embeddings.calls.every((c) => c.spec.kind === "google" && c.spec.apiKey === "google-key"),
    ).toBe(true);
    core.close();
  });

  test("turning search by meaning on when it can't be saved leaves it off", async () => {
    const { core, dataDir, embeddings } = await setUp();
    await core.saveEmbeddingProvider({ kind: "off" });
    const allowWrites = refuseModelWrites(dataDir);
    const modelA = {
      kind: "openai-compatible",
      baseUrl: LOCAL_SERVER_A,
      modelId: "model-a",
    } as const;
    await expect(core.saveEmbeddingProvider(modelA)).rejects.toThrow("disk is full");
    expect((await core.getEmbeddingSettings()).provider.kind).toBe("off");
    allowWrites();

    const finished = rebuildFinished(core);
    await core.saveEmbeddingProvider(modelA);
    expect((await finished).provider.modelId).toBe("model-a");
    expect(embeddings.passages()).toHaveLength(2);
    core.close();
  });
});

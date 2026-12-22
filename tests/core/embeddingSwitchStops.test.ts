import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { Core, EmbeddingSettings } from "../../src/core";
import {
  createMemoryKeychain,
  createTempDataFolder,
  queryDatabase,
  startCore,
} from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { createControlledEmbedder } from "../helpers/embedding";
import { type MockEmbeddings, mockEmbeddingModels } from "../helpers/embeddingProviders";
import {
  LOCAL_SERVER_A,
  LOCAL_SERVER_B,
  rebuildFinished,
  setUp,
  waitForDone,
} from "../helpers/embeddingSwitch";
import { type Stop, stopsDuring } from "../helpers/stops";

const GOOGLE = { kind: "google", modelId: "gemini-embedding-001", apiKey: "google-key" } as const;
const OPENAI = {
  kind: "openai",
  modelId: "text-embedding-3-small",
  apiKey: "sk-openai-key",
} as const;
const SERVER_A = {
  kind: "openai-compatible",
  baseUrl: LOCAL_SERVER_A,
  modelId: "model-a",
  apiKey: "key-alpha",
} as const;
const SERVER_B = {
  kind: "openai-compatible",
  baseUrl: LOCAL_SERVER_B,
  modelId: "model-b",
  apiKey: "key-beta",
} as const;
const withoutKey = <T extends { apiKey: string }>({ apiKey: _apiKey, ...provider }: T) => provider;
const OPENAI_ID = "https://api.openai.com";
const GOOGLE_ID = "https://generativelanguage.googleapis.com";

const expectEachItsOwnKey = (embeddings: MockEmbeddings) => {
  for (const { spec } of embeddings.calls) {
    const own = [GOOGLE, OPENAI, SERVER_A, SERVER_B].find(
      (each) =>
        each.kind === spec.kind && ("baseUrl" in each ? each.baseUrl : null) === spec.baseUrl,
    );
    expect(spec.apiKey).toBe(own?.apiKey);
  }
};

/** Starts the app again as `stop` left it, and waits until search has settled on one model. */
async function restart(stop: Stop) {
  const embeddings = mockEmbeddingModels();
  const keychain = createMemoryKeychain();
  for (const [name, secret] of stop.secrets) await keychain.set(name, secret);
  const core = startCore(stop.dataDir, {
    embedder: createControlledEmbedder(),
    keychain,
    createEmbeddingModel: embeddings.createEmbeddingModel,
  });
  await vi.waitFor(async () => {
    const settings = await core.getEmbeddingSettings();
    expect(settings).toMatchObject({ rebuild: null, error: null });
    if (settings.provider.kind === "off") return;
    const statuses = (await core.listDocuments()).map((each) => each.status);
    expect(new Set(statuses)).toEqual(new Set(["ready"]));
  });
  return { core, embeddings, keychain };
}

const nameFound = async (core: Core, query: string) =>
  (await core.searchPassages(query, { mode: "vector", limit: 1 }))[0]?.documentName;

const embeddingsConsent = async (core: Core, serviceId: string) =>
  (await core.listDataFlows()).find(
    (each) => each.flow.id === "embeddings" && each.flow.service.id === serviceId,
  )?.consent;

function settingsWhere(
  core: Core,
  wanted: (settings: EmbeddingSettings) => boolean,
): Promise<EmbeddingSettings> {
  return new Promise((resolve) => {
    const stop = core.on("embedding.changed", (settings) => {
      if (!wanted(settings)) return;
      stop();
      resolve(settings);
    });
  });
}

async function addPausableFolder(core: Core) {
  const folder = await createTempDataFolder();
  await writeFile(join(folder, "Orbit.md"), "Orbital mechanics governs satellites.");
  const linked = await core.addLinkedFolder(folder);
  await vi.waitFor(async () => {
    const orbit = (await core.listDocuments()).find((each) => each.name === "Orbit");
    expect(orbit?.status).toBe("ready");
  });
  return linked.id;
}

describe("Keeping the previous search model (#2879)", { timeout: 30_000 }, () => {
  test("isn't offered, and does nothing, once the User took the previous service's permission back", async () => {
    const { core, embeddings, keychain } = await setUp();
    const onOpenAi = rebuildFinished(core);
    await core.saveEmbeddingProvider(OPENAI);
    await onOpenAi;
    embeddings.hold();
    const { rebuild } = await core.saveEmbeddingProvider(GOOGLE);
    expect(rebuild).toMatchObject({ canRevert: true, previous: { kind: "openai" } });
    const switchId = rebuild?.switchId ?? "";
    await embeddings.passageRequests(3);

    const withdrawn = settingsWhere(core, (settings) => settings.rebuild?.canRevert === false);
    await core.revokeConsent("embeddings", OPENAI_ID);
    expect((await withdrawn).rebuild?.previous).toBeNull();

    const after = await core.cancelEmbeddingSwitch(switchId);
    expect(after).toMatchObject({ provider: { kind: "google" }, rebuild: { switchId } });
    expect(await embeddingsConsent(core, OPENAI_ID)).not.toBe("accepted");
    const sentToOpenAi = () => embeddings.calls.filter(({ spec }) => spec.kind === "openai").length;
    const before = sentToOpenAi();
    await core.searchPassages("chlorophyll", { mode: "hybrid" });
    expect(sentToOpenAi()).toBe(before);

    await core.allowDataFlow("embeddings", OPENAI_ID);
    expect((await core.getEmbeddingSettings()).rebuild?.canRevert).toBe(true);
    const kept = await core.cancelEmbeddingSwitch(switchId);
    expect(kept).toMatchObject({ provider: { kind: "openai" }, rebuild: null });
    embeddings.release();
    expect(await nameFound(core, "chlorophyll light")).toBe("Plants");
    expect([...keychain.secrets.values()]).toEqual([OPENAI.apiKey]);
    expect(await embeddingsConsent(core, GOOGLE_ID)).toBe("accepted");
    expectEachItsOwnKey(embeddings);
  });

  test("pressed after the new model took over, or for an earlier switch, changes nothing", async () => {
    const { core, embeddings } = await setUp();
    const onOpenAi = rebuildFinished(core);
    await core.saveEmbeddingProvider(OPENAI);
    await onOpenAi;
    const finished = rebuildFinished(core);
    const started = await core.saveEmbeddingProvider(GOOGLE);
    const switchId = started.rebuild?.switchId ?? "";
    expect(switchId).not.toBe("");
    await finished;

    const sent = embeddings.passages().length;
    const late = await core.cancelEmbeddingSwitch(switchId);
    expect(late).toMatchObject({ provider: { kind: "google" }, rebuild: null });
    expect(await nameFound(core, "interest rates")).toBe("Markets");
    expect(embeddings.passages()).toHaveLength(sent);

    embeddings.hold();
    await core.saveEmbeddingProvider(SERVER_A);
    expect(await core.cancelEmbeddingSwitch(switchId)).toMatchObject({
      provider: { baseUrl: LOCAL_SERVER_A },
      rebuild: { previous: { kind: "google" } },
    });
    embeddings.release();
  });
});

describe("Stopping while the search model changes (#2879)", { timeout: 60_000 }, () => {
  test("replacing an unfinished switch never leaves a provider with another's key", async () => {
    const { core, dataDir, embeddings, keychain } = await setUp();
    embeddings.hold();
    await core.saveEmbeddingProvider(GOOGLE);
    await embeddings.passageRequests(1);
    const stops = await stopsDuring(dataDir, keychain, () => core.saveEmbeddingProvider(OPENAI));
    embeddings.release();

    const settledOn = new Set<string>();
    for (const stop of stops) {
      const again = await restart(stop);
      const { provider } = await again.core.getEmbeddingSettings();
      settledOn.add(provider.kind);
      expect(await nameFound(again.core, "chlorophyll light")).toBe("Plants");
      expectEachItsOwnKey(again.embeddings);
      await vi.waitFor(() => {
        const own = [GOOGLE, OPENAI].find((each) => each.kind === provider.kind);
        expect([...again.keychain.secrets.values()]).toEqual(own ? [own.apiKey] : []);
      });
      again.core.close();
    }
    expect(settledOn).toEqual(new Set(["google", "built-in", "openai"]));
  });

  test("replacing one with no earlier model to go back to still ends with a model that works", async () => {
    const { core, dataDir, embeddings, keychain } = await setUp();
    const onOpenAi = rebuildFinished(core);
    await core.saveEmbeddingProvider(OPENAI);
    await onOpenAi;
    embeddings.hold();
    await core.saveEmbeddingProvider(SERVER_A);
    await embeddings.passageRequests(3);
    await core.setLocalOnly(true);
    const stops = await stopsDuring(dataDir, keychain, () => core.saveEmbeddingProvider(SERVER_B));
    embeddings.release();

    for (const stop of stops) {
      const again = await restart(stop);
      expect((await again.core.getEmbeddingSettings()).provider.kind).not.toBe("openai");
      expect(await nameFound(again.core, "chlorophyll light")).toBe("Plants");
      expect(again.embeddings.calls.filter(({ spec }) => spec.kind === "openai")).toEqual([]);
      expectEachItsOwnKey(again.embeddings);
      again.core.close();
    }
  });

  test("turning search by meaning on, off or to another model never leaves a provider with another's key", async () => {
    const { core, dataDir, keychain } = await setUp();
    const stops = await stopsDuring(dataDir, keychain, async () => {
      await core.saveEmbeddingProvider({ kind: "off" });
      const onOpenAi = rebuildFinished(core);
      await core.saveEmbeddingProvider(OPENAI);
      await onOpenAi;
      await core.saveEmbeddingProvider({ kind: "off" });
      const onServer = rebuildFinished(core);
      await core.saveEmbeddingProvider(SERVER_A);
      await onServer;
      const onGoogle = rebuildFinished(core);
      await core.saveEmbeddingProvider(GOOGLE);
      await onGoogle;
    });

    for (const stop of stops) {
      const again = await restart(stop);
      const { provider } = await again.core.getEmbeddingSettings();
      if (provider.kind !== "off") {
        expect(await nameFound(again.core, "chlorophyll light")).toBe("Plants");
      }
      expectEachItsOwnKey(again.embeddings);
      await vi.waitFor(() => expect(again.keychain.secrets.size).toBeLessThanOrEqual(1));
      again.core.close();
    }
  });

  test("a Document the switch left half done is finished after it, wherever the app stops", async () => {
    const { core, dataDir, embeddings, keychain, sources } = await setUp();
    await mkdir(sources, { recursive: true });
    const long = Array.from(
      { length: 60 },
      (_, i) => `Paragraph ${i} on harbour dredging. ${`Barge ${i} moved silt. `.repeat(60)}`,
    ).join("\n\n");
    await addAndProcess(core, [await writeSourceFile(sources, "Harbour.md", long)]);
    embeddings.hold();
    await core.saveEmbeddingProvider(SERVER_A);
    await embeddings.passageRequests(1);
    const reachedTwo = waitForDone(core, 2);
    embeddings.release(1);
    await embeddings.passageRequests(2);
    embeddings.release(1);
    await reachedTwo;
    await embeddings.passageRequests(3);
    embeddings.release(1);
    await embeddings.passageRequests(4);
    embeddings.fail({
      status: 400,
      message: "This model's maximum context length is 8192 tokens, however you requested 9000.",
    });
    const flips = async () => {
      const finished = rebuildFinished(core);
      embeddings.release();
      await finished;
    };
    const stops = await stopsDuring(dataDir, keychain, flips);

    const missing = (folder: string) => {
      const slot = queryDatabase<{ value: string }>(
        folder,
        "SELECT value FROM device_settings WHERE key = 'embeddingActiveSlot'",
      )[0]?.value;
      const column = slot === "1" ? "embedding_b" : "embedding";
      return queryDatabase<{ n: number }>(
        folder,
        `SELECT count(*) AS n FROM passages WHERE deleted_at IS NULL AND ${column} IS NULL`,
      )[0]?.n;
    };
    const halfDone = stops.filter((stop) => (missing(stop.dataDir) ?? 0) > 0);
    expect(halfDone.length).toBeGreaterThan(0);
    for (const stop of stops) {
      const again = await restart(stop);
      expect((await again.core.getEmbeddingSettings()).provider.modelId).toBe("model-a");
      await vi.waitFor(() => expect(missing(stop.dataDir)).toBe(0));
      again.core.close();
    }
  });
});

describe("A search model that can't be used (#2879)", { timeout: 30_000 }, () => {
  test("doesn't take over after a restart or Try again because only paused Documents are left", async () => {
    const { core, embeddings, start } = await setUp();
    const folderId = await addPausableFolder(core);
    embeddings.hold();
    await core.saveEmbeddingProvider(SERVER_A);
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
    await core.setLinkedFolderPaused(folderId, true);
    const held = { error: { kind: "auth" }, rebuild: { previous: { kind: "built-in" } } };

    const refusedAgain = settingsWhere(core, (settings) => settings.error !== null);
    await core.retryEmbedding();
    expect(await refusedAgain).toMatchObject(held);
    core.close();

    const again = start();
    await vi.waitFor(async () => expect(await again.getEmbeddingSettings()).toMatchObject(held));
    expect(await nameFound(again, "chlorophyll light")).toBe("Plants");

    embeddings.fail(null);
    const finished = rebuildFinished(again);
    await again.retryEmbedding();
    expect((await finished).provider.modelId).toBe("model-a");
    expect(await nameFound(again, "interest rates")).toBe("Markets");
  });

  test("a folder resumed while the finished switch waits its turn is read before the new model takes over", async () => {
    const keychain = createMemoryKeychain();
    const { get } = keychain;
    let holdNextRead = false;
    const held: { letGo?: () => void } = {};
    keychain.get = async (name) => {
      if (!holdNextRead) return get(name);
      holdNextRead = false;
      await new Promise<void>((resolve) => {
        held.letGo = resolve;
      });
      return null;
    };
    const { core, embeddings } = await setUp({ overrides: { keychain } });
    const folderId = await addPausableFolder(core);
    await core.setLinkedFolderPaused(folderId, true);
    embeddings.hold();
    await core.saveEmbeddingProvider(GOOGLE);
    await embeddings.passageRequests(1);
    embeddings.release(1);
    await embeddings.passageRequests(2);

    // A choice that is refused in the end holds the queue while the last Document finishes.
    holdNextRead = true;
    const refused = expect(
      core.saveEmbeddingProvider({ kind: "google", modelId: "another-model" }),
    ).rejects.toThrow();
    await vi.waitFor(() => expect(held.letGo).toBeDefined());
    embeddings.release(1);
    await new Promise((resolve) => setTimeout(resolve, 60));
    await core.setLinkedFolderPaused(folderId, false);
    await embeddings.passageRequests(3);
    held.letGo?.();
    await refused;

    expect(await core.getEmbeddingSettings()).toMatchObject({
      rebuild: { done: 2, total: 3, previous: { kind: "built-in" } },
    });
    expect(await nameFound(core, "satellites orbital")).toBe("Orbit");
    const finished = rebuildFinished(core);
    embeddings.release();
    expect((await finished).provider.kind).toBe("google");
  });
});

/** A keychain that answers one call to the core slowly, and every other at once. */
function slowKeychain() {
  interface Wait {
    step: "get" | "set";
    reached(): void;
    letGo: Promise<void>;
  }
  const calling = new AsyncLocalStorage<Wait>();
  const keychain = createMemoryKeychain();
  const { get, set } = keychain;
  const answer = async <T>(step: Wait["step"], result: Promise<T>): Promise<T> => {
    const wait = calling.getStore();
    if (wait?.step !== step) return result;
    await result;
    wait.reached();
    await wait.letGo;
    return result;
  };
  keychain.get = (name) => answer("get", get(name));
  keychain.set = (name, secret) => answer("set", set(name, secret));
  return {
    keychain,
    /** Starts `call` and comes back once the keychain has read or written for it; `finish` lets it answer. */
    async during<T>(step: Wait["step"], call: () => Promise<T>) {
      const reached = Promise.withResolvers<void>();
      const letGo = Promise.withResolvers<void>();
      const done = calling.run({ step, reached: reached.resolve, letGo: letGo.promise }, call);
      await reached.promise;
      return {
        finish: () => {
          letGo.resolve();
          return done;
        },
      };
    },
  };
}

describe("While a search model change waits its turn (#2879)", { timeout: 30_000 }, () => {
  test("Test connection never sends a server the key being saved for another", async () => {
    const slow = slowKeychain();
    const { core, embeddings } = await setUp({ overrides: { keychain: slow.keychain } });
    embeddings.hold();
    await core.saveEmbeddingProvider(SERVER_A);
    await embeddings.passageRequests(1);
    const saving = await slow.during("set", () => core.saveEmbeddingProvider(SERVER_B));
    const testing = core.testEmbeddingConnection(withoutKey(SERVER_A));
    await Promise.all([saving.finish(), testing]);
    const sentToA = embeddings.calls.filter(({ spec }) => spec.baseUrl === LOCAL_SERVER_A);
    expect(sentToA.length).toBeGreaterThan(1);
    expect(sentToA.map(({ spec }) => spec.apiKey)).not.toContain(SERVER_B.apiKey);
    embeddings.release();
  });

  test("the new model doesn't take over once the User took its service's permission back", async () => {
    const slow = slowKeychain();
    const { core, dataDir, embeddings } = await setUp({ overrides: { keychain: slow.keychain } });
    const onOpenAi = rebuildFinished(core);
    await core.saveEmbeddingProvider(OPENAI);
    await onOpenAi;
    embeddings.hold();
    const { rebuild } = await core.saveEmbeddingProvider(GOOGLE);
    await embeddings.passageRequests(3);
    const before = await slow.during("get", () => core.testEmbeddingConnection(withoutKey(OPENAI)));
    embeddings.release();
    await embeddings.passageRequests(4);
    // Reading the settings would wait for the flip, which waits its turn.
    await vi.waitFor(() => {
      const left = "SELECT count(*) AS count FROM passages WHERE embedding IS NULL";
      expect(queryDatabase(dataDir, left)).toEqual([{ count: 0 }]);
    });
    await core.revokeConsent("embeddings", GOOGLE_ID);
    await before.finish();

    const kept = await core.cancelEmbeddingSwitch(rebuild?.switchId ?? "");
    expect(kept).toMatchObject({ provider: { kind: "openai" }, rebuild: null });
    expect(await nameFound(core, "chlorophyll light")).toBe("Plants");
    expect(embeddings.calls.at(-1)?.spec.kind).toBe("openai");
  });

  test("the new model takes over once the User allows its service again", async () => {
    const { core, embeddings } = await setUp();
    embeddings.hold();
    await core.saveEmbeddingProvider(GOOGLE);
    await embeddings.passageRequests(1);
    await core.revokeConsent("embeddings", GOOGLE_ID);
    embeddings.release();
    const finished = rebuildFinished(core);
    await core.allowDataFlow("embeddings", GOOGLE_ID);
    expect((await finished).provider.kind).toBe("google");
    expect(await nameFound(core, "interest rates")).toBe("Markets");
  });

  test("a Document back in an emptied Library isn't left to a new model that never answered", async () => {
    const slow = slowKeychain();
    const { core, embeddings, plants, markets } = await setUp({
      overrides: { keychain: slow.keychain },
    });
    const folderId = await addPausableFolder(core);
    await core.setLinkedFolderPaused(folderId, true);
    const orbit = (await core.listDocuments()).find((each) => each.name === "Orbit")?.id ?? "";
    embeddings.fail({ status: 401, message: "Incorrect API key provided." });
    await core.saveEmbeddingProvider(SERVER_A);
    await vi.waitFor(async () => {
      expect((await core.getEmbeddingSettings()).error?.kind).toBe("auth");
    });
    const before = await slow.during("get", () =>
      core.testEmbeddingConnection(withoutKey(SERVER_A)),
    );
    await core.deleteDocuments([plants.id, markets.id, orbit]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    await core.restore([{ kind: "document", id: orbit }]);
    await before.finish();

    expect(await core.getEmbeddingSettings()).toMatchObject({
      rebuild: { previous: { kind: "built-in" } },
    });
    expect(await nameFound(core, "satellites orbital")).toBe("Orbit");
  });

  test("an answer to the old key doesn't let the new model take over with a new one", async () => {
    const wrongKey = mockEmbeddingModels();
    wrongKey.fail({ status: 401, message: "Incorrect API key provided." });
    const embeddings = mockEmbeddingModels();
    const { core } = await setUp({
      overrides: {
        createEmbeddingModel: (spec) =>
          (spec.apiKey === "key-wrong" ? wrongKey : embeddings).createEmbeddingModel(spec),
      },
    });
    embeddings.hold();
    await core.saveEmbeddingProvider(SERVER_A);
    await embeddings.passageRequests(1);
    embeddings.release(1);
    await embeddings.passageRequests(2);
    await core.saveEmbeddingProvider({ ...SERVER_A, apiKey: "key-wrong" });
    embeddings.release();
    await vi.waitFor(async () => {
      expect(await core.getEmbeddingSettings()).toMatchObject({
        error: { kind: "auth" },
        rebuild: { previous: { kind: "built-in" } },
      });
    });
    expect(wrongKey.calls.length).toBeGreaterThan(0);
    expect(await nameFound(core, "chlorophyll light")).toBe("Plants");
  });
});

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  type Core,
  type CoreAdapters,
  DATABASE_FILE,
  InvalidInputError,
  JEV_DEFAULT_REVIEW_BAND,
  type SaveChatProviderInput,
} from "../../src/core";
import { decisionsFromProbabilities } from "../../src/core/tags/jev";
import {
  createMemoryKeychain,
  createTempDataFolder,
  enableBackgroundTaggingForTests,
  nextEvent,
  startCore,
} from "../helpers/core";
import { type FakeJev, JEV_KEY, startFakeJev } from "../helpers/jev";
import { scriptedModels } from "../helpers/models";
import { taggingModel } from "../helpers/tags";

enableBackgroundTaggingForTests();

const LOCAL: SaveChatProviderInput = { kind: "ollama", modelId: "local-model" };
const TYPESAFE = { id: "https://api.typesafe.ai", name: "TypeSafe Jev" };

/**
 * A core with a local chat model ready to tag (it would choose `chatChoice`)
 * and a fake Jev server. Requests to TypeSafe's hosted Jev go to the fake.
 */
async function startWithJev(overrides: Partial<CoreAdapters> = {}, chatChoice = ["Report"]) {
  const jev = await startFakeJev();
  const tagging = taggingModel(chatChoice);
  const keychain = createMemoryKeychain();
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, {
    createChatModel: scriptedModels(tagging.model).createChatModel,
    keychain,
    jevHostedUrl: jev.url,
    ...overrides,
  });
  await core.saveChatProvider(LOCAL);
  return { core, jev, tagging, keychain, dataDir };
}

/** Sets Jev up on the fake as a server on this computer, which needs no consent. */
const useLocalJev = (core: Core, jev: FakeJev) =>
  core.saveJevSettings({ apiKey: JEV_KEY, endpoint: jev.url });

describe("Jev settings", { timeout: 30_000 }, () => {
  test("saving a key turns Jev on; the key goes to the keychain, never into SQLite", async () => {
    const { core, jev, keychain, dataDir } = await startWithJev();
    const changed = nextEvent(core, "jev.changed");

    const saved = await core.saveJevSettings({ apiKey: ` ${JEV_KEY} `, endpoint: jev.url });

    const expected = {
      enabled: true,
      hasApiKey: true,
      endpoint: jev.url,
      model: "jev-latest",
      reviewBand: { low: 0.35, high: 0.65 },
      // A server on this computer: nothing leaves it.
      service: null,
    };
    expect(saved).toEqual(expected);
    expect(await changed).toEqual(expected);
    expect(await core.getJevSettings()).toEqual(expected);
    expect(keychain.secrets.get("jev:api-key")).toBe(JEV_KEY);

    // Nothing in the data folder's database files holds the key: not the file, its journal or WAL.
    const databaseFiles = (await readdir(dataDir)).filter((name) => name.startsWith(DATABASE_FILE));
    expect(databaseFiles).toContain(DATABASE_FILE);
    for (const name of databaseFiles) {
      expect((await readFile(join(dataDir, name))).includes(JEV_KEY)).toBe(false);
    }

    // Changing other settings keeps the key; removing Jev deletes it.
    expect(await core.saveJevSettings({ model: "jev-1.13.0" })).toMatchObject({
      hasApiKey: true,
      model: "jev-1.13.0",
    });
    expect(await core.removeJevSettings()).toMatchObject({ enabled: false, hasApiKey: false });
    expect(keychain.secrets.has("jev:api-key")).toBe(false);
  });

  test("settings are checked: a key first, a real URL, a band from low to high", async () => {
    const { core } = await startWithJev();

    await expect(core.saveJevSettings({})).rejects.toThrow(InvalidInputError);
    await expect(core.saveJevSettings({ apiKey: "  " })).rejects.toThrow(InvalidInputError);
    await expect(
      core.saveJevSettings({ apiKey: JEV_KEY, endpoint: "ftp://jev.example.com" }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      core.saveJevSettings({ apiKey: JEV_KEY, reviewBand: { low: 0.7, high: 0.3 } }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      core.saveJevSettings({ apiKey: JEV_KEY, reviewBand: { low: 0, high: 0.5 } }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      core.saveJevSettings({ apiKey: JEV_KEY, temperature: 1 } as never),
    ).rejects.toThrow(InvalidInputError);
    expect((await core.getJevSettings()).enabled).toBe(false);

    // A pasted endpoint loses its path; TypeSafe's own URL means the default.
    expect(
      await core.saveJevSettings({
        apiKey: JEV_KEY,
        endpoint: "https://jev.example.com/v1/systemone/",
        reviewBand: { low: 0.2, high: 0.8 },
      }),
    ).toMatchObject({
      endpoint: "https://jev.example.com",
      reviewBand: { low: 0.2, high: 0.8 },
      service: { id: "https://jev.example.com", name: "jev.example.com" },
    });
    expect(await core.saveJevSettings({ endpoint: "https://api.typesafe.ai" })).toMatchObject({
      endpoint: null,
      service: TYPESAFE,
    });
  });

  test("probabilities from the review band's low end up become decisions, with their probability", () => {
    const tags = ["sure", "unsure", "unlikely", "edge-low", "edge-high", "unanswered"].map(
      (id) => ({ id, name: id, description: "" }),
    );
    expect(
      decisionsFromProbabilities(
        tags,
        { sure: 0.9, unsure: 0.5, unlikely: 0.1, "edge-low": 0.35, "edge-high": 0.65 },
        JEV_DEFAULT_REVIEW_BAND,
      ),
    ).toEqual([
      { tagId: "sure", confidence: 0.9 },
      { tagId: "unsure", confidence: 0.5 },
      { tagId: "edge-low", confidence: 0.35 },
      { tagId: "edge-high", confidence: 0.65 },
    ]);
  });
});

describe("Tagging with Jev", { timeout: 30_000 }, () => {
  test("removing Jev while sorting names it gives sorting back to Automatic (#1907)", async () => {
    const { core, jev } = await startWithJev();
    await useLocalJev(core, jev);
    const { settings } = await core.getLibrary();
    await core.saveLibrarySettings({ ...settings, classifier: { kind: "jev" } });
    expect((await core.getLibrary()).settings.classifier).toEqual({ kind: "jev" });

    await core.removeJevSettings();
    expect((await core.getLibrary()).settings.classifier).toEqual({ kind: "automatic" });
  });
});

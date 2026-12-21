import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE, InvalidInputError } from "../../src/core";
import { createMemoryKeychain, createTempDataFolder, nextEvent, startCore } from "../helpers/core";

const JEV_KEY = "jev-test-key";
const TYPESAFE = { id: "https://api.typesafe.ai", name: "TypeSafe Jev" };
/** A Jev server on this computer, which nothing asks. */
const LOCAL_JEV = "http://127.0.0.1:8123";

async function startWithJev() {
  const keychain = createMemoryKeychain();
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, { keychain });
  return { core, keychain, dataDir };
}

describe("Jev settings", { timeout: 30_000 }, () => {
  test("saving a key turns Jev on; the key goes to the keychain, never into SQLite", async () => {
    const { core, keychain, dataDir } = await startWithJev();
    const changed = nextEvent(core, "jev.changed");

    const saved = await core.saveJevSettings({ apiKey: ` ${JEV_KEY} `, endpoint: LOCAL_JEV });

    const expected = {
      enabled: true,
      hasApiKey: true,
      endpoint: LOCAL_JEV,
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
});

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { acceptPlainTextKeys, coreOf, createDataFolder, launchApp, removeDataFolder } from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * Electron 45 deprecates safeStorage's synchronous encryptString and decryptString and
 * Electron 46 removes them (#2010). A secret the previous version wrote with the
 * synchronous API must still open with the asynchronous one, and the app must save and
 * read a key through its own keychain with no built-in chat model set up.
 */

let dataDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("a secret the synchronous safeStorage API wrote opens with the asynchronous one", async () => {
  const { app, window } = await launchApp(dataDir);
  await assertNoBuiltInChatModel(window);
  const secret = "sk-test-0123456789-secrets";
  // The app's own plain-text acceptance on Linux without a keyring comes first: it must work before a key is written.
  await acceptPlainTextKeys(window);

  const rerank = await (await coreOf(window)).evaluate(async (bridge, value) => {
    return bridge.saveRerankSettings({ kind: "cohere", apiKey: value });
  }, secret);
  expect(rerank.hasApiKey).toBe(true);

  const secretsFile = join(dataDir, "secrets.json");
  const entry = "rerank:api-key";
  const entries = JSON.parse(await readFile(secretsFile, "utf8")) as Record<string, string>;
  const stored = entries[entry] ?? "";

  // An older build reads what this one saved: the asynchronous ciphertext opens with the synchronous API.
  const older = await app.evaluate(
    ({ safeStorage }, value) => safeStorage.decryptString(Buffer.from(value, "base64")),
    stored,
  );
  expect(older).toBe(secret);

  // And this build reads what the previous version wrote: the synchronous ciphertext opens with the asynchronous API.
  const previous = await app.evaluate(
    ({ safeStorage }, value) => safeStorage.encryptString(value).toString("base64"),
    secret,
  );
  await writeFile(secretsFile, JSON.stringify({ [entry]: previous }), { mode: 0o600 });
  const reread = await (await coreOf(window)).evaluate((bridge) => bridge.getRerankSettings());
  expect(reread.hasApiKey).toBe(true);
  await app.close();
});

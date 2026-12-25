import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { SecretsFileDamagedError } from "../../src/core";
import { createFileKeychain, SECRETS_FILE } from "../../src/main/secretsFile";
import { settingSaveMessage } from "../../src/renderer/src/errors";
import { translate } from "../../src/shared/i18n";
import { createFakeCipher, createLegacyCipher } from "../helpers/cipher";
import { createTempDataFolder } from "../helpers/core";

const held = vi.hoisted(() => ({ reads: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = (...args: Parameters<typeof real.readFile>) => {
    if (held.reads === 0) return real.readFile(...args);
    held.reads -= 1;
    const words = `EBUSY: resource busy or locked, open '${String(args[0])}'`;
    return Promise.reject(Object.assign(new Error(words), { code: "EBUSY" }));
  };
  return { ...real, readFile };
});

const SECRET = "sk-test-0123456789-very-secret";

describe("The secrets file behind the Keychain adapter", () => {
  test("keeps only ciphertext, in a secrets file in the data folder", async () => {
    const file = join(await createTempDataFolder(), SECRETS_FILE);
    const keychain = createFileKeychain(file, createFakeCipher());

    await keychain.set("chat-provider:1:api-key", SECRET);

    const text = await readFile(file, "utf8");
    expect(text).not.toContain(SECRET);
    expect(Object.keys(JSON.parse(text))).toEqual(["chat-provider:1:api-key"]);
    expect(await keychain.get("chat-provider:1:api-key")).toBe(SECRET);
  });

  test("secrets survive a restart", async () => {
    const file = join(await createTempDataFolder(), SECRETS_FILE);
    await createFileKeychain(file, createFakeCipher()).set("token", SECRET);

    const reopened = createFileKeychain(file, createFakeCipher());

    expect(await reopened.get("token")).toBe(SECRET);
    expect(await reopened.get("missing")).toBeNull();
  });

  test("a secret the previous, synchronous cipher stored still opens", async () => {
    // The fake stands in for the real cipher, whose keychain is per machine; the real old bytes are checked in e2e/secretsAcrossApis.spec.ts.
    const file = join(await createTempDataFolder(), SECRETS_FILE);
    const legacy = createLegacyCipher();
    await writeFile(file, JSON.stringify({ token: legacy.encrypt(SECRET).toString("base64") }), {
      mode: 0o600,
    });

    const keychain = createFileKeychain(file, createFakeCipher());

    expect(await keychain.get("token")).toBe(SECRET);
  });

  test("a secret that can't be opened is an error, and its stored bytes are left as they are", async () => {
    const file = join(await createTempDataFolder(), SECRETS_FILE);
    const legacy = createLegacyCipher();
    await writeFile(file, JSON.stringify({ token: legacy.encrypt(SECRET).toString("base64") }), {
      mode: 0o600,
    });
    const before = await readFile(file);
    const keychain = createFileKeychain(file, {
      ...createFakeCipher(),
      decrypt: async () => {
        throw new Error("The keyring changed.");
      },
    });

    await expect(keychain.get("token")).rejects.toThrow("The keyring changed.");
    expect((await readFile(file)).equals(before)).toBe(true);

    // Entering the key again is what replaces the stored value, and only then.
    await keychain.set("token", "sk-test-entered-again");
    expect(await createFileKeychain(file, createFakeCipher()).get("token")).toBe(
      "sk-test-entered-again",
    );
  });

  test.skipIf(process.platform === "win32")("only the User can read the file", async () => {
    const file = join(await createTempDataFolder(), SECRETS_FILE);
    await createFileKeychain(file, createFakeCipher()).set("token", SECRET);

    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  test("saving several secrets at once keeps all of them", async () => {
    const file = join(await createTempDataFolder(), SECRETS_FILE);
    const keychain = createFileKeychain(file, createFakeCipher());

    await Promise.all(["a", "b", "c", "d"].map((name) => keychain.set(name, `secret-${name}`)));

    expect(await keychain.get("a")).toBe("secret-a");
    expect(await keychain.get("d")).toBe("secret-d");
  });

  test("deleting removes only that secret", async () => {
    const file = join(await createTempDataFolder(), SECRETS_FILE);
    const keychain = createFileKeychain(file, createFakeCipher());
    await keychain.set("keep", "1");
    await keychain.set("drop", "2");

    await keychain.delete("drop");
    await keychain.delete("never-stored");

    expect(await keychain.get("drop")).toBeNull();
    expect(await keychain.get("keep")).toBe("1");
  });

  test("without a keyring (basic_text), it refuses to store until plain text is allowed", async () => {
    const file = join(await createTempDataFolder(), SECRETS_FILE);
    const cipher = createFakeCipher("plain-text");
    const keychain = createFileKeychain(file, cipher);

    expect(keychain.protection()).toBe("plain-text");
    await expect(keychain.set("token", SECRET)).rejects.toThrow(/plain text/);

    keychain.allowPlainText();
    await keychain.set("token", SECRET);

    expect(cipher.plainTextAllowed).toBe(true);
    expect(await keychain.get("token")).toBe(SECRET);
  });

  test("it refuses to store anything when encryption is unavailable", async () => {
    const file = join(await createTempDataFolder(), SECRETS_FILE);
    const keychain = createFileKeychain(file, createFakeCipher("unavailable"));

    await expect(keychain.set("token", SECRET)).rejects.toThrow(/can't encrypt/);
  });

  test.each([
    { name: "empty", contents: "" },
    { name: "truncated JSON", contents: '{"token":"abc' },
    { name: "not a record of secrets", contents: "[1, 2, 3]" },
  ])("a file that is $name is damaged, and nothing is written over it", async ({ contents }) => {
    const file = join(await createTempDataFolder(), SECRETS_FILE);
    await writeFile(file, contents);
    const keychain = createFileKeychain(file, createFakeCipher());

    await expect(keychain.get("token")).rejects.toBeInstanceOf(SecretsFileDamagedError);
    await expect(keychain.set("token", SECRET)).rejects.toBeInstanceOf(SecretsFileDamagedError);
    expect(await readFile(file, "utf8")).toBe(contents);
  });

  test("a folder where the secrets file belongs is damaged too", async () => {
    const file = join(await createTempDataFolder(), SECRETS_FILE);
    await mkdir(file);
    const keychain = createFileKeychain(file, createFakeCipher());

    await expect(keychain.get("token")).rejects.toBeInstanceOf(SecretsFileDamagedError);
    await expect(keychain.set("token", SECRET)).rejects.toBeInstanceOf(SecretsFileDamagedError);
  });

  // protects=a secrets file another program has open for a moment is said to be in use, and keeps its secrets (#5195); fails_when=it is called damaged, so that the User deletes it, or a save writes over what couldn't be read
  test("one another program holds is in use, not damaged", async () => {
    const file = join(await createTempDataFolder(), SECRETS_FILE);
    const keychain = createFileKeychain(file, createFakeCipher());
    await keychain.set("token", SECRET);

    held.reads = 2;
    await expect(keychain.get("token")).rejects.toThrow(/^EBUSY/);
    const refused = await keychain.set("other", "sk-other").catch((error: unknown) => error);
    expect(
      settingSaveMessage(refused, "API key", (key, params) => translate("en", key, params)),
    ).toBe(`Couldn’t save “API key”: another program is using ${file}.`);

    await keychain.set("other", "sk-other");
    expect(await keychain.get("token")).toBe(SECRET);
  });
});

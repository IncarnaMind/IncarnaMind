import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { createPrivacy } from "../../src/core/privacy";
import { createSettings } from "../../src/core/settings";
import { openDatabase } from "../../src/core/storage";
import { createUsageData } from "../../src/core/usageData";
import { createFileLoginItem } from "../../src/main/loginItem";
import { createFileKeychain, SECRETS_FILE, type SecretCipher } from "../../src/main/secretsFile";
import { describeError, settingSaveMessage } from "../../src/renderer/src/errors";
import { errorForWindow, errorPathOf } from "../../src/shared/errorWording";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { createTempDataFolder, startCore } from "../helpers/core";

const crossed = (method: string, error: unknown) =>
  new Error(`Error invoking remote method '${method}': ${String(errorForWindow(error))}`);

const words = (language: "en" | "zh-CN") => (key: MessageKey, params?: MessageParams) =>
  translate(language, key, params);

const fakeCipher: SecretCipher = {
  protection: () => "os",
  allowPlainText: () => undefined,
  encrypt: async (text) => Buffer.from(text, "utf8"),
  decrypt: async (bytes) => bytes.toString("utf8"),
};

describe("Settings save failures carry their real failing path (#2008)", () => {
  test("read-only SQLite writes attach the real database file path and survive errorForWindow", async () => {
    const dataDir = await createTempDataFolder();
    startCore(dataDir).close();

    const dbFile = join(dataDir, DATABASE_FILE);
    const db = openDatabase(dbFile);
    try {
      const settings = createSettings(
        db,
        () => "2026-01-01T00:00:00.000Z",
        () => ["en"],
        "os",
      );
      const usageData = createUsageData({
        settings,
        sender: {
          service: { id: "posthog", name: "PostHog" },
          appVersion: "1.0.0",
          testerBuild: false,
          setEnabled: () => undefined,
          capture: () => undefined,
          captureOnce: () => undefined,
        },
        localOnly: () => false,
      });
      const privacy = createPrivacy({
        settings,
        crashReporter: { setEnabled: () => undefined },
        usageData,
      });

      // query_only makes SQLite reject writes identically on macOS, Linux (even root) and Windows.
      db.exec("PRAGMA query_only = ON");

      const captureError = (fn: () => void): unknown => {
        try {
          fn();
        } catch (error) {
          return error;
        }
        throw new Error("Expected the read-only write to fail.");
      };

      for (const { method, settingEn, settingZh, run } of [
        {
          method: "core:updateSettings",
          settingEn: "Keep pages as they look",
          settingZh: "保留网页原貌",
          run: () => settings.update({ user: { keepWebPageLook: false } }),
        },
        {
          method: "core:updatePrivacySettings",
          settingEn: "Update checks",
          settingZh: "检查更新",
          run: () => privacy.update({ automaticUpdateChecks: false }),
        },
        {
          method: "core:resetUsageInstallId",
          settingEn: "Usage data",
          settingZh: "使用数据",
          run: () => usageData.resetInstallId(),
        },
      ]) {
        const thrown = captureError(run);
        expect(errorPathOf(thrown)).toBe(dbFile);

        const ipcError = crossed(method, thrown);
        expect(describeError(ipcError).path).toBe(dbFile);
        expect(settingSaveMessage(ipcError, settingEn, words("en"))).toBe(
          `Couldn’t save “${settingEn}”: IncarnaMind isn’t allowed to change ${dbFile}.`,
        );
        expect(settingSaveMessage(ipcError, settingZh, words("zh-CN"))).toBe(
          `未能保存“${settingZh}”：IncarnaMind 没有权限修改 ${dbFile}。`,
        );
      }
    } finally {
      db.close();
    }
  });

  test("an in-memory database never attaches :memory: as a failing path", () => {
    const db = openDatabase(":memory:");
    try {
      db.exec("CREATE TABLE t (k TEXT PRIMARY KEY); PRAGMA query_only = ON;");
      let thrown: unknown;
      try {
        db.run("INSERT INTO t VALUES (?)", ["x"]);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(errorPathOf(thrown)).toBeNull();
      const ipcError = crossed("core:updateSettings", thrown);
      expect(describeError(ipcError).path).toBeNull();
      expect(settingSaveMessage(ipcError, "Appearance", words("en"))).toBe(
        "Couldn’t save “Appearance”. IncarnaMind isn’t allowed to change that file or folder.",
      );
    } finally {
      db.close();
    }
  });

  test("setLocalOnly carries the real secrets file path when the secrets file cannot be changed", async () => {
    const dataDir = await createTempDataFolder();
    const secretsFile = join(dataDir, SECRETS_FILE);
    const core = startCore(dataDir, {
      keychain: createFileKeychain(secretsFile, fakeCipher),
    });
    try {
      await core.saveEmbeddingProvider({
        kind: "openai",
        modelId: "text-embedding-3-small",
        apiKey: "sk-test-key",
      });
      // A directory where secrets.json.tmp should be fails writes on every OS (EISDIR).
      const tempFile = `${secretsFile}.tmp`;
      await mkdir(tempFile);

      let thrown: unknown;
      try {
        await core.setLocalOnly(true);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(errorPathOf(thrown)).toBe(tempFile);
      const ipcError = crossed("core:setLocalOnly", thrown);
      expect(describeError(ipcError).path).toBe(tempFile);
      expect(settingSaveMessage(ipcError, "Keep everything on this computer", words("en"))).toBe(
        `Couldn’t save “Keep everything on this computer”: IncarnaMind couldn’t change ${tempFile}.`,
      );
      expect(settingSaveMessage(ipcError, "所有内容都留在这台电脑上", words("zh-CN"))).toBe(
        `未能保存“所有内容都留在这台电脑上”：IncarnaMind 无法修改 ${tempFile}。`,
      );
    } finally {
      core.close();
    }
  });

  test("setLocalOnly carries the real secrets file path when secrets.json is damaged", async () => {
    const dataDir = await createTempDataFolder();
    const secretsFile = join(dataDir, SECRETS_FILE);
    const core = startCore(dataDir, {
      keychain: createFileKeychain(secretsFile, fakeCipher),
    });
    try {
      await core.saveEmbeddingProvider({
        kind: "openai",
        modelId: "text-embedding-3-small",
        apiKey: "sk-test-key",
      });
      await writeFile(secretsFile, "{not-json");
      let thrown: unknown;
      try {
        await core.setLocalOnly(true);
      } catch (error) {
        thrown = error;
      }
      expect(errorPathOf(thrown)).toBe(secretsFile);
      const ipcError = crossed("core:setLocalOnly", thrown);
      expect(settingSaveMessage(ipcError, "Keep everything on this computer", words("en"))).toBe(
        `Couldn’t save “Keep everything on this computer”: ${secretsFile} is damaged.`,
      );
      expect(settingSaveMessage(ipcError, "所有内容都留在这台电脑上", words("zh-CN"))).toBe(
        `未能保存“所有内容都留在这台电脑上”：${secretsFile} 已损坏。`,
      );
    } finally {
      core.close();
    }
  });

  test("setOpenAtLogin keeps its own file-specific wording when login-item.json cannot be written", async () => {
    const dataDir = await createTempDataFolder();
    const loginFile = join(dataDir, "login-item.json");
    await mkdir(loginFile);
    const core = startCore(dataDir, {
      loginItem: createFileLoginItem(dataDir),
    });
    try {
      let thrown: unknown;
      try {
        await core.setOpenAtLogin(true);
      } catch (error) {
        thrown = error;
      }
      const ipcError = crossed("core:setOpenAtLogin", thrown);
      expect(settingSaveMessage(ipcError, "Open at login", words("en"))).toBe(
        `Couldn’t change ${loginFile}, which opens IncarnaMind at login. Check its permissions or remove it.`,
      );
      expect(settingSaveMessage(ipcError, "登录时打开", words("zh-CN"))).toBe(
        `无法修改 ${loginFile}，登录时由它打开 IncarnaMind。请检查它的权限，或移除它。`,
      );
    } finally {
      core.close();
    }
  });
});

import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge } from "../src/core/api";

export const OWN_AI_DRIVER_PATH = resolve(__dirname, "stress/noteOwnAiDriver.mjs");

/** Asserts that no built-in chat provider or chat model is set up in the app (#4256). */
export async function assertNoBuiltInChatModel(window: Page): Promise<void> {
  const state = await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const [providers, settings] = await Promise.all([core.listChatProviders(), core.getSettings()]);
    return { providerCount: providers.length, chatModel: settings.user.chatModel };
  });
  expect(state.providerCount, "Expected no built-in chat provider in the app (#4256)").toBe(0);
  expect(state.chatModel, "Expected no built-in chatModel in the app (#4256)").toBeNull();
}

/** Installs a shim invoking e2e/stress/noteOwnAiDriver.mjs as the User's own Claude Code CLI. */
export async function installOwnAiDriverShim(binDir: string): Promise<string> {
  if (process.platform === "win32") {
    const shim = join(binDir, "claude.cmd");
    await writeFile(shim, `@echo off\r\n"${process.execPath}" "${OWN_AI_DRIVER_PATH}" %*\r\n`);
    return shim;
  }
  const shim = join(binDir, "claude");
  const sq = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  await writeFile(shim, `#!/bin/sh\nexec ${sq(process.execPath)} ${sq(OWN_AI_DRIVER_PATH)} "$@"\n`);
  await chmod(shim, 0o755);
  return shim;
}

/** Connects the scripted Claude Code stand-in with no built-in model set up in the app (#4256). */
export async function connectOwnAiStandIn(
  window: Page,
  folderIds: readonly string[] = [ALL_SHARED_ID],
): Promise<string> {
  await assertNoBuiltInChatModel(window);
  return window.evaluate(
    async ({ ids }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const secrets = await core.getSecretStorage();
      if (secrets.protection === "plain-text" && !secrets.plainTextAccepted) {
        await core.acceptPlainTextSecretStorage();
      }
      await core.setAgentsEnabled(true);
      const existing = (await core.getAgents()).pairings.find((p) => p.client === "claude-code");
      if (existing) {
        await core.updateAgent(existing.id, { folderIds: [...ids], propose: true });
        return existing.id;
      }
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [...ids],
        propose: true,
      });
      return pairing.id;
    },
    { ids: folderIds },
  );
}

/** Per-check scenario overrides read by e2e/stress/checkDriverHelper.mjs from INCARNAMIND_STRESS_SCENARIO_DIR. */
export interface OwnAiCheckConfig {
  mode?: "normal" | "wait" | "signed-out" | "limit" | "error" | "stray-tool";
  holdFile?: string;
  stepFile?: string;
  readyFile?: string;
  logFile?: string;
  batchDelayMs?: number;
  truth?: Array<{
    match: string;
    verdict: string;
    retryVerdict?: string;
    retryExplanation?: string;
    sourceQuote?: string;
    explanation?: string;
    change?: { replace: string; with: string };
  }>;
}

/** Writes check.json inside `scenarioDir` for the next sealed Check run on noteOwnAiDriver.mjs. */
export async function writeOwnAiCheckConfig(
  scenarioDir: string,
  config: OwnAiCheckConfig | null,
): Promise<void> {
  await mkdir(scenarioDir, { recursive: true });
  const target = join(scenarioDir, "check.json");
  if (config === null) {
    await rm(target, { force: true });
    return;
  }
  await writeFile(target, JSON.stringify(config));
}

/** Writes control.json inside `scenarioDir` for CLI-level faults (`signedOut`, `versionFail`). */
export async function writeOwnAiControl(
  scenarioDir: string,
  control: { signedOut?: boolean; versionFail?: boolean } | null,
): Promise<void> {
  await mkdir(scenarioDir, { recursive: true });
  const target = join(scenarioDir, "control.json");
  if (control === null) {
    await rm(target, { force: true });
    return;
  }
  await writeFile(target, JSON.stringify(control));
}

/** Runs Check against Documents on the current Note selection via the Command Palette (#4256). */
export async function checkSelectionOnOwnAi(
  window: Page,
  language: "en" | "zh-CN" = "en",
): Promise<void> {
  const label = language === "zh-CN" ? "对照文档核对" : "Check against Documents";
  const search = window.getByTestId("sidebar-search");
  const box = await search.boundingBox();
  const openedSidebar = !box || box.x < 0;
  if (openedSidebar) {
    await window.keyboard.press("ControlOrMeta+\\");
    await expect.poll(async () => (await search.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0);
  }
  await search.click();
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(label);
  const item = window.getByTestId("palette").locator('[data-key="command:check.againstDocuments"]');
  await expect(item).toContainText(label);
  await item.click();
  await expect(window.getByTestId("palette")).toHaveCount(0);
  if (openedSidebar) {
    await window.keyboard.press("ControlOrMeta+\\");
  }
}

import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { type LaunchOptions, launchApp, type RunningApp } from "./app";

export const OWN_AI_DRIVER_PATH = resolve(__dirname, "stress/noteOwnAiDriver.mjs");
const DRY_RUN_ACP_PATH = resolve(__dirname, "../eval/ownAiLive/dryRunFake.mjs");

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

/**
 * Installs the scripted ACP v1 stand-in as the User's own Antigravity (`agy acp`), with `env` set
 * in the shim itself: the app hands the program an environment of its own.
 */
export async function installAcpDryRunShim(
  binDir: string,
  env: Record<string, string> = {},
): Promise<string> {
  const entries = Object.entries(env);
  if (process.platform === "win32") {
    const shim = join(binDir, "antigravity.cmd");
    const set = entries.map(([name, value]) => `set "${name}=${value}"\r\n`).join("");
    await writeFile(shim, `@echo off\r\n${set}"${process.execPath}" "${DRY_RUN_ACP_PATH}" %*\r\n`);
    return shim;
  }
  const shim = join(binDir, "antigravity");
  const sq = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  const set = entries.map(([name, value]) => `export ${name}=${sq(value)}\n`).join("");
  await writeFile(
    shim,
    `#!/bin/sh\n${set}exec ${sq(process.execPath)} ${sq(DRY_RUN_ACP_PATH)} "$@"\n`,
  );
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

/**
 * Launches the app with the scripted User's own AI stand-in wired (no built-in model set up in the
 * app), asserts `assertNoBuiltInChatModel`, and removes the temporary shim folder on `app.close()`.
 */
export async function launchWithOwnAi(
  dataDir: string,
  options: Omit<LaunchOptions, "fakeChat"> = {},
): Promise<RunningApp> {
  const binDir = await mkdtemp(join(tmpdir(), "incarnamind-own-ai-bin-"));
  let running: RunningApp;
  try {
    const shim = options.ownAi ?? (await installOwnAiDriverShim(binDir));
    running = await launchApp(dataDir, { ...options, fakeChat: false, ownAi: shim });
  } catch (error) {
    await rm(binDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  const close = running.app.close.bind(running.app);
  let closing: Promise<void> | undefined;
  running.app.close = () => {
    closing ??= close().finally(() =>
      rm(binDir, { recursive: true, force: true }).catch(() => undefined),
    );
    return closing;
  };
  await assertNoBuiltInChatModel(running.window);
  return running;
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
    working?: {
      inputs: Array<{ name: string; value: number; sourceQuote: string }>;
      expression: string;
      figure: string;
    };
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

/** Writes control.json inside `scenarioDir` for CLI-level faults (`signedOut`, `versionFail`, `version`, `summaryFail`, `callHelpFail`, `callHelpEmpty`). */
export async function writeOwnAiControl(
  scenarioDir: string,
  control: {
    signedOut?: boolean;
    versionFail?: boolean;
    version?: string;
    summaryFail?: boolean;
    callHelpFail?: boolean;
    callHelpEmpty?: boolean;
  } | null,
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

export interface CiteScriptEntry {
  docId?: string;
  quoteMatch?: string;
  citeQuote?: string;
  rowSpan?: number;
  rawPassageQuote?: string;
  text?: string;
  before?: string;
  after?: string;
}

export interface CiteScriptScenario {
  mode: "cite-script";
  entries: readonly CiteScriptEntry[];
  target?: "note" | "reply" | "both";
  join?: "paragraphs" | "inline";
  paragraph?: string;
  reply?: string;
}

/** Writes scenario.json (or scenario.<mindId>.json) for noteOwnAiDriver.mjs. */
export async function writeOwnAiScenario(
  scenarioDir: string,
  scenario: CiteScriptScenario | Record<string, unknown>,
  mindId?: string,
): Promise<void> {
  await mkdir(scenarioDir, { recursive: true });
  const target = mindId
    ? join(scenarioDir, `scenario.${mindId}.json`)
    : join(scenarioDir, "scenario.json");
  await writeFile(target, JSON.stringify(scenario));
}

/** Opens the Note's own-AI conversation drawer/column if a reply is currently folded. */
export async function ensureReplyOpen(window: Page): Promise<void> {
  const reply = window.getByTestId("note-column-reply");
  if ((await reply.count()) > 0 && (await reply.last().isVisible())) return;
  const opener = window
    .getByTestId("note-ask-pill-open")
    .or(window.getByTestId("note-ask-handle-toggle"))
    .first();
  if ((await opener.count()) > 0) await opener.click();
  await expect(reply.last()).toBeVisible({ timeout: 15_000 });
}

/** Sends a request through the Note's own-AI input and waits for the turn to settle. */
export async function askNoteOwnAi(
  window: Page,
  prompt: string,
  options?: { openReply?: boolean },
): Promise<void> {
  const input = window
    .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]:visible')
    .or(window.locator('[data-testid="note-ask-input"]:visible'))
    .first();
  await expect(input).toBeVisible();
  const mindId = await input.evaluate(
    (el) =>
      el.getAttribute("data-mind-id") ??
      el.closest<HTMLElement>("[data-mind-id]")?.getAttribute("data-mind-id") ??
      null,
  );
  const countTurns = () =>
    window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const convId = id ? await core.latestNoteConversation(id) : null;
      if (!convId) return { count: 0, outcome: "none" as string };
      const turns = await core.noteConversation(convId);
      return { count: turns.length, outcome: turns.at(-1)?.outcome ?? "none" };
    }, mindId);
  const before = await countTurns();
  await input.click();
  await input.fill(prompt);
  await input.press("Enter");
  await expect
    .poll(
      async () => {
        const now = await countTurns();
        if (now.count <= before.count) return "pending";
        return now.outcome;
      },
      { timeout: 30_000 },
    )
    .toBe("landed");
  const stop = window.getByTestId("note-ask-stop");
  await expect(stop).toHaveCount(0, { timeout: 15_000 });
  if (options?.openReply) await ensureReplyOpen(window);
}

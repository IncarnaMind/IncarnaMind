import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { translate } from "../src/shared/i18n";
import { installAgent } from "../tests/helpers/agentInstalls";
import {
  acceptPlainTextKeys,
  controlReads,
  createDataFolder,
  launchApp,
  removeDataFolder,
  setWindowSize,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Agents are hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

/*
 * First run panel stability (#4316): the Your AI step is one SetupPanel from its first frame,
 * Set up later never loses a press while the app list loads (20 runs across 0, 50 and 500 ms),
 * foot buttons never move from first frame through list arrival (en and zh-CN), Connect stays
 * absent while loading with its place kept, and the Meetings step keeps its panel and foot
 * buttons stationary while transcription services load.
 */

type Language = "en" | "zh-CN";
const LANGUAGES: readonly Language[] = ["en", "zh-CN"];
const STAND_INS = { ollama: "http://127.0.0.1:9", decisions: "http://127.0.0.1:9" };
const STILLS_DIR = process.env.INCARNAMIND_STILLS_4316;

let dataDir: string;
let home: string;
let apps: string;
let bin: string;
let app: ElectronApplication | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  apps = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  for (const folder of [dataDir, home, apps, bin]) await removeDataFolder(folder);
});

async function launch(found: readonly string[], language: Language): Promise<Page> {
  for (const id of found) {
    if (id === "claude-code") {
      await installAgent(id, { applications: apps, commands: apps, home }, "command");
      await writeFile(join(home, ".claude.json"), "{}\n");
    } else {
      await installAgent(id, { applications: apps, commands: apps, home });
    }
  }
  const launched = await launchApp(dataDir, {
    ...STAND_INS,
    firstRunSetup: true,
    home,
    agentApps: [apps],
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  app = launched.app;
  await setWindowSize(launched.app, launched.window, 1440, 900);
  await acceptPlainTextKeys(launched.window);
  await launched.window.evaluate(
    (chosen) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: chosen },
      }),
    language,
  );
  return launched.window;
}

/** Delays every IPC call on `channel` by `ms` milliseconds in the main process. */
async function setChannelDelay(
  electron: ElectronApplication,
  channel: string,
  ms: number,
): Promise<void> {
  await electron.evaluate(
    ({ ipcMain }, { name, delay }) => {
      interface DelayState {
        delay: number;
      }
      const key = "__testChannelDelays";
      const store =
        (globalThis as unknown as Record<string, Record<string, DelayState>>)[key] ?? {};
      (globalThis as unknown as Record<string, Record<string, DelayState>>)[key] = store;
      if (!store[name]) {
        const state: DelayState = { delay };
        store[name] = state;
        const handlers = (
          ipcMain as unknown as {
            _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
          }
        )._invokeHandlers;
        const original = handlers.get(name);
        if (!original) throw new Error(`The ${name} handler is unavailable.`);
        ipcMain.removeHandler(name);
        ipcMain.handle(name, async (event, ...args) => {
          if (state.delay > 0) {
            await new Promise((resolve) => setTimeout(resolve, state.delay));
          }
          return original(event, ...args);
        });
      } else {
        store[name].delay = delay;
      }
    },
    { name: channel, delay: ms },
  );
}

interface FootSampleResult {
  panelReplaced: number;
  buttons: Record<
    string,
    {
      replaced: number;
      count: number;
      minX: number;
      maxX: number;
      minY: number;
      maxY: number;
    }
  >;
}

/** Starts sampling DOM identity and bounding boxes for `buttonTestIds` until `stopSampler` is called. */
async function startFootSampler(window: Page, buttonTestIds: readonly string[]): Promise<void> {
  await window.evaluate((ids) => {
    const panel = document.querySelector<HTMLElement>('[data-testid="setup-panel"]');
    if (!panel) throw new Error("No setup-panel found to sample.");
    const state = {
      running: true,
      initialPanel: panel,
      panelReplaced: 0,
      buttons: Object.fromEntries(
        ids.map((id) => {
          const el = panel.querySelector<HTMLElement>(`[data-testid="${id}"]`);
          const rect = el?.getBoundingClientRect();
          return [
            id,
            {
              initial: el,
              replaced: 0,
              count: rect ? 1 : 0,
              minX: rect ? rect.x : Number.POSITIVE_INFINITY,
              maxX: rect ? rect.x : Number.NEGATIVE_INFINITY,
              minY: rect ? rect.y : Number.POSITIVE_INFINITY,
              maxY: rect ? rect.y : Number.NEGATIVE_INFINITY,
            },
          ];
        }),
      ),
      stop: () => {},
    };
    const sample = () => {
      const currentPanel = document.querySelector<HTMLElement>('[data-testid="setup-panel"]');
      if (currentPanel && currentPanel !== state.initialPanel) {
        state.panelReplaced += 1;
        state.initialPanel = currentPanel;
      }
      if (!currentPanel) return;
      for (const id of ids) {
        const entry = state.buttons[id];
        if (!entry) continue;
        const el = currentPanel.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        if (!el) continue;
        if (entry.initial && el !== entry.initial) {
          entry.replaced += 1;
          entry.initial = el;
        } else if (!entry.initial) {
          entry.initial = el;
        }
        const rect = el.getBoundingClientRect();
        entry.count += 1;
        entry.minX = Math.min(entry.minX, rect.x);
        entry.maxX = Math.max(entry.maxX, rect.x);
        entry.minY = Math.min(entry.minY, rect.y);
        entry.maxY = Math.max(entry.maxY, rect.y);
      }
    };
    const observer = new MutationObserver(sample);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    let rafId = 0;
    const tick = () => {
      if (!state.running) return;
      sample();
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    state.stop = () => {
      state.running = false;
      cancelAnimationFrame(rafId);
      observer.disconnect();
      sample();
    };
    (globalThis as unknown as { __footSampler?: typeof state }).__footSampler = state;
  }, buttonTestIds);
}

async function stopFootSampler(window: Page): Promise<FootSampleResult> {
  return window.evaluate(() => {
    const state = (
      globalThis as unknown as {
        __footSampler?: {
          panelReplaced: number;
          buttons: Record<
            string,
            {
              replaced: number;
              count: number;
              minX: number;
              maxX: number;
              minY: number;
              maxY: number;
            }
          >;
          stop(): void;
        };
      }
    ).__footSampler;
    if (!state) throw new Error("Foot sampler was not started.");
    state.stop();
    return {
      panelReplaced: state.panelReplaced,
      buttons: Object.fromEntries(
        Object.entries(state.buttons).map(([id, b]) => [
          id,
          {
            replaced: b.replaced,
            count: b.count,
            minX: b.minX,
            maxX: b.maxX,
            minY: b.minY,
            maxY: b.maxY,
          },
        ]),
      ),
    };
  });
}

async function saveStill(window: Page, name: string): Promise<void> {
  if (!STILLS_DIR) return;
  await mkdir(STILLS_DIR, { recursive: true });
  await window.screenshot({ path: join(STILLS_DIR, `${name}.png`) });
}

for (const language of LANGUAGES) {
  // protects=pressing Set up later at once when the Your AI step appears moves to Meetings across 20 runs with the app list delayed by 0, 50 and 500 ms (#4316); fails_when=the panel rebuilds or shifts Set up later mid-click so the step stays on ai
  test(`Your AI: Set up later works at once across 20 runs with 0, 50 and 500 ms list delays (${language})`, async () => {
    test.setTimeout(180_000);
    const window = await launch(["claude-code"], language);
    const electron = app;
    if (!electron) throw new Error("App not launched.");
    const delays = [0, 50, 500] as const;

    for (let i = 0; i < 20; i++) {
      const delay = delays[i % delays.length] ?? 0;
      await setChannelDelay(electron, "core:listAgentClients", delay);
      await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.saveFirstRunProgress({
          step: "ai",
          work: ["meetings"],
        }),
      );
      await window.reload();
      const panel = window.getByTestId("setup-panel");
      await expect(panel, `run ${i + 1} (${delay} ms)`).toHaveAttribute("data-step", "ai", {
        timeout: 15_000,
      });
      await panel.getByTestId("setup-skip").click();
      await expect(panel, `run ${i + 1} (${delay} ms) moved on`).toHaveAttribute(
        "data-step",
        "meetings",
        { timeout: 10_000 },
      );
    }
  });

  // protects=Your AI foot buttons stay at the exact same position from frame 1 through list arrival (with 1 app found and with 0 apps found), Connect is not offered while loading, a quiet waiting line shows after a moment, and Meetings foot buttons stay stationary while transcription services load (#4316); fails_when=foot buttons move horizontally or vertically or the panel rebuilds
  test(`Your AI and Meetings: foot buttons do not move from first frame until lists load (${language})`, async () => {
    test.setTimeout(180_000);
    const window = await launch(["claude-code"], language);
    const electron = app;
    if (!electron) throw new Error("App not launched.");

    // 1. Your AI step with 1 app found (Claude Code).
    await controlReads(electron, "core:listAgentClients", { hold: 5 });
    await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.saveFirstRunProgress({
        step: "ai",
        work: [],
      }),
    );
    await window.reload();
    const ai = window.getByTestId("setup-panel");
    await expect(ai).toHaveAttribute("data-step", "ai", { timeout: 15_000 });
    await startFootSampler(window, ["setup-back", "setup-skip"]);
    await expect(ai.getByTestId("setup-connect")).toHaveCount(0);
    await expect(ai.getByTestId("setup-ai-loading")).toHaveText(
      translate(language, "setupPage.ai.loading"),
      { timeout: 5_000 },
    );
    await saveStill(window, `4316-your-ai-before-${language}`);

    await controlReads(electron, "core:listAgentClients", { settle: "resolveAll" });
    await expect(ai.getByTestId("setup-app")).toHaveCount(1, { timeout: 15_000 });
    await expect(ai.getByTestId("setup-connect")).toBeVisible();
    await expect(ai.getByTestId("setup-ai-loading")).toHaveCount(0);
    await saveStill(window, `4316-your-ai-after-${language}`);

    const aiResult = await stopFootSampler(window);
    expect(aiResult.panelReplaced, "Your AI panel should never rebuild").toBe(0);
    for (const id of ["setup-back", "setup-skip"]) {
      const btn = aiResult.buttons[id];
      expect(btn?.replaced, `${id} node replaced`).toBe(0);
      expect(btn?.count ?? 0, `${id} sampled`).toBeGreaterThanOrEqual(2);
      expect(
        (btn?.maxX ?? 0) - (btn?.minX ?? 0),
        `${id} x moved: ${btn?.minX}..${btn?.maxX}`,
      ).toBeLessThanOrEqual(1);
      expect(
        (btn?.maxY ?? 0) - (btn?.minY ?? 0),
        `${id} y moved: ${btn?.minY}..${btn?.maxY}`,
      ).toBeLessThanOrEqual(1);
    }

    // 2. Meetings step while transcription services load.
    await controlReads(electron, "core:listTranscriptionServices", { hold: 5 });
    await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.saveFirstRunProgress({
        step: "meetings",
        work: ["meetings"],
      }),
    );
    await window.reload();
    const meetings = window.getByTestId("setup-panel");
    await expect(meetings).toHaveAttribute("data-step", "meetings", { timeout: 15_000 });
    await startFootSampler(window, ["setup-back", "setup-next"]);

    await controlReads(electron, "core:listTranscriptionServices", { settle: "resolveAll" });
    await expect(meetings.getByTestId("setup-transcription-service")).toBeVisible({
      timeout: 15_000,
    });
    const meetingsResult = await stopFootSampler(window);
    expect(meetingsResult.panelReplaced, "Meetings panel should never rebuild").toBe(0);
    for (const id of ["setup-back", "setup-next"]) {
      const btn = meetingsResult.buttons[id];
      expect(btn?.replaced, `${id} node replaced`).toBe(0);
      expect(btn?.count ?? 0, `${id} sampled`).toBeGreaterThanOrEqual(2);
      expect(
        (btn?.maxX ?? 0) - (btn?.minX ?? 0),
        `${id} x moved: ${btn?.minX}..${btn?.maxX}`,
      ).toBeLessThanOrEqual(1);
      expect(
        (btn?.maxY ?? 0) - (btn?.minY ?? 0),
        `${id} y moved: ${btn?.minY}..${btn?.maxY}`,
      ).toBeLessThanOrEqual(1);
    }
  });
}

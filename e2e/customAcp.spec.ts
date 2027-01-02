import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { installAgent } from "../tests/helpers/agentInstalls";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openSettings,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { installProgram, programAt } from "./program";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

async function shot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const FAKE_CUSTOM_ACP = `import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: "MyTool ACP", version: "1.0.0" },
      },
    }) + "\\n");
  }
});
`;

let dataDir: string;
let home: string;
let apps: string;
let app: ElectronApplication | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  apps = await realpath(await createDataFolder());
  await installAgent("claude-code", { applications: apps, commands: apps, home }, "command");
  const script = join(apps, "mytool.mjs");
  await writeFile(script, FAKE_CUSTOM_ACP, "utf8");
  await installProgram(programAt(apps, "mytool"), script);
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(apps);
});

async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(async (mode) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: mode } });
  }, appearance);
}

test("Another program… in Settings › AI probes, shows plain problems, saves, and renders in EN and ZH-CN light/dark (#4049)", async () => {
  const launched = await launchApp(dataDir, {
    home,
    agentApps: [apps],
    extraEnv: { INCARNAMIND_TEST_CUSTOM_ACP: "1" },
  });
  app = launched.app;
  const { window } = launched;
  await setWindowSize(app, window, 1280, 820);
  await dismissChatSetup(window);
  await acceptPlainTextKeys(window);
  await setAppearance(window, "light");

  const settings = await openSettings(window, "ai");

  await expect(settings.getByTestId("custom-acp-row")).toHaveCount(0);
  await settings.getByTestId("agents-connect-another").click();
  const list = settings.getByTestId("agents-list");
  await expect(list.locator("> *").last()).toHaveAttribute("data-testid", "custom-acp-row");
  const customRow = settings.getByTestId("custom-acp-row");
  await expect(customRow).toBeVisible();
  await expect(customRow).toContainText("Another program…");

  // Open inline command form and verify invalid shell syntax shows a plain problem.
  await customRow.getByTestId("custom-acp-open").click();
  const input = customRow.getByTestId("custom-acp-input");
  await expect(input).toBeFocused();
  await input.fill("mytool acp | cat");
  await customRow.getByTestId("custom-acp-submit").click();
  await expect(customRow.getByTestId("custom-acp-problem")).toContainText("no shell operators");

  // Esc closes the inline editor without closing Settings.
  await input.press("Escape");
  await expect(customRow.getByTestId("custom-acp-form")).toBeHidden();
  await expect(settings).toBeVisible();

  // Reopen, enter valid fake ACP binary by command name, verify probe succeeds and shows configured row.
  await customRow.getByTestId("custom-acp-open").click();
  await input.fill("mytool acp");
  await shot(window, "custom-acp-en-light-form");
  await customRow.getByTestId("custom-acp-submit").click();

  await expect(customRow).toHaveAttribute("data-configured", "true");
  await expect(customRow).toHaveAttribute("data-ticked", "true");
  await expect(list.getByTestId("custom-acp-row")).toHaveCount(0);
  await expect(customRow).toContainText("MyTool ACP");
  await expect(customRow.getByTestId("custom-acp-consent")).toContainText(
    "You chose this program.",
  );
  await shot(window, "custom-acp-en-light");

  // Dark mode (English).
  await setAppearance(window, "dark");
  await expect(window.locator("html")).toHaveAttribute("data-theme", "dark");
  await window.waitForTimeout(250);
  await shot(window, "custom-acp-en-dark");

  // Chinese (dark & light).
  await setLanguage(window, "zh-CN");
  await expect(customRow.getByTestId("custom-acp-consent")).toContainText("你选择了这个程序。");
  await window.waitForTimeout(250);
  await shot(window, "custom-acp-zh-dark");

  await setAppearance(window, "light");
  await expect(window.locator("html")).toHaveAttribute("data-theme", "light");
  await window.waitForTimeout(250);
  await shot(window, "custom-acp-zh-light");

  // Change opens the command to edit; Cancel leaves the program as it was.
  const command = customRow.getByTestId("custom-acp-command-shown");
  await customRow.getByTestId("custom-acp-edit").click();
  await expect(input).toHaveValue("mytool acp");
  await input.fill("another-tool acp");
  await customRow.getByTestId("custom-acp-cancel").click();
  await expect(customRow.getByTestId("custom-acp-form")).toBeHidden();
  await expect(command).toHaveText("mytool acp");
  await customRow.getByTestId("custom-acp-edit").click();
  await expect(input).toHaveValue("mytool acp");
  await customRow.getByTestId("custom-acp-cancel").click();

  // Remove clears the custom program.
  await customRow.getByTestId("custom-acp-remove").click();
  await expect(customRow).toHaveAttribute("data-configured", "false");
  await expect(customRow).toContainText("其他程序…");
});

import { mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { installAgent } from "../tests/helpers/agentInstalls";
import {
  acceptPlainTextKeys,
  catchCopies,
  copied,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  interceptOpenExternal,
  interceptOpenPath,
  launchApp,
  motionSettled,
  openSettings,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  urlsOpened,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

/*
 * Connect several AI apps on this computer in one press (#3644):
 * - First Run (#3791): one list with only the first app ticked; the User ticks the others, and one
 *   Connect writes file apps at once, leaves install-link apps waiting with their one button, and
 *   a settings-paste app with Copy and its settings under Details; Undo takes the press back.
 * - Settings › AI: "Connect all N" opens the same sheet as a dialog, connects all found apps under
 *   one Folder choice, and gives each app its own row.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const STAND_INS = { ollama: "http://127.0.0.1:9", decisions: "http://127.0.0.1:9" };
const CODEX_BEFORE = 'model = "gpt-6-luna"\n';
const CLAUDE_BEFORE = '{\n  "theme": "light"\n}\n';
const VSCODE_BEFORE =
  '{\n  "mcpServers": {\n    "github": {\n      "command": "npx"\n    }\n  }\n}\n';
const CLINE_BEFORE =
  '{\n  "mcpServers": {\n    "filesystem": {\n      "command": "npx"\n    }\n  }\n}\n';

let dataDir: string;
let home: string;
let apps: string;
let sources: string;
let app: ElectronApplication | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  apps = await realpath(await createDataFolder());
  sources = await realpath(await createDataFolder());
  await mkdir(join(home, ".codex"), { recursive: true });
  await writeFile(join(home, ".codex", "config.toml"), CODEX_BEFORE);
  await writeFile(join(home, ".claude.json"), CLAUDE_BEFORE);
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(apps);
  await removeDataFolder(sources);
});

async function shot(window: Page, name: string, width: number, height: number) {
  if (!SCREENSHOTS || !app) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await setWindowSize(app, window, width, height);
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}-${width}.png`) });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`first run: the User ticks all four found apps, and one press connects them (${language})`, async () => {
    const folders = { applications: apps, commands: apps, home };
    await installAgent("codex", folders, "command");
    await installAgent("claude-code", folders, "command");
    await installAgent("cursor", folders, "app");
    await installAgent("zed", folders, "app");

    const launched = await launchApp(dataDir, {
      ...STAND_INS,
      firstRunSetup: true,
      home,
      agentApps: [apps],
    });
    app = launched.app;
    const { window } = launched;
    await assertNoBuiltInChatModel(window);
    await interceptOpenPath(app);
    await interceptOpenExternal(app);
    await setWindowSize(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await catchCopies(window);

    // Move through Language/Work step to Your AI step in the chosen language.
    if (language === "zh-CN") {
      await setLanguage(window, "zh-CN");
    }
    const panel = window.getByTestId("setup-panel");
    // Step 1: Work (skip to Your AI step)
    if ((await panel.getAttribute("data-step")) === "work") {
      await window.getByTestId("setup-skip").click();
    }
    await expect(panel).toHaveAttribute("data-step", "ai");

    // One list of the four, only Claude Code ticked (#3791); the User ticks the rest.
    const row = (id: string) => panel.locator(`[data-testid="setup-app"][data-value="${id}"]`);
    await expect(panel.getByTestId("setup-app")).toHaveCount(3);
    await panel.getByTestId("setup-apps-more").click();
    await expect(panel.getByTestId("setup-app")).toHaveCount(4);
    await expect(panel.locator('[data-testid="setup-app-tick"]:checked')).toHaveCount(1);
    await expect(row("claude-code").getByTestId("setup-app-tick")).toBeChecked();
    for (const id of ["codex", "cursor", "zed"])
      await row(id).getByTestId("setup-app-tick").check();
    await panel.getByTestId("setup-consent-details").click();
    await expect(panel.getByTestId("setup-consent-more")).toBeVisible();
    await shot(window, `first-run-sheet-${language}`, 1440, 900);
    await shot(window, `first-run-sheet-${language}`, 900, 700);
    await setWindowSize(app, window, 1440, 900);

    // One press: two written at once, Cursor waiting for its own Install, Zed for a paste.
    await panel.getByTestId("setup-connect").click();
    const done = panel.getByTestId("setup-done");
    const doneRow = (id: string) =>
      done.locator(`[data-testid="setup-done-row"][data-client="${id}"]`);
    await expect(doneRow("codex")).not.toHaveAttribute("data-left");
    await expect(doneRow("claude-code")).not.toHaveAttribute("data-left");
    await expect(doneRow("cursor")).toHaveAttribute("data-left", "true");
    await expect(doneRow("zed")).toHaveAttribute("data-left", "true");
    // The step stays while two still need the User, and says so in plain words.
    await expect(panel.getByTestId("setup-next")).toBeDisabled();
    await shot(window, `first-run-result-${language}`, 1440, 900);
    await shot(window, `first-run-result-${language}`, 900, 700);
    await setWindowSize(app, window, 1440, 900);

    // Cursor's link opened once, and its one button opens it again.
    const linksBefore = (await urlsOpened(app)).filter((u) => u.startsWith("cursor://")).length;
    expect(linksBefore).toBe(1);
    await doneRow("cursor").getByTestId("setup-done-open").click();
    await expect
      .poll(
        async () =>
          (await urlsOpened(app as ElectronApplication)).filter((u) => u.startsWith("cursor://"))
            .length,
      )
      .toBe(2);

    // Zed's settings show only under Details, the key hidden, while Copy puts the real ones on the
    // clipboard.
    const details = doneRow("zed").getByTestId("setup-done-details");
    await expect(details.locator("pre")).toBeHidden();
    await details.locator("summary").click();
    const zedShown = await details.locator("pre").innerText();
    await doneRow("zed").getByTestId("setup-done-copy").click();
    const copiedText = await copied(window);
    expect(copiedText).toContain("incarnamind");
    expect(copiedText).not.toBe(zedShown);

    // Both settings files were written, and Undo takes every connection of the press back.
    expect(await readFile(join(home, ".codex", "config.toml"), "utf8")).toContain("incarnamind");
    expect(await readFile(join(home, ".claude.json"), "utf8")).toContain("incarnamind");
    await panel.getByTestId("setup-undo").click();
    await expect(panel.getByTestId("setup-apps")).toBeVisible();
    await expect
      .poll(() => readFile(join(home, ".codex", "config.toml"), "utf8"))
      .toBe(CODEX_BEFORE);
  });

  test(`settings: Connect all opens one sheet, connects each app with its own row (${language})`, async () => {
    const folders = { applications: apps, commands: apps, home };
    await mkdir(join(home, ".copilot"), { recursive: true });
    await writeFile(join(home, ".copilot", "mcp-config.json"), VSCODE_BEFORE);
    await mkdir(join(home, ".cline", "data", "settings"), { recursive: true });
    await writeFile(
      join(home, ".cline", "data", "settings", "cline_mcp_settings.json"),
      CLINE_BEFORE,
    );
    await installAgent("vscode", folders, "app");
    await installAgent("cline", folders, "command");
    await installAgent("zed", folders, "app");

    const launched = await launchApp(dataDir, { ...STAND_INS, home, agentApps: [apps] });
    app = launched.app;
    const { window } = launched;
    await assertNoBuiltInChatModel(window);
    await interceptOpenPath(app);
    await interceptOpenExternal(app);
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await catchCopies(window);

    // Create one Folder so the sheet offers All vs Choose Folders.
    const tides = join(sources, "Tides.md");
    await writeFile(tides, "# Tides\n\nSpring tides happen twice a month.\n");
    await window.evaluate(async (path) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const coast = await bridge.createLibraryGroup({ name: "Coast", description: "The sea." });
      await bridge.addDocuments([path], { groupId: coast.id });
    }, tides);
    await expectReadyDocuments(window, 1);
    const page = await openSettings(window, "ai");
    if (language === "zh-CN") {
      await setLanguage(window, "zh-CN");
    }
    const offerRow = page.getByTestId("agents-connect-all-row");
    await expect(offerRow).toBeVisible();
    await shot(window, `settings-offer-${language}`, 1440, 900);
    await shot(window, `settings-offer-${language}`, 900, 700);
    await setWindowSize(app, window, 1440, 900);

    await offerRow.getByTestId("agents-connect-all").click();
    const dialog = window.getByTestId("connect-many-dialog");
    await expect(dialog).toBeVisible();
    await acceptPlainTextKeys(window, dialog);
    await shot(window, `settings-dialog-all-${language}`, 1440, 900);
    await shot(window, `settings-dialog-all-${language}`, 900, 700);
    await setWindowSize(app, window, 1440, 900);

    // An app unticked goes from the button's count and from Details; Cancel connects nothing.
    const allow = dialog.getByTestId("connect-many-allow");
    const three = await allow.innerText();
    await dialog.getByTestId("connect-many-details").locator("summary").first().click();
    await expect(dialog.getByTestId("connect-many-app-detail")).toHaveCount(3);
    await dialog
      .locator('[data-testid="connect-many-app"][data-client="zed"]')
      .getByRole("checkbox")
      .uncheck();
    await expect(dialog.getByTestId("connect-many-app-detail")).toHaveCount(2);
    await expect(allow).toHaveText(three.replace("3", "2"));
    const reads = await dialog.getByTestId("connect-many-reads").innerText();
    await dialog.getByTestId("connect-many-propose").uncheck();
    await expect(dialog.getByTestId("connect-many-reads")).toHaveText(reads);
    await shot(window, `settings-dialog-unticked-${language}`, 1024, 720);
    await setWindowSize(app, window, 1440, 900);
    await dialog.getByTestId("connect-many-cancel").click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("agent-pairing")).toHaveCount(0);
    expect(await readFile(join(home, ".copilot", "mcp-config.json"), "utf8")).toBe(VSCODE_BEFORE);

    await offerRow.getByTestId("agents-connect-all").click();
    await expect(dialog.getByTestId("connect-many-app-detail")).toHaveCount(3);
    await expect(dialog.getByTestId("connect-many-propose")).toBeChecked();
    await dialog.getByTestId("agent-share-folders").check();
    await dialog.getByTestId("agent-folder").check();
    await shot(window, `settings-dialog-${language}`, 1440, 900);
    await dialog.getByTestId("connect-many-allow").click();

    await expect(dialog.getByTestId("connect-many-result")).toBeVisible();
    await expect(dialog.locator('[data-client="vscode"][data-outcome="connected"]')).toBeVisible();
    await expect(dialog.locator('[data-client="cline"][data-outcome="connected"]')).toBeVisible();
    const zed = dialog.locator('[data-client="zed"][data-outcome="copy"]');
    await expect(zed).toBeVisible();
    // Zed takes a paste: its help opens, and Copy puts the settings with the real key.
    await zed.getByRole("link").click();
    await expect
      .poll(async () => (await urlsOpened(app as ElectronApplication)).at(-1))
      .toMatch(/^https:\/\/github\.com\/IncarnaMind\/IncarnaMind\//);
    const zedShown = await zed.getByTestId("connect-many-paste-text").innerText();
    await zed.getByTestId("connect-many-copy").click();
    const zedCopied = await copied(window);
    expect(zedCopied).toContain("incarnamind");
    expect(zedCopied).not.toBe(zedShown);
    await dialog.getByTestId("connect-many-done").click();
    await expect(dialog).toBeHidden();

    // Every connected app has its own row, and Disconnect all removes every entry and Skill copy.
    await expect(page.getByTestId("agent-pairing")).toHaveCount(3);
    await expect(page.getByTestId("agents-connect-all-row")).toHaveCount(0);
    await page.getByTestId("agents-disconnect-all-open").click();
    await page.getByTestId("agents-disconnect-all-confirm").click();
    await expect(page.getByTestId("agent-pairing")).toHaveCount(0);
    expect(await readFile(join(home, ".copilot", "mcp-config.json"), "utf8")).toBe(VSCODE_BEFORE);
    expect(
      await readFile(join(home, ".cline", "data", "settings", "cline_mcp_settings.json"), "utf8"),
    ).toBe(CLINE_BEFORE);
    await expect(stat(join(home, ".copilot", "skills", "incarnamind", "SKILL.md"))).rejects.toThrow(
      /ENOENT/,
    );
  });

  test(`Settings › AI: one app fails while the others connect, and Try again recovers it (${language})`, async () => {
    const folders = { applications: apps, commands: apps, home };
    await mkdir(join(home, ".copilot"), { recursive: true });
    await writeFile(join(home, ".copilot", "mcp-config.json"), VSCODE_BEFORE);
    await installAgent("vscode", folders, "app");
    await installAgent("cline", folders, "command");
    await installAgent("cursor", folders, "app");
    // Put a directory at Cline's settings path so Cline's setup fails cleanly on every OS while VS Code and Cursor succeed.
    const clineSettings = join(home, ".cline", "data", "settings", "cline_mcp_settings.json");
    await mkdir(clineSettings, { recursive: true });

    const launched = await launchApp(dataDir, { ...STAND_INS, home, agentApps: [apps] });
    app = launched.app;
    const { window } = launched;
    await assertNoBuiltInChatModel(window);
    await interceptOpenPath(app);
    await interceptOpenExternal(app);
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);

    const page = await openSettings(window, "ai");
    if (language === "zh-CN") {
      await setLanguage(window, "zh-CN");
    }
    await page.getByTestId("agents-connect-all").click();
    const dialog = window.getByTestId("connect-many-dialog");
    await expect(dialog).toBeVisible();
    await acceptPlainTextKeys(window, dialog);
    await dialog.getByTestId("connect-many-allow").click();

    await expect(dialog.getByTestId("connect-many-result")).toBeVisible();
    await expect(dialog.locator('[data-client="vscode"][data-outcome="connected"]')).toBeVisible();
    await expect(dialog.locator('[data-client="cursor"][data-outcome="opened"]')).toBeVisible();
    const failed = dialog.locator('[data-client="cline"][data-outcome="failed"]');
    await expect(failed).toBeVisible();
    await shot(window, `settings-partial-failed-${language}`, 1440, 900);
    await shot(window, `settings-partial-failed-${language}`, 900, 700);
    await setWindowSize(app, window, 1440, 900);

    // Fix the file and press Try again for Cline alone; it connects without touching VS Code or Cursor.
    await rm(clineSettings, { recursive: true, force: true });
    await writeFile(clineSettings, CLINE_BEFORE);
    await failed.getByTestId("connect-many-retry").click();
    await expect(dialog.locator('[data-client="cline"][data-outcome="connected"]')).toBeVisible();

    // Cursor's link opens again, and Undo takes back VS Code alone.
    const cursorLinks = async () =>
      (await urlsOpened(app as ElectronApplication)).filter((each) => each.startsWith("cursor://"))
        .length;
    expect(await cursorLinks()).toBe(1);
    await dialog.getByTestId("connect-many-open-again").click();
    await expect.poll(cursorLinks).toBe(2);
    await dialog.locator('[data-client="vscode"]').getByTestId("connect-many-undo").click();
    await expect(dialog.locator('[data-client="vscode"][data-outcome="undone"]')).toBeVisible();
    expect(await readFile(join(home, ".copilot", "mcp-config.json"), "utf8")).toBe(VSCODE_BEFORE);
    await dialog.getByTestId("connect-many-done").click();
    await expect(page.getByTestId("agent-pairing")).toHaveCount(2);
  });
}

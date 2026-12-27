import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { fromFolderMenu, openFolderInAll } from "./all";
import { interceptOpenDialog, openSettings, pointAndClick, runCommand } from "./app";
import { installOwnAiDriverShim } from "./ownAiStandIn";

export interface StepTimer {
  step<T>(label: string, fn: () => Promise<T>): Promise<T>;
  summary(): void;
}

/** Records each step's wall-clock seconds in the run's log without asserting any speed limit. */
export function createStepTimer(journey: string): StepTimer {
  const entries: { label: string; seconds: number }[] = [];
  return {
    async step<T>(label: string, fn: () => Promise<T>): Promise<T> {
      const start = performance.now();
      const result = await fn();
      const seconds = (performance.now() - start) / 1000;
      entries.push({ label, seconds });
      console.log(`[journey:${journey}] ${label}: ${seconds.toFixed(2)}s`);
      return result;
    },
    summary() {
      const total = entries.reduce((sum, each) => sum + each.seconds, 0);
      console.log(`[journey:${journey}] total (${entries.length} steps): ${total.toFixed(2)}s`);
    },
  };
}

/** Installs the scripted Claude Code CLI shim so Settings › AI discovers it under "On this computer". */
export async function prepareClaudeCodeShim(home: string, bin: string): Promise<string> {
  const shim = await installOwnAiDriverShim(bin);
  await mkdir(join(home, ".claude"), { recursive: true });
  await writeFile(join(home, ".claude.json"), "{}\n");
  return shim;
}

/** Closes Settings via its close button and confirms the dialog is hidden. */
export async function closeSettingsInUi(window: Page): Promise<void> {
  const settings = window.getByTestId("settings");
  if (await settings.isVisible()) {
    await pointAndClick(window, settings.getByTestId("settings-close"));
    await expect(settings).toBeHidden();
  }
}

/** Sets the User's author name in Settings › General with keyboard input. */
export async function setAuthorNameInUi(window: Page, name: string): Promise<void> {
  const settings = await openSettings(window, "general");
  const field = settings.getByTestId("author-name");
  await pointAndClick(window, field);
  await field.fill(name);
  await field.press("Enter");
  await expect(field).toHaveValue(name);
  await closeSettingsInUi(window);
}

/**
 * Turns on the scripted Claude Code program in Settings › AI using real clicks, leaving no
 * built-in model set up in the app. On Linux without a keyring, accepts plain-text secret storage
 * through the on-screen notice checkbox as a User does.
 */
export async function connectClaudeCodeInUi(window: Page): Promise<void> {
  const settings = await openSettings(window, "ai");
  const program = settings.locator('[data-testid="agent-program"][data-client="claude-code"]');
  await expect(program).toBeVisible({ timeout: 20_000 });
  if ((await program.getAttribute("data-ticked")) !== "true") {
    const toggle = program.getByTestId("agent-program-toggle");
    const notice = settings.getByTestId("plain-text-secrets");
    if ((await notice.isVisible()) || (await toggle.isDisabled())) {
      await expect(notice).toBeVisible({ timeout: 10_000 });
      await expect(toggle).toBeDisabled();
      await test.info().attach("settings-ai-plain-text-notice.png", {
        body: await window.screenshot(),
        contentType: "image/png",
      });
      await pointAndClick(window, notice.getByRole("checkbox"));
      await expect(notice).toBeHidden();
    }
    await expect(toggle).toBeEnabled({ timeout: 20_000 });
    await pointAndClick(window, toggle);
    await expect(program).toHaveAttribute("data-ticked", "true", { timeout: 20_000 });
  }
  await closeSettingsInUi(window);
}

/** Switches the interface language through Settings › General's language menu. */
export async function setLanguageInUi(window: Page, language: "en" | "zh-CN"): Promise<void> {
  const settings = await openSettings(window, "general");
  const choice = settings.getByTestId("language-choice");
  await expect(choice).toBeVisible();
  await pointAndClick(window, choice);
  const label = language === "zh-CN" ? "简体中文" : "English";
  await pointAndClick(
    window,
    settings.getByTestId("language-choice-menu").getByRole("menuitemradio", {
      name: label,
      exact: true,
    }),
  );
  await expect(choice).toContainText(label);
  await expect(window.locator("html")).toHaveAttribute("lang", language);
  await closeSettingsInUi(window);
}

/** Sets the Output location in Settings › General through the real button and file picker. */
export async function setOutputFolderInUi(
  app: ElectronApplication,
  window: Page,
  outDir: string,
): Promise<void> {
  await interceptOpenDialog(app, outDir);
  const settings = await openSettings(window, "general");
  const section = settings.getByTestId("output-location-settings");
  await expect(section).toBeVisible();
  await pointAndClick(window, section.getByTestId("output-location-change"));
  await expect(section.getByTestId("output-location-path")).toContainText(basename(outDir));
  await closeSettingsInUi(window);
}

/** Creates a Folder via the sidebar + menu and names it with the keyboard. */
export async function createFolderInUi(window: Page, name: string): Promise<Locator> {
  const hidden = window.locator('[data-testid="sidebar-panel"][data-hidden="true"]');
  if ((await hidden.count()) > 0) {
    await pointAndClick(window, window.getByTestId("sidebar-toggle"));
    await expect(hidden).toHaveCount(0);
  }
  await pointAndClick(window, window.getByTestId("plus-menu"));
  await pointAndClick(window, window.getByTestId("plus-new-folder"));
  const line = window.getByTestId("all-folder-line");
  const input = line.locator("input");
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  await window.keyboard.press("ControlOrMeta+a");
  await window.keyboard.type(name);
  await window.keyboard.press("Enter");
  await expect(input).toHaveCount(0);
  await expect(line).toContainText(name);
  return line;
}

/** Adds files directly into the Folder currently open in All via its ⋯ menu and the file dialog. */
export async function addFilesToOpenFolderInUi(
  app: ElectronApplication,
  window: Page,
  paths: readonly string[],
): Promise<void> {
  await interceptOpenDialog(app, [...paths]);
  await fromFolderMenu(window, "folder.addDocuments");
}

/** Turns on "Keep inside" on the Folder currently open in All and asserts its lock icon shows. */
export async function keepOpenFolderInsideInUi(window: Page): Promise<void> {
  const line = window.getByTestId("all-folder-line");
  await fromFolderMenu(window, "folder.keepInside");
  await expect(line.getByTestId("folder-wall")).toBeVisible();
}

/** Opens the named Folder in All and confirms its Keep-inside lock icon is still shown. */
export async function expectFolderKeptInsideInUi(window: Page, name: string): Promise<void> {
  const line = await openFolderInAll(window, name);
  await expect(line.getByTestId("folder-wall")).toBeVisible();
}

/** Opens the Figure schedule tab for the front Note through ⌘K. */
export async function openFigureScheduleInUi(
  window: Page,
  label = "Figure schedule",
): Promise<Locator> {
  await runCommand(window, "mind.figures", label);
  const schedule = window.getByTestId("figure-schedule");
  await expect(schedule).toBeVisible({ timeout: 30_000 });
  return schedule;
}

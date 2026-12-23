import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { translate } from "../src/shared/i18n";
import { installAgent } from "../tests/helpers/agentInstalls";
import {
  acceptPlainTextKeys,
  createDataFolder,
  interceptOpenExternal,
  interceptOpenPath,
  launchApp,
  noteCheck,
  removeDataFolder,
} from "./app";
import { type InstallerStandIn, startInstallerStandIn } from "./claudeInstaller";
import { installProgram, programAt } from "./program";

test.skip(!SHOW_AGENT_CONNECTION, "Agents are hidden while SHOW_AGENT_CONNECTION is false.");
/*
 * Getting to a first AI without a developer's help: signing in from the line that says it is
 * needed, and an AI installed while the first run waits. Nothing is downloaded or opened.
 */

type Language = "en" | "zh-CN";

let dataDir: string;
let home: string;
let apps: string;
let bin: string;
let modeFile: string;
let app: ElectronApplication | null = null;
let installer: InstallerStandIn;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  apps = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  modeFile = join(home, "own-ai-mode.txt");
  await writeFile(modeFile, "explain");
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await installer.close();
  for (const folder of [dataDir, home, apps, bin]) await removeDataFolder(folder);
});

async function firstRun(language: Language): Promise<Page> {
  const launched = await launchApp(dataDir, {
    ollama: "http://127.0.0.1:9",
    decisions: "http://127.0.0.1:9",
    firstRunSetup: true,
    examples: true,
    home,
    agentApps: [apps],
    claudeInstaller: installer.origin,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile },
  });
  app = launched.app;
  const { window } = launched;
  await acceptPlainTextKeys(window);
  await interceptOpenPath(app);
  await interceptOpenExternal(app);
  await window.evaluate(
    (chosen) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: chosen },
      }),
    language,
  );
  await window.getByTestId("setup-skip").click();
  await expect(window.getByTestId("setup-panel")).toHaveAttribute("data-step", "ai");
  return window;
}

const signedOutClaudeCode = async () => {
  installer = await startInstallerStandIn({ binary: "/tmp/fake-claude", signIn: "hold" });
  await writeFile(modeFile, "signed-out");
  await installAgent("claude-code", { applications: apps, commands: apps, home }, "command");
};

for (const language of ["en", "zh-CN"] as const) {
  const say = (key: Parameters<typeof translate>[1], params = {}) =>
    translate(language, key, params);

  // protects=a person who signs in from a Note sees each step where they pressed, and one press then sends their question; fails_when=the line keeps saying "isn't signed in" while or after they sign in
  test(`Sign in from a Note's question says how it goes, then sends it (${language})`, async () => {
    await signedOutClaudeCode();
    const window = await firstRun(language);
    await window.getByTestId("setup-connect").click();
    const input = window.getByTestId("note-ask-input");
    await input.click();
    await input.pressSequentially("What does this paper recommend?");
    await input.press("Enter");

    const line = window.getByTestId("note-ask-problem").first();
    const signIn = line.getByTestId("note-ask-sign-in");
    await expect(line).toContainText(say("noteAsk.problem.signed-out", { agent: "Claude Code" }));
    await signIn.click();
    await expect(line).toContainText(say("setupPage.ai.install.signIn"));
    await expect(signIn).toHaveText(say("agents.install.signIn.reopen"));

    installer.behavior.signIn = "no-plan";
    await signIn.click();
    await expect(line).toContainText(say("agents.install.noPlan.title"));
    await expect(signIn).toHaveText(say("agents.install.noPlan.tryOther"));

    installer.behavior.signIn = "signed-in";
    installer.behavior.auth = "signed-in";
    await writeFile(modeFile, "explain");
    await signIn.click();
    await expect(line).toContainText(say("agents.install.signIn.signedIn"));
    await expect(signIn).toHaveCount(0);
    await expect(input).toHaveValue("What does this paper recommend?");
    await input.press("Enter");
    await expect(window.getByTestId("note-ask-problem")).toHaveCount(0);
    await expect(input).toHaveValue("");
  });

  // protects=the same on a Note's check card; fails_when=the card keeps saying "isn't signed in" after the User signed in
  test(`Sign in from a Note's check says how it goes, then checks (${language})`, async () => {
    await signedOutClaudeCode();
    const window = await firstRun(language);
    await window.getByTestId("setup-connect").click();
    await noteCheck(window).click();
    const asked = window.getByTestId("checks-asked");
    const signIn = window.getByTestId("checks-asked-sign-in");
    if (!(await signIn.isVisible())) await noteCheck(window).click();
    await signIn.click();
    await expect(asked).toHaveText(say("setupPage.ai.install.signIn"));

    installer.behavior.signIn = "signed-in";
    installer.behavior.auth = "signed-in";
    await writeFile(modeFile, "explain");
    await signIn.click();
    await expect(asked).toHaveText(say("agents.install.signIn.signedIn"));
    await expect(signIn).toHaveCount(0);
    await window.getByTestId("checks-asked-line-ask").click();
    await expect(noteCheck(window)).not.toHaveAttribute("data-state", "check");
  });

  // protects=an AI app installed while the first run waits is found as the User comes back; fails_when=the step keeps offering to install it, or its own page keeps saying it isn't here
  test(`An AI app installed meanwhile is found on coming back (${language})`, async () => {
    installer = await startInstallerStandIn();
    const window = await firstRun(language);
    await expect(window.getByTestId("setup-install-claude-code")).toBeVisible();
    await window.getByTestId("setup-another-app").click();
    await window.locator('[data-testid="setup-another-app"][data-value="codex"]').click();
    await expect(window.getByTestId("setup-not-installed")).toBeVisible();

    await installAgent("codex", { applications: apps, commands: apps, home }, "command");
    await window.evaluate(() => globalThis.dispatchEvent(new Event("focus")));
    await expect(window.getByTestId("setup-not-installed")).toHaveCount(0);
    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");
    await expect(window.locator('[data-testid="setup-app"][data-value="codex"]')).toBeVisible();
    await expect(window.getByTestId("setup-connect")).toBeEnabled();
  });
}

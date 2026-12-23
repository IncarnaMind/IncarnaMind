import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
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
  urlsOpened,
} from "./app";
import { type InstallerStandIn, startInstallerStandIn } from "./claudeInstaller";
import { installProgram, programAt } from "./program";

test.skip(!SHOW_AGENT_CONNECTION, "Agents are hidden while SHOW_AGENT_CONNECTION is false.");
/*
 * Getting to a first AI without a developer's help: signing in from the line that says it is
 * needed, and an AI installed while the first run waits. Nothing is downloaded or opened.
 */

const STILLS = process.env.INCARNAMIND_STILLS;

async function still(window: Page, name: string): Promise<void> {
  if (!STILLS) return;
  await mkdir(STILLS, { recursive: true });
  await window.screenshot({ path: join(STILLS, `${name}.png`) });
}

/** Whether the row's line stays on one line in the window's width. */
const onOneLine = (row: Locator) =>
  row
    .getByTestId("setup-install-line")
    .evaluate((line) => line.getClientRects().length === 1 && line.clientHeight <= 20);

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
    await expect(line).toContainText(say("agents.install.failed.noPlan"));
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

  // protects=with no AI here, a paid Claude plan and ChatGPT each have their own row in one line, Claude Code's the only black button, and ChatGPT's opens OpenAI's page; fails_when=somebody who uses ChatGPT finds nothing for them, or a line wraps
  test(`No AI here: Claude Code and ChatGPT each have a row (${language})`, async () => {
    installer = await startInstallerStandIn();
    const window = await firstRun(language);
    const claude = window.getByTestId("setup-install-row");
    const chatGpt = window.getByTestId("setup-chatgpt-row");
    await expect(claude).toContainText(say("setupPage.ai.install.line"));
    await expect(chatGpt).toContainText(say("setupPage.ai.chatgpt.line"));
    expect(await onOneLine(claude)).toBe(true);
    expect(await onOneLine(chatGpt)).toBe(true);
    await still(window, `two-rows-${language}`);
    await window.getByTestId("setup-get-chatgpt").click();
    await expect
      .poll(async () => urlsOpened(app as ElectronApplication))
      .toEqual(["https://chatgpt.com/download/"]);

    // Another app… says which ones need a command, before one is chosen.
    await window.getByTestId("setup-another-app").click();
    const tiles = window.getByTestId("setup-another").getByTestId("setup-another-app");
    const tile = (id: string) =>
      window.locator(`[data-testid="setup-another-app"][data-value="${id}"]`);
    await expect(tile("qwen-code")).toContainText(say("setupPage.ai.another.command"));
    await expect(tile("workbuddy").getByTestId("setup-another-command")).toHaveCount(0);
    const order = await tiles.evaluateAll((all) =>
      all.map((each) => each.getAttribute("data-value")),
    );
    if (language === "zh-CN")
      expect(order.slice(0, 3)).toEqual(["qwen-code", "kimi-code", "workbuddy"]);
    else expect(order[0]).not.toBe("qwen-code");
    await still(window, `another-app-${language}`);
  });

  // protects=an app that isn't here is got first and can still be connected, and asking it says it isn't installed, copying and opening nothing; fails_when=the User is told that ChatGPT opened, or to paste into it, on a computer without it
  test(`ChatGPT not installed: Get the app, and asking it says so (${language})`, async () => {
    installer = await startInstallerStandIn();
    const window = await firstRun(language);
    const running = app as ElectronApplication;
    await running.evaluate(({ app: electron }) => {
      electron.getApplicationNameForProtocol = () => "";
    });
    await window.getByTestId("setup-another-app").click();
    await window.locator('[data-testid="setup-another-app"][data-value="codex"]').click();
    await expect(window.getByTestId("setup-not-installed")).toHaveText(
      say("error.agent.notInstalled", { agent: "ChatGPT" }),
    );
    const connect = window.getByTestId("setup-another-allow");
    await expect(connect).toHaveText(say("agents.connect.anyway"));
    await expect(window.getByTestId("setup-another-allow-get-app")).toHaveAttribute(
      "href",
      "https://chatgpt.com/download/",
    );
    await still(window, `chatgpt-not-here-${language}`);
    await connect.click();
    const asks = window.getByTestId("setup-panel");
    await expect(asks).not.toHaveAttribute("data-step", "ai");
    await expect(asks).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+j");
    const notice = window.getByTestId("error-notice");
    await expect(notice).toContainText(say("error.agent.notInstalled", { agent: "ChatGPT" }));
    await still(window, `ask-chatgpt-not-here-${language}`);
    expect(await urlsOpened(running)).toEqual([]);
    await notice.getByTestId("error-notice-action").click();
    await expect.poll(() => urlsOpened(running)).toEqual(["https://chatgpt.com/download/"]);
  });

  // protects=a Claude Code too old to answer is updated from the line that says so, and the question then goes; fails_when=the User has to know how a command-line program is updated
  test(`An old Claude Code is updated from the Note's line (${language})`, async () => {
    installer = await startInstallerStandIn({
      binary: "/tmp/fake-claude",
      updatable: true,
      install: "hold",
      auth: "signed-in",
    });
    await writeFile(modeFile, "too-old");
    await installAgent("claude-code", { applications: apps, commands: apps, home }, "command");
    const window = await firstRun(language);
    await window.getByTestId("setup-connect").click();
    const input = window.getByTestId("note-ask-input");
    await input.click();
    await input.pressSequentially("What does this paper recommend?");
    await input.press("Enter");
    const line = window.getByTestId("note-ask-problem").first();
    const update = line.getByTestId("note-ask-update");
    await expect(update).toHaveText(say("agents.install.update"));
    await still(window, `too-old-${language}`);
    await update.click();
    await expect(line).toContainText(say("agents.install.update.running"));
    expect(installer.installCalls).toBe(1);
    await writeFile(modeFile, "explain");
    installer.releaseInstall();
    await expect(line).toContainText(say("agents.install.update.done"));
    await expect(input).toHaveValue("What does this paper recommend?");
    await input.press("Enter");
    await expect(window.getByTestId("note-ask-problem")).toHaveCount(0);
  });

  // protects=Check with no AI says it needs one, and goes on by itself once the User has connected it; fails_when=the User has to find the Note again and press Check a second time
  test(`A check with no AI goes on once one is connected (${language})`, async () => {
    installer = await startInstallerStandIn({ install: "hold" });
    const window = await firstRun(language);
    await window.getByTestId("setup-skip").click();
    const check = noteCheck(window);
    await check.click();
    const problem = window.getByTestId("checks-problem");
    await expect(problem).toContainText(say("checks.problem.no-provider"));
    await still(window, `check-no-ai-${language}`);
    await problem.getByTestId("checks-install-claude-code").click();
    await expect(window.getByTestId("claude-code-install-progress")).toBeVisible();
    await installAgent("claude-code", { applications: apps, commands: apps, home }, "command");
    installer.releaseInstall();
    const signIn = window.getByTestId("claude-code-install-signin");
    await expect(signIn).toBeInViewport({ ratio: 1 });
    await still(window, `sign-in-in-view-${language}`);
    installer.behavior.auth = "signed-in";
    await signIn.getByTestId("claude-code-install-check-auth").click();
    await window.getByTestId("connect-agent-allow").click();
    await expect(window.getByTestId("connect-agent-dialog")).toBeHidden();
    await window.keyboard.press("Escape");
    await expect(check).not.toHaveAttribute("data-state", "check");
    await still(window, `check-went-on-${language}`);
  });
}

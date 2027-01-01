import { mkdir, realpath, writeFile } from "node:fs/promises";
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
  removeDataFolder,
} from "./app";
import { type InstallerStandIn, startInstallerStandIn } from "./claudeInstaller";
import { installProgram, programAt } from "./program";

test.skip(!SHOW_AGENT_CONNECTION, "Agents are hidden while SHOW_AGENT_CONNECTION is false.");
/*
 * Asking from Home while Claude Code is signed out: the User lands in the new Note seeing their
 * own question and why it wasn't sent, keeps both across close and reopen, signs in from that
 * line, sees Try again, and one press sends the question once and streams the answer.
 */

const STILLS = process.env.INCARNAMIND_STILLS;

async function still(window: Page, name: string): Promise<void> {
  if (!STILLS) return;
  await mkdir(STILLS, { recursive: true });
  await window.screenshot({ path: join(STILLS, `${name}.png`) });
}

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
  await writeFile(modeFile, "signed-out");
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
  await installAgent("claude-code", { applications: apps, commands: apps, home }, "command");
  installer = await startInstallerStandIn({ binary: "/tmp/fake-claude", signIn: "hold" });
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await installer.close();
  for (const folder of [dataDir, home, apps, bin]) await removeDataFolder(folder);
});

async function openApp(firstRunSetup: boolean): Promise<Page> {
  const launched = await launchApp(dataDir, {
    ollama: "http://127.0.0.1:9",
    decisions: "http://127.0.0.1:9",
    firstRunSetup,
    examples: firstRunSetup,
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
  return window;
}

for (const language of ["en", "zh-CN"] as const) {
  const say = (key: Parameters<typeof translate>[1], params = {}) =>
    translate(language, key, params);
  const question =
    language === "en" ? "What does this paper recommend?" : "这篇报告有哪些主要建议？";

  // protects=asking from Home while signed out keeps the question in view across close and reopen, offers Sign in without Try again while signed out, offers Try again once signed in, and sends the request once to an answer in both languages; fails_when=the question disappears, Sign in and Try again show together, Try again is missing after sign-in, or the turn duplicates
  test(`Home, signed out, reopen, sign in, Try again, answer (${language})`, async () => {
    let window = await openApp(true);
    await window.evaluate(
      (chosen) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
          user: { language: chosen },
        }),
      language,
    );
    await window.getByTestId("setup-skip").click();
    await expect(window.getByTestId("setup-panel")).toHaveAttribute("data-step", "ai");
    await window.getByTestId("setup-connect").click();

    await window.getByTestId("sidebar-home").click();
    const homeInput = window.getByTestId("home-ask-input");
    await expect(homeInput).toBeVisible();
    await homeInput.fill(question);
    await homeInput.press("Enter");

    let input = window.getByTestId("note-ask-input");
    await expect(input).toHaveValue(question);
    let line = window.getByTestId("note-ask-problem").first();
    await expect(line).toContainText(say("noteAsk.problem.signed-out", { agent: "Claude Code" }));
    await expect(line.getByTestId("note-ask-sign-in")).toHaveText(say("noteAsk.signIn"));
    await expect(line.getByTestId("note-ask-try-again")).toHaveCount(0);

    // Close and reopen: the Note keeps the question and the signed-out line without looking for them.
    await app?.close();
    app = null;
    window = await openApp(false);
    input = window.getByTestId("note-ask-input");
    await expect(input).toHaveValue(question);
    line = window.getByTestId("note-ask-problem").first();
    await expect(line).toContainText(say("noteAsk.problem.signed-out", { agent: "Claude Code" }));
    const signIn = line.getByTestId("note-ask-sign-in");
    await expect(signIn).toHaveText(say("noteAsk.signIn"));
    await expect(line.getByTestId("note-ask-try-again")).toHaveCount(0);

    // Sign in from the line: once signed in, Try again replaces Sign in.
    await signIn.click();
    await expect(line).toContainText(say("setupPage.ai.install.signIn"));
    installer.behavior.signIn = "signed-in";
    installer.behavior.auth = "signed-in";
    await writeFile(modeFile, "explain");
    await signIn.click();
    await expect(line).toContainText(say("agents.install.signIn.signedIn"));
    await expect(line.getByTestId("note-ask-sign-in")).toHaveCount(0);
    const tryAgain = line.getByTestId("note-ask-try-again");
    await expect(tryAgain).toHaveText(say("noteAsk.tryAgain"));

    await still(window, `home-signed-in-try-again-${language}`);
    if (language === "en") {
      await test.info().attach("home-signed-in-try-again-en.png", {
        body: await window.screenshot(),
        contentType: "image/png",
      });
    }

    // One press of Try again sends the question once, clears the input and lands the answer.
    await tryAgain.click();
    await expect(window.getByTestId("note-ask-problem")).toHaveCount(0);
    await expect(input).toHaveValue("");
    await expect(window.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed");

    // Conversation holds the single sent request and its reply, with no duplicate Not sent row.
    await window.getByTestId("note-ask-handle-toggle").click();
    await expect(window.getByTestId("note-column-turn")).toHaveCount(1);
    await expect(window.getByTestId("note-column-reply")).toBeVisible();
    await expect(window.getByTestId("note-column-reply")).not.toHaveText("");
  });
}

import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { expectDocumentStatus, openDocumentFromAll } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkCard,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  interceptOpenExternal,
  interceptOpenPath,
  launchApp,
  newMind,
  openSettings,
  pointAndClick,
  removeDataFolder,
  runCommandNamed,
  setWindowSize,
  urlsOpened,
} from "./app";
import { type InstallerStandIn, startInstallerStandIn } from "./claudeInstaller";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

test.skip(!SHOW_AGENT_CONNECTION, "Agents are hidden while SHOW_AGENT_CONNECTION is false.");

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const STAND_INS = { ollama: "http://127.0.0.1:9", decisions: "http://127.0.0.1:9" };

async function shot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

async function setLanguage(window: Page, language: "en" | "zh-CN"): Promise<void> {
  await window.evaluate(
    (lang) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: lang },
      }),
    language,
  );
}

async function assertNoHorizontalOverflow(window: Page): Promise<void> {
  const overflow = await window.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

let dataDir: string;
let home: string;
let app: ElectronApplication | null = null;
let standIn: InstallerStandIn | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await standIn?.close();
  standIn = null;
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
});

test("First Run offers one-press Claude Code install in EN and ZH-CN when no command-line AI is present, and hides it when one already is (#3638)", async () => {
  standIn = await startInstallerStandIn();
  const launched = await launchApp(dataDir, {
    ...STAND_INS,
    firstRunSetup: true,
    home,
    claudeInstaller: standIn.origin,
  });
  app = launched.app;
  const { window } = launched;
  await assertNoBuiltInChatModel(window);
  await interceptOpenPath(app);
  await interceptOpenExternal(app);
  await setWindowSize(app, window, 1440, 900);

  await window.getByTestId("setup-skip").click();
  await expect(window.getByTestId("setup-panel")).toHaveAttribute("data-step", "ai");

  // With no AI app found, Claude Code comes first, with the list's one main button (#3791, #5055).
  const offer = window.getByTestId("setup-install-row");
  await expect(offer).toBeVisible();
  await expect(offer).toContainText("Claude Code");
  await expect(offer.getByTestId("setup-install-line")).toContainText(
    "For a paid Claude plan. Downloads from Anthropic.",
  );
  await expect(offer.getByTestId("setup-install-claude-code")).toHaveText("Install");
  await offer.getByTestId("setup-install-details").click();
  await expect(offer.getByTestId("setup-install-disclosure")).toContainText(
    "Downloads and installs Claude Code from Anthropic into your user folder. Your operating system and architecture go to Anthropic for the download.",
  );
  await assertNoHorizontalOverflow(window);
  await shot(window, "first-run-offer-en-1440");

  // Nothing is downloaded before the User presses the button.
  expect(standIn.installCalls).toBe(0);

  // Narrow Chinese viewport.
  await setWindowSize(app, window, 900, 760);
  await setLanguage(window, "zh-CN");
  await expect(offer).toContainText("Claude Code");
  await expect(offer.getByTestId("setup-install-line")).toContainText(
    "适合 Claude 付费套餐。从 Anthropic 下载。",
  );
  await expect(offer.getByTestId("setup-install-claude-code")).toHaveText("安装");
  await expect(offer.getByTestId("setup-install-disclosure")).toContainText(
    "下载时会把你的操作系统和架构发给 Anthropic。",
  );
  await assertNoHorizontalOverflow(window);
  await shot(window, "first-run-offer-zh-900");

  await app.close();
  app = null;

  // When Claude Code is already installed on the machine, the Install offer stays hidden
  // and Claude Code shows its normal Connect button untouched.
  standIn.behavior.binary = "/tmp/fake-claude";
  const installedData = await createDataFolder();
  try {
    const second = await launchApp(installedData, {
      ...STAND_INS,
      firstRunSetup: true,
      home,
      claudeInstaller: standIn.origin,
    });
    app = second.app;
    await second.window.getByTestId("setup-skip").click();
    await expect(second.window.getByTestId("setup-panel")).toHaveAttribute("data-step", "ai");
    await expect(second.window.getByTestId("setup-install-row")).toHaveCount(0);
    const found = second.window.locator('[data-testid="setup-app"][data-value="claude-code"]');
    await expect(found).toBeVisible();
    await expect(found.getByTestId("setup-app-tick")).toBeChecked();
  } finally {
    await app?.close();
    app = null;
    await removeDataFolder(installedData);
  }
});

test("empty states and Settings › AI offer Install Claude Code, Cancel restores the offer cleanly, and Local mode refuses before downloading (#3638)", async () => {
  standIn = await startInstallerStandIn({ install: "hold" });
  const launched = await launchApp(dataDir, {
    ...STAND_INS,
    home,
    claudeInstaller: standIn.origin,
  });
  app = launched.app;
  const { window } = launched;
  await assertNoBuiltInChatModel(window);
  await interceptOpenPath(app);
  await interceptOpenExternal(app);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);

  // Add one Document so Check runs and surfaces the empty-state Checking needs your AI card.
  const docPath = join(home, "North Estuary Report.md");
  await writeFile(
    docPath,
    "# North Estuary Report\n\nSalinity readings stayed stable across all four sampling weeks.\n",
  );
  await window.evaluate(
    (file) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addDocuments([file]),
    docPath,
  );
  await expectDocumentStatus(window, undefined, "ready", {
    timeout: 15_000,
  });

  // Note workspace empty states: no line over the page, the Note's foot line that says what
  // asking needs (#3767), and the Checks panel with its disclosure.
  await newMind(window);
  await expect(window.getByTestId("chat-readiness")).toHaveCount(0);
  const readiness = window.getByTestId("note-ask-no-ai");
  await expect(readiness).toHaveText("Asking needs your AI · Connect your AI");

  await window.getByTestId("mind-editor").click();
  await window.keyboard.type("The northern estuary stations showed stable salinity readings.");
  await checkNote(window);
  const checksProblem = window.getByTestId("checks-problem");
  await expect(checksProblem).toContainText("Checking needs your AI");
  await expect(checksProblem.getByTestId("checks-install-claude-code")).toHaveText(
    "Install Claude Code",
  );
  await expect(checksProblem.getByTestId("checks-connect-ai")).toHaveText("Connect your AI");
  await expect(checksProblem).toContainText(
    "Downloads and installs Claude Code from Anthropic into your user folder.",
  );
  await shot(window, "empty-states-en-1440");

  await setWindowSize(app, window, 900, 760);
  await setLanguage(window, "zh-CN");
  await expect(readiness).toHaveText("提问需要你的 AI · 连接你的 AI");
  await expect(checksProblem).toContainText("核对需要连接你的 AI");
  await assertNoHorizontalOverflow(window);
  await shot(window, "empty-states-zh-900");
  await setLanguage(window, "en");
  await setWindowSize(app, window, 1440, 900);

  // The Checks card hangs from the strip over the Note (#3765): Escape closes it, as a person
  // closes it to reach what lies under it. The Check, which stays the Check while nothing can
  // check, would check again (#3794).
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("check-card")).toHaveCount(0);
  // Connect your AI at the Note's foot opens Settings › AI, where the install offer stands beside
  // its disclosure, and downloads nothing.
  await readiness.getByTestId("note-ask-connect").click();
  await expect(window.getByTestId("settings")).toHaveAttribute("data-page", "ai");
  await expect(window.getByTestId("claude-code-install-offer")).toBeVisible();
  expect(standIn.installCalls).toBe(0);
  await window.keyboard.press("Escape");

  // Pressing Install Claude Code from the Checks card (beside its disclosure) opens Settings › AI
  // and starts installing in one press. The card still says what checking needs, and offers no
  // Check under it while nothing can check (#3756).
  const card = await checkCard(window);
  await expect(checksProblem).toContainText("Checking needs your AI");
  await expect(card.getByRole("button", { name: "Check", exact: true })).toHaveCount(0);
  await checksProblem.getByTestId("checks-install-claude-code").click();
  await expect(window.getByTestId("settings")).toHaveAttribute("data-page", "ai");
  const progress = window.getByTestId("claude-code-install-progress");
  await expect(progress).toBeVisible();
  await expect(progress).toContainText("Installing Claude Code…");
  await expect(progress.getByTestId("claude-code-install-cancel")).toHaveText("Cancel");
  expect(standIn.installCalls).toBe(1);
  await shot(window, "progress-en-1440");

  // Cancel stops the install and returns cleanly to the Settings › AI offer + Jobs row.
  await progress.getByTestId("claude-code-install-cancel").click();
  await expect(window.getByTestId("claude-code-install-offer")).toBeVisible();
  await expect(window.getByTestId("claude-code-install-offer")).toContainText("Claude Code");
  await expect(window.getByTestId("install-claude-code")).toHaveText("Install");
  await expect(window.getByTestId("ai-jobs-install-claude-code")).toHaveText("Install Claude Code");
  await shot(window, "settings-offer-en-1440");

  // Pressing the Jobs row link navigates to the offer beside its disclosure; it never downloads directly.
  await window.getByTestId("ai-jobs-install-claude-code").click();
  await expect(window.getByTestId("install-claude-code")).toBeFocused();
  expect(standIn.installCalls).toBe(1);

  // Local mode refuses before any download request is sent, and its action names both steps.
  await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(true),
  );
  await window.getByTestId("install-claude-code").click();
  const failed = window.getByTestId("claude-code-install-failed");
  await expect(failed).toHaveAttribute("data-reason", "local-mode");
  await expect(failed.getByTestId("claude-code-install-local-mode-off")).toHaveText(
    "Turn it off and install",
  );
  expect(standIn.installCalls).toBe(1);
  await pointAndClick(window, failed.getByTestId("claude-code-install-local-mode-off"));
  await expect(progress).toBeVisible();
  await expect.poll(() => standIn?.installCalls).toBe(2);
  expect(
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getEmbeddingSettings()).localOnly;
    }),
  ).toBe(false);
});

// protects=a file's card with no AI connected offers what the Note's does, installing Claude Code or connecting one, and downloads nothing before the press (#4956); fails_when=only Connect your AI is left, which takes someone with no AI at all to a page they can't use
test("a file's card offers Install Claude Code as a Note's does (#4956)", async () => {
  standIn = await startInstallerStandIn({ install: "hold" });
  const launched = await launchApp(dataDir, {
    ...STAND_INS,
    home,
    claudeInstaller: standIn.origin,
  });
  app = launched.app;
  const { window } = launched;
  await assertNoBuiltInChatModel(window);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  const paths = ["Estuary report", "Tide tables"].map((name) => join(home, `${name}.md`));
  for (const path of paths) {
    await writeFile(path, "# Estuary\n\nSalinity stayed stable across all four weeks.\n");
  }
  await addDocuments(window, paths);
  await openDocumentFromAll(window, "Estuary report");
  await pointAndClick(window, window.getByTestId("file-check").getByTestId("note-check"));
  const problem = window.getByTestId("file-check-problem");
  const install = problem.getByTestId("checks-install-claude-code");
  await expect(install).toHaveText("Install Claude Code");
  await expect(problem.getByTestId("checks-connect-ai")).toHaveText("Connect your AI");
  await expect(problem).toContainText("Downloads and installs Claude Code from Anthropic");
  await shot(window, "file-card-en-1440");
  await setWindowSize(app, window, 900, 760);
  await setLanguage(window, "zh-CN");
  await expect(problem).toContainText("核对需要连接你的 AI");
  await assertNoHorizontalOverflow(window);
  await shot(window, "file-card-zh-900");
  expect(standIn.installCalls).toBe(0);
  await pointAndClick(window, install);
  await expect(window.getByTestId("settings")).toHaveAttribute("data-page", "ai");
  await expect(window.getByTestId("claude-code-install-progress")).toBeVisible();
});

test("failure, retry, browser sign-in handoff, plan without Claude Code, and Connect consent flow (#3638)", async () => {
  standIn = await startInstallerStandIn({ install: "fail-network" });
  const launched = await launchApp(dataDir, {
    ...STAND_INS,
    home,
    claudeInstaller: standIn.origin,
  });
  app = launched.app;
  const { window } = launched;
  await assertNoBuiltInChatModel(window);
  await acceptPlainTextKeys(window);
  await interceptOpenPath(app);
  await interceptOpenExternal(app);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);

  // ⌘K has it too, and only opens its place: nothing is downloaded before the press there.
  await runCommandNamed(window, "settings.installClaudeCode", "agents.install.action");
  await expect(window.getByTestId("settings")).toHaveAttribute("data-page", "ai");
  await expect(window.getByTestId("claude-code-install-offer")).toBeVisible();
  expect(standIn.installCalls).toBe(0);

  // Failure path: plain words, Try again, and Anthropic's setup guide link.
  await window.getByTestId("install-claude-code").click();
  const failed = window.getByTestId("claude-code-install-failed");
  await expect(failed).toHaveAttribute("data-reason", "network");
  await expect(failed).toContainText("Couldn’t install Claude Code");
  await expect(failed.getByTestId("claude-code-install-retry")).toHaveText("Try again");
  await expect(failed.getByTestId("claude-code-install-guide")).toHaveAttribute(
    "href",
    "https://code.claude.com/docs/en/setup",
  );
  await failed.getByTestId("claude-code-install-guide").click();
  await expect
    .poll(async () => (await urlsOpened(launched.app)).at(-1))
    .toBe("https://code.claude.com/docs/en/setup");
  await shot(window, "failed-en-1440");

  await setLanguage(window, "zh-CN");
  await expect(failed).toContainText("无法安装 Claude Code");
  await expect(failed.getByTestId("claude-code-install-retry")).toHaveText("重试");
  await setLanguage(window, "en");

  // Retry succeeds -> browser sign-in handoff reached, and ADR-0022 consent recorded.
  standIn.behavior.install = "succeed";
  await failed.getByTestId("claude-code-install-retry").click();
  const signIn = window.getByTestId("claude-code-install-signin");
  await expect(signIn).toBeVisible();
  await expect(signIn).toContainText("Sign in to Claude Code in your browser");
  await expect(signIn.getByTestId("claude-code-install-check-auth")).toHaveText("I’ve signed in");
  await expect(signIn.getByTestId("claude-code-install-reopen-signin")).toHaveText(
    "Open sign-in again",
  );
  await shot(window, "signin-handoff-en-1440");

  const consentAllowed = await window.evaluate(async () => {
    const flows = await (
      globalThis as unknown as { incarnamind: CoreBridge }
    ).incarnamind.listDataFlows();
    return flows.find((each) => each.flow.id === "agent-install")?.consent === "accepted";
  });
  expect(consentAllowed).toBe(true);

  // The sign-in page opens again for a User who closed it.
  const signIns = standIn.signInCalls;
  await signIn.getByTestId("claude-code-install-reopen-signin").click();
  await expect.poll(() => standIn?.signInCalls).toBe(signIns + 1);

  // Pressing "I've signed in" before sign-in finishes shows the calm "not yet" hint.
  await signIn.getByTestId("claude-code-install-check-auth").click();
  await expect(window.getByTestId("claude-code-install-signin-not-yet")).toBeVisible();

  // Plan without Claude Code shows plain words and both ways on, and no model to set up in
  // IncarnaMind (#3767).
  standIn.behavior.auth = "no-plan";
  await signIn.getByTestId("claude-code-install-check-auth").click();
  const noPlan = window.getByTestId("claude-code-install-no-plan");
  await expect(noPlan).toBeVisible();
  await expect(noPlan).toContainText(
    "Claude Code needs a paid Claude plan, which this account doesn’t have.",
  );
  await expect(noPlan.getByTestId("claude-code-no-plan-model")).toHaveCount(0);
  await expect(noPlan.getByRole("button")).toHaveCount(2);
  await expect(noPlan.getByTestId("claude-code-no-plan-desktop")).toHaveText(
    "Keep asking through your desktop app",
  );
  await expect(noPlan.getByTestId("claude-code-no-plan-try-other")).toHaveText(
    "Try another account",
  );
  await shot(window, "no-plan-en-1440");

  await setLanguage(window, "zh-CN");
  await expect(noPlan).toContainText("Claude Code 需要 Claude 付费套餐，这个账号没有。");
  await expect(noPlan.getByTestId("claude-code-no-plan-model")).toHaveCount(0);
  await setLanguage(window, "en");

  // Try another account -> sign in succeeds -> opens the standard Connect consent card!
  await noPlan.getByTestId("claude-code-no-plan-try-other").click();
  await expect(signIn).toBeVisible();
  standIn.behavior.auth = "signed-in";
  await signIn.getByTestId("claude-code-install-check-auth").click();

  const connectDialog = window.getByTestId("connect-agent-dialog");
  await expect(connectDialog).toBeVisible();
  await expect(connectDialog).toContainText("Claude Code");
  await expect(window.getByTestId("claude-code-install-offer")).toHaveCount(0);
  await shot(window, "connect-consent-en-1440");
});

// protects=once Claude Code is installed, Cancel at its sign-in puts the step away and connects nothing, and an account without a plan can go on with Claude's desktop app instead; fails_when=Cancel leaves the step or connects Claude Code anyway, or the desktop button opens nothing or another app's card
test("Cancel at the sign-in connects nothing, and no plan goes on with the desktop app", async () => {
  for (const language of ["en", "zh-CN"] as const) {
    const plan = language === "zh-CN" ? "no-plan" : "hold";
    standIn = await startInstallerStandIn({ signIn: plan });
    const folder = await createDataFolder();
    try {
      const launched = await launchApp(folder, {
        ...STAND_INS,
        home,
        claudeInstaller: standIn.origin,
      });
      app = launched.app;
      const { window } = launched;
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1024, 760);
      const settings = await openSettings(window, "ai");
      await setLanguage(window, language);
      await pointAndClick(window, settings.getByTestId("install-claude-code"));
      const dialog = window.getByTestId("connect-agent-dialog");
      if (plan === "hold") {
        const signIn = settings.getByTestId("claude-code-install-signin");
        await pointAndClick(window, signIn.getByTestId("claude-code-install-cancel"));
        await expect(signIn).toHaveCount(0);
        await expect(settings.getByTestId("claude-code-install-failed")).toHaveCount(0);
        await expect(dialog).toBeHidden();
      } else {
        const noPlan = settings.getByTestId("claude-code-install-no-plan");
        await pointAndClick(window, noPlan.getByTestId("claude-code-no-plan-desktop"));
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole("heading").first()).toContainText("Claude");
        await expect(dialog.getByRole("heading").first()).not.toContainText("Claude Code");
        await shot(window, "no-plan-desktop-zh-1024");
        await expect(noPlan).toHaveCount(0);
      }
      await expect(settings.getByTestId("agent-pairing")).toHaveCount(0);
    } finally {
      await app?.close();
      app = null;
      await standIn.close();
      standIn = null;
      await removeDataFolder(folder);
    }
  }
});

// protects=on Windows without Git for Windows, installer and sign-in failures say Claude Code needs Git for Windows with its download link and Try again in EN and ZH; fails_when=generic failure words or Anthropic's guide show instead, or Try again doesn't retry
test("missing Git for Windows says so in EN and ZH with the download link and Try again", async () => {
  standIn = await startInstallerStandIn({ install: "fail-git-bash", signIn: "git-bash" });
  const folder = await createDataFolder();
  try {
    const launched = await launchApp(folder, {
      ...STAND_INS,
      home,
      claudeInstaller: standIn.origin,
    });
    app = launched.app;
    const { window } = launched;
    await interceptOpenExternal(app);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1024, 760);
    const settings = await openSettings(window, "ai");

    await pointAndClick(window, settings.getByTestId("install-claude-code"));
    const failed = settings.getByTestId("claude-code-install-failed");
    await expect(failed).toHaveAttribute("data-reason", "git-bash");
    await expect(failed).toContainText(
      "Claude Code needs Git for Windows. Install it, then try again.",
    );
    await expect(failed.getByTestId("claude-code-install-retry")).toHaveText("Try again");
    const link = failed.getByTestId("claude-code-install-git-windows");
    await expect(link).toHaveAttribute("href", "https://git-scm.com/downloads/win");
    await link.click();
    await expect
      .poll(async () => (await urlsOpened(launched.app)).at(-1))
      .toBe("https://git-scm.com/downloads/win");

    await setLanguage(window, "zh-CN");
    await expect(failed).toContainText("Claude Code 需要先安装 Git for Windows。安装后再试一次。");
    await expect(failed.getByTestId("claude-code-install-retry")).toHaveText("重试");
    await setLanguage(window, "en");

    // Install succeeds, sign-in hits git-bash too -> retry replaces the failure via sign-in, then succeeds once Git is installed.
    standIn.behavior.install = "succeed";
    standIn.behavior.signIn = "hold";
    await failed.getByTestId("claude-code-install-retry").click();
    const signIn = settings.getByTestId("claude-code-install-signin");
    await expect(signIn).toBeVisible();
    await expect(failed).toHaveCount(0);

    standIn.behavior.signIn = "git-bash";
    await signIn.getByTestId("claude-code-install-reopen-signin").click();
    await expect(failed).toBeVisible();
    await expect(failed).toHaveAttribute("data-reason", "git-bash");
    await expect(failed).toContainText(
      "Claude Code needs Git for Windows. Install it, then try again.",
    );

    standIn.behavior.signIn = "hold";
    await failed.getByTestId("claude-code-install-retry").click();
    await expect(signIn).toBeVisible();
  } finally {
    await app?.close();
    app = null;
    await standIn.close();
    standIn = null;
    await removeDataFolder(folder);
  }
});

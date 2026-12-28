import { mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { translate } from "../src/shared/i18n";
import { installAgent } from "../tests/helpers/agentInstalls";
import { openAll } from "./all";
import {
  acceptPlainTextKeys,
  capture,
  catchCopies,
  controlReads,
  copied,
  createDataFolder,
  exampleRow,
  frontMind,
  interceptOpenExternal,
  interceptOpenPath,
  launchApp,
  noteCheck,
  pathsOpened,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  urlsOpened,
} from "./app";
import { type InstallerStandIn, startInstallerStandIn } from "./claudeInstaller";
import { chooseMeetings } from "./firstRunSetup";
import { installProgram, programAt } from "./program";

test.skip(!SHOW_AGENT_CONNECTION, "Agents are hidden while SHOW_AGENT_CONNECTION is false.");
/*
 * First run's Your AI step (#3791): the AI apps found on this computer are one list, one tick each,
 * the first of them ticked; one sentence says what connecting lets them read; Connect moves on by
 * itself once every app chosen works, and stays where one still needs the User, its row saying
 * what is left. Finish opens the example, whose foot is the input a Note of the User's own has. The
 * apps are found in the test's own folders, Claude Code's command is a Node script, and the
 * one-press install is a local stand-in, so nothing of this computer's is found, run or opened.
 */

type Language = "en" | "zh-CN";
const LANGUAGES: readonly Language[] = ["en", "zh-CN"];
const STAND_INS = { ollama: "http://127.0.0.1:9", decisions: "http://127.0.0.1:9" };
const EIGHT = [
  "claude-desktop",
  "codex",
  "claude-code",
  "cursor",
  "vscode",
  "opencode",
  "zed",
  "gemini-cli",
] as const;

let dataDir: string;
let home: string;
let apps: string;
let bin: string;
let app: ElectronApplication | null = null;
let installer: InstallerStandIn | null = null;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  apps = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
  await installProgram(programAt(bin, "opencode"), join(__dirname, "fixtures", "fakeOpenCode.mjs"));
  await installProgram(programAt(bin, "codex"), join(__dirname, "fixtures", "fakeCodex.mjs"));
});
test.afterEach(async () => {
  await app?.close();
  app = null;
  await installer?.close();
  installer = null;
  for (const folder of [dataDir, home, apps, bin]) await removeDataFolder(folder);
});

const say = (language: Language, key: Parameters<typeof translate>[1], params = {}) =>
  translate(language, key, params);

const bridge = (window: Page) => ({
  agents: () =>
    window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getAgents(),
    ),
  language: (language: Language) =>
    window.evaluate(
      (chosen) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
          user: { language: chosen },
        }),
      language,
    ),
  launchOf: (pairingId: string) =>
    window.evaluate(
      (id) => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getAgentLaunch(id),
      pairingId,
    ),
});

/** The one-press install's state, as the core holds it. */
const installState = async (window: Page) =>
  (
    await window.evaluate(() =>
      (
        globalThis as unknown as { incarnamind: CoreBridge }
      ).incarnamind.getClaudeCodeInstallState(),
    )
  ).kind;

/** The consents recorded for connecting and installing AI apps: each flow, with the service it names. */
const consented = async (window: Page) =>
  (
    await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDataFlows(),
    )
  )
    .filter(
      (each) =>
        each.consent === "accepted" &&
        ["agents", "hosted-agents", "agent-install"].includes(each.flow.id),
    )
    .map((each) =>
      each.flow.id === "agent-install" ? each.flow.id : `${each.flow.id}:${each.flow.service.name}`,
    )
    .sort();

/** The app on a fresh profile, these apps found on this computer, in `language`. */
async function launch(
  found: readonly string[],
  language: Language,
  options: {
    installer?: InstallerStandIn;
    ownOpenCode?: boolean;
    ownCodex?: boolean;
    commandClients?: readonly string[];
    prepareHome?: () => Promise<void>;
  } = {},
): Promise<Page> {
  for (const id of found) {
    if (id === "claude-code") {
      await installAgent(id, { applications: apps, commands: apps, home }, "command");
      await writeFile(join(home, ".claude.json"), "{}\n");
    } else if (options.commandClients?.includes(id)) {
      await installAgent(id, { applications: apps, commands: apps, home }, "command");
    } else {
      await installAgent(id, { applications: apps, commands: apps, home });
    }
  }
  await options.prepareHome?.();
  const launched = await launchApp(dataDir, {
    ...STAND_INS,
    firstRunSetup: true,
    home,
    agentApps: [apps],
    ownAi: programAt(bin, "claude"),
    ...(options.ownOpenCode && { ownOpenCode: programAt(bin, "opencode") }),
    ...(options.ownCodex && { ownCodex: programAt(bin, "codex") }),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    ...(options.installer && { claudeInstaller: options.installer.origin }),
  });
  app = launched.app;
  // Connecting Claude's app or Cursor opens them: here nothing of this computer's opens.
  await interceptOpenPath(launched.app);
  await interceptOpenExternal(launched.app);
  await setWindowSize(launched.app, launched.window, 1440, 900);
  await acceptPlainTextKeys(launched.window);
  await catchCopies(launched.window);
  await bridge(launched.window).language(language);
  return launched.window;
}

async function atStep(window: Page, step: string): Promise<Locator> {
  const panel = window.getByTestId("setup-panel");
  await expect(panel).toHaveAttribute("data-step", step);
  return panel;
}

/** Choose Meetings so the tests can return to Your AI from the following step. */
async function yourAi(window: Page): Promise<Locator> {
  await chooseMeetings(window);
  return atStep(window, "ai");
}

/** The apps the list shows, in its order. */
const listed = (ai: Locator) =>
  ai
    .getByTestId("setup-app")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-value")));

/** The app the test launched. */
function running(): ElectronApplication {
  if (!app) throw new Error("The app isn't running.");
  return app;
}

/** The main button is on screen without scrolling, at 1440 × 900 and 900 wide. */
async function mainButtonInView(window: Page, button: Locator): Promise<void> {
  for (const width of [1440, 900]) {
    await setWindowSize(running(), window, width, 900);
    await expect(button, `at ${width} px`).toBeInViewport({ ratio: 1 });
    const scrolls = await window
      .getByTestId("first-run-setup")
      .evaluate((page) => page.scrollTop > 0 || page.scrollWidth > page.clientWidth);
    expect(scrolls, `at ${width} px`).toBe(false);
  }
  await setWindowSize(running(), window, 1440, 900);
}

/** What the stand-in for Claude Code does at its next start. */
const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);

for (const language of LANGUAGES) {
  // protects=the first run of a User with Claude Code: one row, ticked, one sentence of consent, Connect moves on by itself, and Finish lands in the example with the Note's own input, where a typed line gets the AI's work into the Note, no window opened; fails_when=all found apps start ticked, the step stays after Connect, Finish lands on Home, the example has no input, or asking there opens another app
  test(`one app found: Claude Code ticked, Connect moves on, Finish opens the example with its input (${language})`, async () => {
    test.setTimeout(180_000);
    const window = await launch(["claude-code"], language);
    const ai = await yourAi(window);
    expect(await listed(ai)).toEqual(["claude-code"]);
    const tick = ai.getByTestId("setup-app-tick");
    await expect(tick).toBeChecked();
    await expect(tick).toBeFocused();
    await expect(ai.getByTestId("setup-consent")).toContainText(
      say(language, "setupPage.ai.consent.one.write", { agent: "Claude Code" }),
    );
    await expect(ai.getByTestId("setup-another-app")).toContainText(
      say(language, "setupPage.ai.another"),
    );
    // Gone from the step: the search, the second list, each app's technical line, and every way to
    // set up a model here, the sorting model's line too (#3767): the step is the AI list only.
    for (const gone of [
      "setup-agents-search",
      "setup-agent",
      "setup-in-app-open",
      "setup-key",
      "setup-sorting-model-open",
    ]) {
      await expect(ai.getByTestId(gone), gone).toHaveCount(0);
    }
    const connect = ai.getByTestId("setup-connect");
    await expect(connect).toHaveText(say(language, "setupPage.ai.connect"));
    await mainButtonInView(window, connect);
    // Details reads top-down in plain words, with technical details folded at the bottom (#3819).
    await ai.getByTestId("setup-consent-details").click();
    await expect(ai.getByTestId("setup-consent-more")).toContainText(
      say(language, "setupPage.ai.details.reads.one", { agent: "Claude Code" }),
    );
    await expect(ai.getByTestId("setup-consent-propose")).toBeChecked();
    await expect(ai.getByTestId("setup-consent-technical")).not.toHaveAttribute("open");
    expect((await bridge(window).agents()).pairings).toEqual([]);

    await connect.click();
    const meetings = await atStep(window, "meetings");
    const [pairing] = (await bridge(window).agents()).pairings;
    expect(pairing).toMatchObject({
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const settings = JSON.parse(await readFile(join(home, ".claude.json"), "utf8"));
    expect(settings.mcpServers.incarnamind).toMatchObject({ type: "stdio" });
    // Notes after a call and help during it work with the User's own AI: no line says otherwise.
    await expect(meetings.getByTestId("setup-meetings-needs-model")).toHaveCount(0);
    await meetings.getByTestId("setup-next").click();
    await expect(window.getByTestId("setup-panel")).toHaveCount(0);

    // The example is in front, its wrong figure marked, the one line above the input, no card.
    const note = frontMind(window);
    await expect(note).toBeVisible();
    await expect(window.getByTestId("example-line")).toBeVisible();
    await expect(window.getByTestId("home")).toBeHidden();
    await expect(note.getByTestId("claim-mark")).toHaveAttribute("data-check", "contradicted", {
      timeout: 30_000,
    });
    await expect(window.getByTestId("example-line")).toContainText(say(language, "examples.line"));
    await expect(window.getByTestId("example-show-mismatch")).toHaveText(
      say(language, "examples.line.credit"),
    );
    await expect(window.getByTestId("example-add-own")).toHaveText(
      say(language, "examples.line.add"),
    );
    await expect(window.getByTestId("first-open-steps")).toHaveCount(0);
    await expect(window.getByTestId("ask-pill")).toHaveCount(0);
    await expect(note).not.toContainText("⌘J");
    const input = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]',
    );
    await expect(input).toBeVisible();

    // A line typed there and Enter: the User's AI reads the example and writes in it, here.
    await nextRun("summary");
    await pointAndClick(window, input);
    await window.keyboard.type(language === "en" ? "Summarize this for me" : "帮我总结一下");
    await window.keyboard.press("Enter");
    await expect(note).toContainText(
      language === "en"
        ? "The 07:40 crossing from Kestrel Bay leaves late"
        : "红隼湾工作日 07:40 的班次大多晚点",
      { timeout: 30_000 },
    );
    expect(await urlsOpened(running())).toEqual([]);
    // That first ask in the example keeps the Check button visible without rearranging the sidebar (#3819).
    await expect(noteCheck(window)).toBeVisible();
    await expect(window.getByTestId("sidebar-all")).toBeVisible();
  });

  // protects=two apps found start with one ticked, and an app that still needs the User keeps the step with its row saying what is left and its one button, Continue held until it is done or the User goes on; fails_when=both start ticked, the main button falls below the window, the step moves on with an app unfinished, or a raw command shows on the row
  test(`two apps found: one ticked, and the one left says what to do (${language})`, async () => {
    test.setTimeout(180_000);
    const window = await launch(["claude-desktop", "claude-code"], language);
    const ai = await yourAi(window);
    expect(await listed(ai)).toEqual(["claude-code", "claude-desktop"]);
    const row = (id: string) => ai.locator(`[data-testid="setup-app"][data-value="${id}"]`);
    await expect(row("claude-code").getByTestId("setup-app-tick")).toBeChecked();
    await expect(row("claude-desktop").getByTestId("setup-app-tick")).not.toBeChecked();
    await mainButtonInView(window, ai.getByTestId("setup-connect"));

    await row("claude-desktop").getByTestId("setup-app-tick").check();
    await expect(ai.getByTestId("setup-consent")).toContainText(
      say(language, "setupPage.ai.consent.many.write", {
        agents: language === "zh-CN" ? "Claude Code 和 Claude" : "Claude Code and Claude",
      }),
    );
    await ai.getByTestId("setup-connect").click();
    // Claude Code works at once; Claude waits for Install in its own window, which opened.
    const done = ai.getByTestId("setup-done");
    const claude = done.locator('[data-testid="setup-done-row"][data-client="claude-desktop"]');
    await expect(claude).toHaveAttribute("data-left", "true");
    await expect(claude).toContainText(
      say(language, "setupPage.ai.row.install", { agent: "Claude" }),
    );
    await expect(
      done.locator('[data-testid="setup-done-row"][data-client="claude-code"]'),
    ).toContainText(say(language, "setupPage.ai.connected"));
    await expect(ai.locator("#setup-title + p")).toHaveText(
      say(language, "setupPage.ai.left.one", { agent: "Claude" }),
    );
    await expect(ai.getByTestId("setup-next")).toBeDisabled();
    const opened = (await pathsOpened(running())).length;
    expect(opened).toBeGreaterThan(0);
    await claude.getByTestId("setup-done-open").click();
    await expect.poll(async () => (await pathsOpened(running())).length).toBe(opened + 1);
    expect((await bridge(window).agents()).pairings.map((each) => each.client).sort()).toEqual([
      "claude-code",
      "claude-desktop",
    ]);
    // The User may go on with it left.
    await ai.getByTestId("setup-skip").click();
    await atStep(window, "meetings");
  });

  // protects=a computer with eight AI apps keeps the step short: three rows, the rest folded into one row that opens in place, the main button in view, Claude Code first and alone ticked, and an app not found reached only through Another app…; fails_when=all eight show or start ticked, the button falls below the window, or an app not found is offered as found
  test(`eight apps found: three shown, the rest one row, one ticked (${language})`, async () => {
    test.setTimeout(180_000);
    const window = await launch(EIGHT, language);
    const ai = await yourAi(window);
    expect(await listed(ai)).toEqual(["claude-code", "codex", "claude-desktop"]);
    await expect(ai.locator('[data-testid="setup-app-tick"]:checked')).toHaveCount(1);
    await expect(
      ai.locator(
        '[data-testid="setup-app"][data-value="claude-code"] [data-testid="setup-app-tick"]',
      ),
    ).toBeChecked();
    const more = ai.getByTestId("setup-apps-more");
    await expect(more).toHaveText(`+5${say(language, "setupPage.ai.moreFound", { count: 5 })}`);
    await mainButtonInView(window, ai.getByTestId("setup-connect"));
    await more.click();
    expect((await listed(ai)).sort()).toEqual([...EIGHT].sort());
    await expect(ai.locator('[data-testid="setup-app-tick"]:checked')).toHaveCount(1);

    // Another app… lists the apps not found here, and Other agent, none of the eight.
    await ai.getByTestId("setup-another-app").click();
    const another = window.getByTestId("setup-another");
    await expect(another).toBeVisible();
    const offered = await another
      .getByTestId("setup-another-app")
      .evaluateAll((rows) => rows.map((each) => each.getAttribute("data-value")));
    expect(offered).toContain("other");
    expect(offered).not.toContain("custom-acp");
    for (const id of EIGHT) expect(offered).not.toContain(id);
    await window.keyboard.press("Escape");
    await expect(ai.getByTestId("setup-apps")).toBeVisible();
  });

  // protects=with no AI app found, the step offers Claude Code's install, ChatGPT's app (#5055) and Another app…, downloads nothing unasked, and Set up later still ends in the example, where the input's place says to connect an AI, as Home does; fails_when=an app not on this computer shows as found, the install starts unasked, Set up later lands on Home, or the example offers a model in IncarnaMind
  test(`none found, then Set up later: the example says to connect an AI (${language})`, async () => {
    test.setTimeout(180_000);
    installer = await startInstallerStandIn({ install: "hold" });
    const window = await launch([], language, { installer });
    await (await atStep(window, "work")).getByTestId("setup-skip").click();
    const ai = await atStep(window, "ai");
    await expect(ai.locator("#setup-title + p")).toHaveText(
      say(language, "setupPage.ai.lead.none"),
    );
    expect(await listed(ai)).toEqual([]);
    const offer = ai.getByTestId("setup-install-row");
    await expect(offer.getByTestId("setup-install-line")).toContainText(
      say(language, "setupPage.ai.install.line"),
    );
    await expect(offer.getByTestId("setup-install-claude-code")).toHaveText(
      say(language, "setupPage.ai.install"),
    );
    await offer.getByTestId("setup-install-details").click();
    const disclosure = offer.getByTestId("setup-install-disclosure");
    await expect(disclosure).toContainText(say(language, "agents.install.disclosure"));
    await expect(disclosure).toContainText(say(language, "setupPage.ai.install.sends"));
    await expect(ai.getByTestId("setup-another-app")).toBeVisible();
    await expect(ai.getByTestId("setup-connect")).toHaveCount(0);
    expect(installer.installCalls).toBe(0);

    await ai.getByTestId("setup-skip").click();
    await expect(window.getByTestId("setup-panel")).toHaveCount(0);
    expect(installer.installCalls).toBe(0);
    const note = frontMind(window);
    await expect(note).toBeVisible();
    const noAi = window.getByTestId("note-ask-no-ai");
    await expect(noAi).toContainText(say(language, "noteAsk.connectToAsk"));
    await expect(window.getByTestId("note-ask-input")).toHaveCount(0);
    await expect(window.getByTestId("ask-pill")).toHaveCount(0);
    await expect(window.getByTestId("example-line")).toBeVisible();

    // Home: under the ways to start, the line that asking needs the User's AI, with Connect your
    // AI, and no input (#3767).
    await pointAndClick(window, window.getByTestId("sidebar-home"));
    const home = window.getByTestId("home-ask");
    await expect(home.getByTestId("home-ask-no-ai")).toContainText(say(language, "noteAsk.noAi"));
    await expect(home.getByTestId("home-ask-connect")).toHaveText(
      say(language, "agents.install.connectYourAi"),
    );
    await expect(home.getByTestId("home-ask-input")).toHaveCount(0);
    await expect(home.getByTestId("home-add-files")).toBeVisible();
    await expect(home.getByTestId("home-link-folder")).toBeVisible();
    await expect(home.getByTestId("home-new-mind")).toBeVisible();

    // Its button opens Settings › AI, where the AI is connected.
    await openAll(window);
    await pointAndClick(window, exampleRow(window).first());
    await window.getByTestId("note-ask-connect").click();
    await expect(window.getByTestId("settings")).toHaveAttribute("data-page", "ai");
  });

  // protects=a User with only the Claude app is told on its row that Connect installs Claude Code too, and the same press installs it and connects it once signed in, with nothing installed before the press and nothing in Local mode; fails_when=the row says nothing first, the install starts unasked or in Local mode, or Claude Code isn't connected after its sign-in
  test(`only the Claude app found: Connect also installs Claude Code (${language})`, async () => {
    test.setTimeout(180_000);
    installer = await startInstallerStandIn({ signIn: "signed-in", auth: "signed-in" });
    const window = await launch(["claude-desktop"], language, { installer });
    const ai = await yourAi(window);
    expect(await listed(ai)).toEqual(["claude-desktop"]);
    const row = ai.locator('[data-testid="setup-app"][data-value="claude-desktop"]');
    await expect(row.getByTestId("setup-app-tick")).toBeChecked();
    await expect(row.getByTestId("setup-app-installs")).toHaveText(
      say(language, "setupPage.ai.alsoInstalls"),
    );
    // In Local mode nothing installs, and the row says nothing of it.
    const localOnly = (on: boolean) =>
      window.evaluate(
        (value) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(value),
        on,
      );
    await localOnly(true);
    await expect(row.getByTestId("setup-app-installs")).toHaveCount(0);
    await localOnly(false);
    await expect(row.getByTestId("setup-app-installs")).toBeVisible();
    expect(installer.installCalls).toBe(0);

    // Before the press, the consent covers Claude Code too, as its own connect sheet does: what
    // IncarnaMind starts it for in the background, what goes into its settings file and where its
    // Skill goes, and what its download sends to Anthropic.
    await ai.getByTestId("setup-consent-details").click();
    const more = ai.getByTestId("setup-consent-more");
    await expect(more.getByTestId("setup-consent-background")).toContainText(
      say(language, "agents.connect.background", { agent: "Claude Code" }),
    );
    const install = more.getByTestId("setup-consent-install");
    await expect(install).toContainText(say(language, "agents.install.disclosure"));
    await expect(install).toContainText(say(language, "setupPage.ai.install.sends"));
    const claudeCodeSettings = more.locator(
      '[data-testid="setup-consent-app"][data-client="claude-code"]',
    );
    const technical = more.getByTestId("setup-consent-technical");
    await expect(technical).not.toHaveAttribute("open");
    await technical.locator(":scope > summary").click();
    await expect(claudeCodeSettings.getByTestId("setup-consent-change")).toBeVisible();
    await expect(claudeCodeSettings.getByTestId("setup-consent-skill")).toBeVisible();
    expect(await consented(window)).toEqual([]);

    await ai.getByTestId("setup-connect").click();
    await expect.poll(() => installer?.installCalls).toBe(1);
    const done = ai.getByTestId("setup-done");
    await expect(
      done.locator('[data-testid="setup-done-row"][data-client="claude-code"]'),
    ).toContainText(say(language, "setupPage.ai.connected"), { timeout: 30_000 });
    await expect(
      done.locator('[data-testid="setup-done-row"][data-client="claude-desktop"]'),
    ).toContainText(say(language, "setupPage.ai.row.install", { agent: "Claude" }));
    await expect
      .poll(async () => (await bridge(window).agents()).pairings.map((each) => each.client).sort())
      .toEqual(["claude-code", "claude-desktop"]);
    // What the one press recorded is what the screen said before it, and nothing more.
    expect(await consented(window)).toEqual([
      "agent-install",
      "agents:Claude",
      "agents:Claude Code",
      "hosted-agents:Claude Code",
    ]);
  });

  // protects=a User whose Anthropic plan has no Claude Code is told so on Claude Code's row, and the step waits for them; fails_when=the row says nothing of the plan, or the step moves on by itself
  test(`only the Claude app found, a plan without Claude Code: its row says so (${language})`, async () => {
    test.setTimeout(180_000);
    installer = await startInstallerStandIn({ signIn: "no-plan", auth: "signed-out" });
    const window = await launch(["claude-desktop"], language, { installer });
    const ai = await yourAi(window);
    await ai.getByTestId("setup-connect").click();
    const claudeCode = ai.locator('[data-testid="setup-done-row"][data-client="claude-code"]');
    await expect(claudeCode).toHaveAttribute("data-state", "no-plan", { timeout: 30_000 });
    await expect(claudeCode).toContainText(say(language, "agents.install.failed.noPlan"));
    await expect(ai).toHaveAttribute("data-step", "ai");
    expect((await bridge(window).agents()).pairings.map((each) => each.client)).toEqual([
      "claude-desktop",
    ]);

    // Another account opens the sign-in again, and its plan has Claude Code.
    installer.behavior.signIn = "signed-in";
    installer.behavior.auth = "signed-in";
    await setWindowSize(running(), window, 1024, 700);
    await capture(window, `no-plan-${language}`);
    await pointAndClick(window, claudeCode.getByTestId("setup-install-other-account"));
    await expect.poll(() => installer?.signInCalls).toBe(2);
    await expect(claudeCode).toContainText(say(language, "setupPage.ai.connected"), {
      timeout: 30_000,
    });
    expect((await bridge(window).agents()).pairings.map((each) => each.client).sort()).toEqual([
      "claude-code",
      "claude-desktop",
    ]);
  });

  // protects=choosing OpenCode when found enables Continue, states in one short line each that a Note's conversation is ready now and what pasting the line adds, keeps Continue on after Back, and opens the example with its input (#3968); fails_when=Continue stays disabled for found OpenCode, Set up later stays beside an enabled Continue, either line is missing, or Back re-disables Continue
  test(`OpenCode found: Continue turns on with ready-now and optional-window lines, advances cleanly (${language})`, async () => {
    test.setTimeout(180_000);
    const window = await launch(["opencode"], language, { ownOpenCode: true });
    const ai = await yourAi(window);
    expect(await listed(ai)).toEqual(["opencode"]);
    await expect(ai.getByTestId("setup-app-tick")).toBeChecked();
    await ai.getByTestId("setup-connect").click();

    const done = ai.getByTestId("setup-done");
    await expect(done).toBeVisible();
    await expect(ai.locator("#setup-title + p")).toHaveText(
      say(language, "setupPage.ai.ready.one"),
    );
    const row = done.locator('[data-testid="setup-done-row"][data-client="opencode"]');
    await expect(row).toHaveAttribute("data-optional", "true");
    await expect(row).not.toHaveAttribute("data-left", "true");
    await expect(row.getByTestId("setup-done-ready")).toHaveText(
      say(language, "setupPage.ai.row.noteReady"),
    );
    await expect(row.getByTestId("setup-done-optional")).toHaveText(
      say(language, "setupPage.ai.row.commandOptional", { agent: "OpenCode" }),
    );
    const copy = row.getByTestId("setup-done-copy");
    await pointAndClick(window, copy);
    await expect(copy).toHaveText(say(language, "agents.pairing.copied"));
    expect(await copied(window)).toContain("incarnamind");
    await expect(row.getByTestId("setup-done-details")).toBeVisible();

    const next = ai.getByTestId("setup-next");
    await expect(next).toBeEnabled();
    await expect(ai.getByTestId("setup-skip")).toHaveCount(0);
    await mainButtonInView(window, next);

    await next.click();
    const meetings = await atStep(window, "meetings");
    await meetings.getByTestId("setup-back").click();

    const again = await atStep(window, "ai");
    const opencodeRow = again.locator('[data-testid="setup-app"][data-value="opencode"]');
    await expect(opencodeRow.getByTestId("setup-app-connected")).toBeVisible();
    await expect(opencodeRow.getByTestId("setup-app-waiting")).toHaveCount(0);
    await expect(again.getByTestId("setup-next")).toBeEnabled();

    await again.getByTestId("setup-next").click();
    await (await atStep(window, "meetings")).getByTestId("setup-next").click();
    await expect(window.getByTestId("setup-panel")).toHaveCount(0);
    await expect(frontMind(window)).toBeVisible();
    await expect(
      window.locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]'),
    ).toBeVisible();
  });

  // protects=when OpenCode isn't installed, the step says so with how to get it, keeps Continue off if connected uninstalled, and lets the User go on with another choice or Set up later (#3968); fails_when=uninstalled OpenCode says nothing about installing it, enables Continue, or blocks Set up later / switching to another app
  test(`OpenCode not installed: says how to get it and lets User continue with another choice or Set up later (${language})`, async () => {
    test.setTimeout(180_000);
    const window = await launch(["claude-code"], language);
    const ai = await yourAi(window);
    await ai.getByTestId("setup-another-app").click();
    await window.locator('[data-testid="setup-another-app"][data-value="opencode"]').click();

    const notice = window.getByTestId("setup-not-installed");
    await expect(notice).toHaveText(
      say(language, "setupPage.ai.notInstalled", { agent: "OpenCode", site: "opencode.ai" }),
    );
    await setWindowSize(running(), window, 1024, 700);
    await capture(window, `opencode-not-installed-${language}`);
    await pointAndClick(window, notice.getByTestId("setup-not-installed-link"));
    await expect.poll(() => urlsOpened(running())).toEqual(["https://opencode.ai/docs/"]);

    // The way back leads to the other apps, then to those found, with nothing connected.
    const crumb = window.getByTestId("setup-crumb");
    await expect(crumb).toHaveText(say(language, "setupPage.ai.another.title"));
    await pointAndClick(window, crumb);
    await expect(window.getByTestId("setup-another")).toBeVisible();
    await expect(crumb).toHaveText(say(language, "setupPage.ai.title"));
    await pointAndClick(window, crumb);
    await expect(
      window.locator('[data-testid="setup-app"][data-value="claude-code"]'),
    ).toBeVisible();
    expect((await bridge(window).agents()).pairings).toEqual([]);
    await ai.getByTestId("setup-another-app").click();
    await window.locator('[data-testid="setup-another-app"][data-value="opencode"]').click();

    // Connecting uninstalled OpenCode keeps Continue off and repeats how to get it; Undo switches back to Claude Code.
    await window.getByTestId("setup-another-allow").click();
    const row = window.locator('[data-testid="setup-done-row"][data-client="opencode"]');
    await expect(row.getByTestId("setup-done-not-installed")).toHaveText(
      say(language, "setupPage.ai.notInstalled", { agent: "OpenCode", site: "opencode.ai" }),
    );
    await pointAndClick(window, row.getByTestId("setup-done-install-link"));
    await expect
      .poll(() => urlsOpened(running()))
      .toEqual(["https://opencode.ai/docs/", "https://opencode.ai/docs/"]);
    // What Copy copies is what OpenCode needs to reach IncarnaMind.
    const copy = row.getByTestId("setup-done-copy");
    await expect(copy).toHaveText(say(language, "agents.pairing.copy"));
    await pointAndClick(window, copy);
    await expect(copy).toHaveText(say(language, "agents.pairing.copied"));
    expect(await copied(window)).toContain("incarnamind");
    await capture(window, `opencode-copied-${language}`);
    await expect(window.getByTestId("setup-next")).toBeDisabled();
    await expect(window.getByTestId("setup-skip")).toBeVisible();

    await window.getByTestId("setup-undo").click();
    await expect(
      window.locator('[data-testid="setup-app"][data-value="claude-code"]'),
    ).toBeVisible();
    await window.getByTestId("setup-connect").click();
    await atStep(window, "meetings");

    // Back -> Another app… -> OpenCode -> Set up later also advances cleanly.
    await window.getByTestId("setup-back").click();
    await atStep(window, "ai");
    await window.getByTestId("setup-another-app").click();
    await window.locator('[data-testid="setup-another-app"][data-value="opencode"]').click();
    await window.getByTestId("setup-skip").click();
    await atStep(window, "meetings");
  });
}

// protects=Set up later while Claude Code downloads stops the download, and nothing connects it after the User has left the step; fails_when=the install goes on, a browser sign-in opens later out of context, or Claude Code is connected after the User left
test("only the Claude app found, Set up later while Claude Code downloads: it stops, and nothing connects after", async () => {
  test.setTimeout(180_000);
  installer = await startInstallerStandIn({
    install: "hold",
    signIn: "signed-in",
    auth: "signed-in",
  });
  const window = await launch(["claude-desktop"], "en", { installer });
  const ai = await yourAi(window);
  await ai.getByTestId("setup-connect").click();
  const claudeCode = ai.locator('[data-testid="setup-done-row"][data-client="claude-code"]');
  await expect(claudeCode).toHaveAttribute("data-state", "installing");
  await expect.poll(() => installer?.installCalls).toBe(1);

  await ai.getByTestId("setup-skip").click();
  await atStep(window, "meetings");
  await expect.poll(() => installState(window)).toBe("idle");
  installer.releaseInstall("succeed");
  await expect.poll(() => installState(window)).toBe("idle");
  expect(installer.signInCalls).toBe(0);
  expect((await bridge(window).agents()).pairings.map((each) => each.client)).toEqual([
    "claude-desktop",
  ]);
});

// protects=with no AI app found, once Install has put Claude Code here and its sign-in waits, its row stays with the sign-in's words and button, and Claude Code isn't offered as found meanwhile; fails_when=the row goes once the download lands, taking the way to finish the sign-in or cancel it with it
test("none found, Install: while the sign-in waits, Claude Code's row stays with its button", async () => {
  test.setTimeout(180_000);
  installer = await startInstallerStandIn({ signIn: "hold" });
  const window = await launch([], "en", { installer });
  const ai = await yourAi(window);
  const offer = ai.getByTestId("setup-install-row");
  await offer.getByTestId("setup-install-claude-code").click();
  await expect(offer).toHaveAttribute("data-state", "awaiting-sign-in", { timeout: 30_000 });
  // Downloaded, Claude Code is on this computer now, which the window reads again.
  await expect
    .poll(() =>
      window.evaluate(
        async () =>
          (
            await (
              globalThis as unknown as { incarnamind: CoreBridge }
            ).incarnamind.getClaudeCodeInstallAvailability()
          ).installed,
      ),
    )
    .toBe(true);
  // The window reads it again as the sign-in starts: the row has to outlast that read.
  await window.waitForTimeout(1_000);
  await expect(offer.getByTestId("setup-install-signed-in")).toBeVisible();
  expect(await listed(ai)).toEqual([]);

  // Pressed too early it says so and keeps both ways on; pressed once signed in it goes on.
  await pointAndClick(window, offer.getByTestId("setup-install-signed-in"));
  await expect(offer.getByTestId("setup-install-line")).toHaveText(
    say("en", "setupPage.ai.install.notYet"),
  );
  await setWindowSize(running(), window, 1024, 700);
  await capture(window, "sign-in-not-yet-en");
  installer.behavior.auth = "signed-in";
  await pointAndClick(window, offer.getByTestId("setup-install-signed-in"));
  await expect.poll(() => installState(window)).toBe("signed-in");
  await expect.poll(() => listed(ai)).toEqual(["claude-code"]);
});

// protects=Undo after Claude Code installed but before its sign-in takes back the connections, stops the waiting sign-in, and says in one line that Claude Code stays installed; fails_when=the sign-in keeps waiting, the Claude app stays connected, or the step says nothing of the install it leaves
test("only the Claude app found, Undo while the sign-in waits: Claude Code stays installed, and the step says so", async () => {
  test.setTimeout(180_000);
  installer = await startInstallerStandIn({ signIn: "hold" });
  const window = await launch(["claude-desktop"], "en", { installer });
  const ai = await yourAi(window);
  await ai.getByTestId("setup-connect").click();
  const claudeCode = ai.locator('[data-testid="setup-done-row"][data-client="claude-code"]');
  await expect(claudeCode).toHaveAttribute("data-state", "awaiting-sign-in", { timeout: 30_000 });

  await ai.getByTestId("setup-undo").click();
  await expect(ai.getByTestId("setup-install-kept")).toHaveText(
    say("en", "setupPage.ai.install.kept"),
  );
  await expect.poll(() => installState(window)).toBe("idle");
  expect((await bridge(window).agents()).pairings).toEqual([]);
  // Installed, Claude Code is found now, and is the app the list offers first.
  await expect.poll(() => listed(ai)).toEqual(["claude-code", "claude-desktop"]);
});

for (const language of LANGUAGES) {
  // protects=a download that fails says why on Claude Code's row, and Try again downloads it again and goes on to the sign-in; fails_when=the row says nothing, or the press downloads nothing
  test(`none found, a download that fails: Try again goes on (${language})`, async () => {
    test.setTimeout(180_000);
    installer = await startInstallerStandIn({ install: "fail-network", signIn: "hold" });
    const window = await launch([], language, { installer });
    await setWindowSize(running(), window, 1024, 700);
    const ai = await yourAi(window);
    const offer = ai.getByTestId("setup-install-row");
    await offer.getByTestId("setup-install-claude-code").click();
    await expect(offer).toHaveAttribute("data-state", "failed", { timeout: 30_000 });
    await expect(offer.getByTestId("setup-install-line")).toHaveText(
      say(language, "agents.install.failed.blocked"),
    );
    await capture(window, `download-failed-${language}`);
    installer.behavior.install = "succeed";
    await pointAndClick(window, offer.getByTestId("setup-install-retry"));
    await expect(offer).toHaveAttribute("data-state", "awaiting-sign-in", { timeout: 30_000 });
    expect(installer.installCalls).toBe(2);
  });

  // protects=on first run when Git for Windows is missing, Claude Code's row names Git for Windows with its download link and Try again; fails_when=the link is missing or generic failure words appear
  test(`none found, missing Git for Windows shows link and Try again (${language})`, async () => {
    test.setTimeout(180_000);
    installer = await startInstallerStandIn({ install: "fail-git-bash", signIn: "hold" });
    const window = await launch([], language, { installer });
    await setWindowSize(running(), window, 1024, 700);
    const ai = await yourAi(window);
    const offer = ai.getByTestId("setup-install-row");
    await offer.getByTestId("setup-install-claude-code").click();
    await expect(offer).toHaveAttribute("data-state", "failed", { timeout: 30_000 });
    await expect(offer.getByTestId("setup-install-line")).toHaveText(
      say(language, "agents.install.failed.gitBash"),
    );
    await expect(offer.getByTestId("setup-install-git-windows")).toHaveAttribute(
      "href",
      "https://git-scm.com/downloads/win",
    );
    installer.behavior.install = "succeed";
    await pointAndClick(window, offer.getByTestId("setup-install-retry"));
    await expect(offer).toHaveAttribute("data-state", "awaiting-sign-in", { timeout: 30_000 });
    expect(installer.installCalls).toBe(2);
  });
}

// protects=a Cancelled install and a connect that fails after the sign-in each leave words and one button on Claude Code's row, never "Installing…" for ever, and back on the step the connected Claude app no longer says Connect installs anything; fails_when=the row stays "Installing…" with no button, the failure is a toast only with no retry, or the connected row still says it also installs Claude Code
test("only the Claude app found: Cancel and a failed connect each leave words and a button on Claude Code's row", async () => {
  test.setTimeout(180_000);
  installer = await startInstallerStandIn({
    install: "hold",
    signIn: "signed-in",
    auth: "signed-in",
  });
  const window = await launch(["claude-desktop"], "en", { installer });
  const ai = await yourAi(window);
  await ai.getByTestId("setup-connect").click();
  const claudeCode = ai.locator('[data-testid="setup-done-row"][data-client="claude-code"]');
  await expect(claudeCode).toHaveAttribute("data-state", "installing");

  await claudeCode.getByTestId("setup-install-cancel").click();
  await expect(claudeCode).toHaveAttribute("data-state", "stopped");
  await expect(claudeCode.getByTestId("setup-install-line")).toContainText(
    say("en", "setupPage.ai.install.stopped"),
  );
  await claudeCode.getByTestId("setup-install-details").click();
  await expect(claudeCode.getByTestId("setup-install-disclosure")).toContainText(
    say("en", "agents.install.disclosure"),
  );

  // Installed again, its connect after the sign-in fails once: said on its row, with Try again.
  installer.behavior.install = "succeed";
  await controlReads(running(), "core:setUpAgent", { failNext: 1 });
  await claudeCode.getByTestId("setup-install-again").click();
  const failed = ai.locator('[data-testid="setup-done-row"][data-client="claude-code"]');
  await expect(failed.getByTestId("setup-done-retry")).toBeVisible({ timeout: 30_000 });
  await expect(ai.getByTestId("setup-next")).toBeDisabled();
  await failed.getByTestId("setup-done-retry").click();
  await expect(failed).toContainText(say("en", "setupPage.ai.connected"));
  expect((await bridge(window).agents()).pairings.map((each) => each.client).sort()).toEqual([
    "claude-code",
    "claude-desktop",
  ]);
});

// protects=after Claude Code's install was cancelled, the connected Claude app's row says Connected with Undo and no longer that Connect installs Claude Code, and Continue goes on; fails_when=the connected row still says it also installs Claude Code
test("only the Claude app found, back on the step after a Cancel: the connected row says only Connected", async () => {
  test.setTimeout(180_000);
  installer = await startInstallerStandIn({ install: "hold" });
  const window = await launch(["claude-desktop"], "en", { installer });
  const ai = await yourAi(window);
  await ai.getByTestId("setup-connect").click();
  const claudeCode = ai.locator('[data-testid="setup-done-row"][data-client="claude-code"]');
  await expect(claudeCode).toHaveAttribute("data-state", "installing");
  await claudeCode.getByTestId("setup-install-cancel").click();
  await expect(claudeCode).toHaveAttribute("data-state", "stopped");
  await ai.getByTestId("setup-skip").click();
  await (await atStep(window, "meetings")).getByTestId("setup-back").click();

  const again = await atStep(window, "ai");
  const claude = again.locator('[data-testid="setup-app"][data-value="claude-desktop"]');
  // Install wasn't clicked in Claude yet, so the row never reads Connected (#3819).
  await expect(claude.getByTestId("setup-app-connected")).toHaveCount(0);
  await expect(claude.getByTestId("setup-app-waiting")).toHaveText(
    say("en", "setupPage.ai.row.install", { agent: "Claude" }),
  );
  // Open hands the Claude app what it asks to install again.
  const handed = (await pathsOpened(running())).length;
  await pointAndClick(window, claude.getByTestId("setup-app-open"));
  await expect.poll(async () => (await pathsOpened(running())).length).toBe(handed + 1);
  const opened = await pathsOpened(running());
  expect(opened.at(-1)).toBe(opened.at(-2));
  await expect(claude.getByTestId("setup-app-installs")).toHaveCount(0);
  await expect(again.getByTestId("setup-consent")).toHaveCount(0);
  await expect(again.getByTestId("setup-next")).toBeDisabled();
  await claude.getByTestId("setup-app-undo").click();
  await expect(claude.getByTestId("setup-app-tick")).toBeVisible();
  expect((await bridge(window).agents()).pairings).toEqual([]);
});

// protects=Back pressed while Connect still runs keeps what already connected, shown as Connected with Undo on return, and starts no app it hadn't started on; while it runs, its consent stays and its button stays a disabled Connect; fails_when=the second app is connected after the User left, the consent vanishes, or the button turns into an enabled Continue mid-press
test("Back while Connect runs: what connected stays, with Undo, and what hadn't started doesn't", async () => {
  test.setTimeout(180_000);
  const window = await launch(["claude-code", "codex"], "en");
  const ai = await yourAi(window);
  await ai
    .locator('[data-testid="setup-app"][data-value="codex"] [data-testid="setup-app-tick"]')
    .check();
  await controlReads(running(), "core:setUpAgent", { hold: 1, after: true });
  await ai.getByTestId("setup-connect").click();
  await expect.poll(() => controlReads(running(), "core:setUpAgent", {})).toBe(1);
  await expect(ai.getByTestId("setup-consent")).toContainText(
    say("en", "setupPage.ai.consent.many.write", {
      agents: "Claude Code and ChatGPT",
    }),
  );
  await expect(ai.getByTestId("setup-connect")).toBeDisabled();
  await expect(ai.getByTestId("setup-next")).toHaveCount(0);

  await ai.getByTestId("setup-back").click();
  await atStep(window, "work");
  await controlReads(running(), "core:setUpAgent", { settle: "resolve" });
  await expect
    .poll(async () => (await bridge(window).agents()).pairings.map((each) => each.client))
    .toEqual(["claude-code"]);

  const again = await yourAi(window);
  const claudeCode = again.locator('[data-testid="setup-app"][data-value="claude-code"]');
  await expect(claudeCode.getByTestId("setup-app-connected")).toBeVisible();
  await expect(claudeCode.getByTestId("setup-app-undo")).toBeVisible();
  await expect(
    again.locator('[data-testid="setup-app"][data-value="codex"] [data-testid="setup-app-tick"]'),
  ).toBeVisible();
  expect((await bridge(window).agents()).pairings.map((each) => each.client)).toEqual([
    "claude-code",
  ]);
});

// protects=a step whose connections can't be read says so in plain words, with Try again, instead of an empty panel; fails_when=the step is empty with only a passing notice, or Try again doesn't bring the list
test("connections that can't be read: the step says so, with Try again", async () => {
  test.setTimeout(180_000);
  const window = await launch(["claude-code"], "en");
  await atStep(window, "work");
  await controlReads(running(), "core:getAgents", { failing: true });
  await window.getByTestId("setup-skip").click();
  const ai = await atStep(window, "ai");
  const problem = ai.getByTestId("setup-connections-problem");
  await expect(problem).toContainText(say("en", "setupPage.ai.connections.failed"));
  await expect(ai.getByTestId("setup-apps")).toHaveCount(0);
  await controlReads(running(), "core:getAgents", { failing: false });
  await problem.getByTestId("setup-connections-problem-retry").click();
  await expect(ai.getByTestId("setup-apps")).toBeVisible();
  expect(await listed(ai)).toEqual(["claude-code"]);
});

// protects=connecting an app again never widens what it may read or write unasked: the sheet for an app already connected starts from the connection's own Folders and its may-propose setting; fails_when=the sheet starts from all of the User's Documents or with changes allowed
test("the sheet for an app already connected starts from what its connection allows", async () => {
  test.setTimeout(180_000);
  const window = await launch([], "en");
  const folderId = await window.evaluate(async () => {
    const made = await (
      globalThis as unknown as { incarnamind: CoreBridge }
    ).incarnamind.createLibraryGroup({
      name: "Kestrel Bay",
      description: "",
    });
    return made.id;
  });
  const ai = await yourAi(window);
  const sheetFor = async (id: string) => {
    await ai.getByTestId("setup-another-app").click();
    await window.locator(`[data-testid="setup-another-app"][data-value="${id}"]`).click();
    return window.getByTestId("setup-another-connect");
  };
  let sheet = await sheetFor("cursor");
  await sheet.getByTestId("agent-share-folders").check();
  await sheet.locator(`[data-testid="agent-folder"][data-folder="${folderId}"]`).check();
  await sheet.getByTestId("agent-propose").uncheck();
  await sheet.getByTestId("setup-another-allow").click();
  await expect(window.getByTestId("setup-done")).toBeVisible();
  const [cursor] = (await bridge(window).agents()).pairings;
  expect(cursor).toMatchObject({ client: "cursor", folderIds: [folderId], propose: false });

  await window.getByTestId("setup-skip").click();
  await (await atStep(window, "meetings")).getByTestId("setup-back").click();
  await atStep(window, "ai");
  sheet = await sheetFor("cursor");
  await expect(sheet.getByTestId("agent-share-folders")).toBeChecked();
  await expect(
    sheet.locator(`[data-testid="agent-folder"][data-folder="${folderId}"]`),
  ).toBeChecked();
  await expect(sheet.getByTestId("agent-propose")).not.toBeChecked();
});

// protects=the same app allowed again in the step, after Back, keeps its one connection: one row under its own name, one entry in its settings file, and the key the app was given still works; fails_when=a second connection appears ("Claude Code 2"), the file holds another key, or the app's first key stops working
test("the same app allowed again after Back keeps its one connection", async () => {
  test.setTimeout(180_000);
  const window = await launch([], "en");
  const ai = await yourAi(window);
  // Claude Code, not found here, is reached through Another app….
  const allowClaudeCode = async () => {
    await ai.getByTestId("setup-another-app").click();
    await window.locator('[data-testid="setup-another-app"][data-value="claude-code"]').click();
    await window.getByTestId("setup-another-connect").getByTestId("setup-another-allow").click();
    await atStep(window, "meetings");
  };
  await allowClaudeCode();
  const [first] = (await bridge(window).agents()).pairings;
  if (!first) throw new Error("Claude Code wasn't connected.");
  const given = await bridge(window).launchOf(first.id);

  await (await atStep(window, "meetings")).getByTestId("setup-back").click();
  await atStep(window, "ai");
  await allowClaudeCode();

  const pairings = (await bridge(window).agents()).pairings;
  expect(pairings.map((each) => [each.id, each.name])).toEqual([[first.id, "Claude Code"]]);
  const servers = JSON.parse(await readFile(join(home, ".claude.json"), "utf8")).mcpServers;
  expect(Object.keys(servers)).toEqual(["incarnamind"]);
  const key = given.env.INCARNAMIND_AGENT_TOKEN ?? "";
  expect(key !== "" && servers.incarnamind.env.INCARNAMIND_AGENT_TOKEN === key).toBe(true);
  const now = await bridge(window).launchOf(first.id);
  expect(now.env.INCARNAMIND_AGENT_TOKEN === key).toBe(true);
  const launched = await bridge(window).launchOf(first.id);
  const agent = new Client({ name: "test-agent", version: "1.0.0" });
  await agent.connect(
    new StdioClientTransport({
      command: launched.command,
      args: launched.args,
      env: launched.env,
      stderr: "pipe",
    }),
  );
  try {
    expect((await agent.listTools()).tools.length).toBeGreaterThan(0);
  } finally {
    await agent.close();
  }
});

// protects=every command-line AI whose Note conversation needs no set-up (not only OpenCode) enables Continue when falling back to copy, while a CLI without Note-conversation support still keeps Continue disabled (#3968); fails_when=the rule is hardcoded to OpenCode or leaks to OpenClaw
test("capability rule covers Claude Code and Codex CLI copy fallbacks while keeping OpenClaw blocked", async () => {
  test.setTimeout(180_000);
  const closeRunning = async () => {
    const active = app;
    app = null;
    await active?.close();
  };

  // 1. Claude Code installed with an unreadable ~/.claude.json falls back to copy/command -> Continue ON.
  let window = await launch(["claude-code"], "en", {
    prepareHome: async () => {
      await writeFile(join(home, ".claude.json"), "{not json");
    },
  });
  let ai = await yourAi(window);
  await ai.getByTestId("setup-connect").click();
  let row = ai.locator('[data-testid="setup-done-row"][data-client="claude-code"]');
  await expect(row).toHaveAttribute("data-optional", "true");
  await expect(row.getByTestId("setup-done-ready")).toHaveText(
    say("en", "setupPage.ai.row.noteReady"),
  );
  await expect(row.getByTestId("setup-done-optional")).toHaveText(
    say("en", "setupPage.ai.row.commandOptional", { agent: "Claude Code" }),
  );
  await expect(ai.getByTestId("setup-next")).toBeEnabled();
  await ai.getByTestId("setup-next").click();
  await atStep(window, "meetings");
  await closeRunning();

  // 2. Codex CLI installed with a dangling ~/.codex/config.toml falls back to copy/settings -> Continue ON.
  const codexData = await createDataFolder();
  const codexHome = await realpath(await createDataFolder());
  const codexApps = await realpath(await createDataFolder());
  const prev = { dataDir, home, apps };
  try {
    dataDir = codexData;
    home = codexHome;
    apps = codexApps;
    window = await launch(["codex"], "en", {
      commandClients: ["codex"],
      prepareHome: async () => {
        await mkdir(join(home, ".codex"), { recursive: true });
        await symlink(
          join(home, ".codex", "missing-target.toml"),
          join(home, ".codex", "config.toml"),
        );
      },
    });
    ai = await yourAi(window);
    await ai.getByTestId("setup-connect").click();
    row = ai.locator('[data-testid="setup-done-row"][data-client="codex"]');
    await expect(row).toHaveAttribute("data-optional", "true");
    await expect(row.getByTestId("setup-done-ready")).toHaveText(
      say("en", "setupPage.ai.row.noteReady"),
    );
    await expect(row.getByTestId("setup-done-optional")).toHaveText(
      say("en", "setupPage.ai.row.settingsOptional", { agent: "the ChatGPT app or Codex" }),
    );
    await expect(ai.getByTestId("setup-next")).toBeEnabled();
    await ai.getByTestId("setup-next").click();
    await atStep(window, "meetings");
  } finally {
    await closeRunning();
    dataDir = prev.dataDir;
    home = prev.home;
    apps = prev.apps;
    for (const folder of [codexData, codexHome, codexApps]) await removeDataFolder(folder);
  }

  // 3. OpenClaw (command setup, NO Note conversation) stays blocked with Continue disabled.
  const openclawData = await createDataFolder();
  const openclawHome = await realpath(await createDataFolder());
  const openclawApps = await realpath(await createDataFolder());
  try {
    dataDir = openclawData;
    home = openclawHome;
    apps = openclawApps;
    window = await launch(["openclaw"], "en", { commandClients: ["openclaw"] });
    ai = await yourAi(window);
    await ai.getByTestId("setup-connect").click();
    row = ai.locator('[data-testid="setup-done-row"][data-client="openclaw"]');
    await expect(row).toHaveAttribute("data-left", "true");
    await expect(row.getByTestId("setup-done-ready")).toHaveCount(0);
    await expect(row).toContainText(say("en", "setupPage.ai.row.command"));
    await expect(ai.getByTestId("setup-next")).toBeDisabled();
    await ai.getByTestId("setup-skip").click();
    await atStep(window, "meetings");
  } finally {
    await closeRunning();
    dataDir = prev.dataDir;
    home = prev.home;
    apps = prev.apps;
    for (const folder of [openclawData, openclawHome, openclawApps]) await removeDataFolder(folder);
  }
});

// protects=first run -> connect Codex -> type a question in a note -> reply lands with no consent window between (#4850); fails_when=a second consent dialog appears before the first Note reply lands
test("first run: connect Codex, type a question in a note, reply lands with no consent window between (#4850)", async () => {
  test.setTimeout(180_000);
  const window = await launch(["codex"], "en", {
    ownCodex: true,
    commandClients: ["codex"],
  });
  const ai = await yourAi(window);
  expect(await listed(ai)).toEqual(["codex"]);
  await expect(ai.getByTestId("setup-consent")).toContainText(
    "What you ask and what it reads go to",
  );
  await ai.getByTestId("setup-connect").click();
  const meetings = await atStep(window, "meetings");
  await meetings.getByTestId("setup-next").click();
  await expect(window.getByTestId("setup-panel")).toHaveCount(0);

  const note = frontMind(window);
  await expect(note).toBeVisible();
  const input = window.locator(
    '[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]',
  );
  await expect(input).toBeVisible();

  await nextRun("explain");
  await pointAndClick(window, input);
  await window.keyboard.type("Summarize this for me");
  await window.keyboard.press("Enter");
  const group = window.locator('[data-testid="tab-group"][data-focused]');
  await expect(group.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
    timeout: 30_000,
  });
  await expect(window.getByTestId("consent-dialog")).toBeHidden();
});

import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
  type TestInfo,
  test,
} from "@playwright/test";
import { AGENT_CLIENT_DEFINITIONS } from "../src/core/agents/clients";
import type { CoreBridge } from "../src/core/api";
import { installAgent } from "../tests/helpers/agentInstalls";
import { contrast, type Theme, token } from "../tests/helpers/contrast";
import {
  acceptPlainTextKeys,
  closeSettings,
  controlReads,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  openSettings,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  showSettingsPage,
  urlsOpened,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

/*
 * Settings › AI is one page that starts with the User's own AI (#3645): Your AI, then the jobs, the
 * accounts and the limits. No chat model is set up in IncarnaMind (#3767): only a profile that
 * has one shows its jobs and accounts. Each setup a User can be in, with no model set up unless the test says so. The home
 * folder is a temporary one with Claude Code's settings in it, so no agent of the User's is
 * touched. Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const KEEP_ARTIFACTS = process.env.INCARNAMIND_KEEP_ARTIFACTS === "1";
async function shot(window: Page, name: string, testInfo?: TestInfo): Promise<void> {
  if (KEEP_ARTIFACTS && testInfo) {
    await window.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  }
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

async function expectFullWidthPairingRow(
  settings: Locator,
  note: string,
  options: { hasFolders?: boolean; singleLine?: boolean; wrappedButtons?: boolean } = {},
): Promise<void> {
  const { hasFolders = true, singleLine = false, wrappedButtons = false } = options;
  const row = settings.getByTestId("agent-pairing").first();
  const detail = row.getByTestId("agent-pairing-detail");
  const name = row.getByTestId("agent-pairing-name");
  await expect(row).toBeVisible();
  await expect(detail).toBeVisible();
  const rowBox = await row.boundingBox();
  const detailBox = await detail.boundingBox();
  const nameBox = await name.boundingBox();
  expect(rowBox, note).not.toBeNull();
  expect(detailBox, note).not.toBeNull();
  expect(nameBox, note).not.toBeNull();
  if (!rowBox || !detailBox || !nameBox) return;
  expect(detailBox.width, `${note}: detail width > half card`).toBeGreaterThan(rowBox.width * 0.6);
  const buttons = [
    ...(hasFolders ? [row.getByTestId("agent-folders")] : []),
    row.getByTestId("agent-activity-toggle"),
    row.getByTestId("agent-disconnect"),
  ];
  const buttonBoxes = [];
  for (const button of buttons) {
    const box = await button.boundingBox();
    expect(box, `${note}: button visible`).not.toBeNull();
    if (!box) continue;
    buttonBoxes.push(box);
    // Detail block sits below the buttons, never overlapped or squeezed beside them.
    expect(detailBox.y, `${note}: detail below button`).toBeGreaterThanOrEqual(
      box.y + box.height - 1,
    );
    if (singleLine) {
      expect(Math.abs(box.y - nameBox.y), `${note}: button on first line`).toBeLessThan(14);
    }
    if (wrappedButtons) {
      expect(box.y, `${note}: button wrapped under name`).toBeGreaterThanOrEqual(
        nameBox.y + nameBox.height - 1,
      );
    }
    const overlapsName =
      box.x < nameBox.x + nameBox.width - 1 &&
      box.x + box.width > nameBox.x + 1 &&
      box.y < nameBox.y + nameBox.height - 1 &&
      box.y + box.height > nameBox.y + 1;
    expect(overlapsName, `${note}: button overlaps name`).toBe(false);
  }
  for (let i = 0; i < buttonBoxes.length; i++) {
    for (let j = i + 1; j < buttonBoxes.length; j++) {
      const a = buttonBoxes[i];
      const b = buttonBoxes[j];
      if (!a || !b) continue;
      const overlaps =
        a.x < b.x + b.width - 1 &&
        a.x + a.width > b.x + 1 &&
        a.y < b.y + b.height - 1 &&
        a.y + a.height > b.y + 1;
      expect(overlaps, `${note}: buttons overlap`).toBe(false);
    }
  }
}

let dataDir: string;
let home: string;
let apps: string;
let app: ElectronApplication | null = null;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  apps = await realpath(await createDataFolder());
  await installAgent("claude-code", { applications: apps, commands: apps, home }, "command");
  await writeFile(join(home, ".claude.json"), "{}\n");
  await mkdir(join(home, ".claude"), { recursive: true });
});
test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(apps);
});

async function launch(): Promise<Page> {
  const launched = await launchApp(dataDir, { home, agentApps: [apps] });
  app = launched.app;
  await setWindowSize(launched.app, launched.window, 1440, 900);
  await dismissChatSetup(launched.window);
  await acceptPlainTextKeys(launched.window);
  return launched.window;
}

/** Claude Code connected as the setup connects it: all of the User's Documents, and it may write. */
const connectClaudeCode = (window: Page) =>
  window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.setAgentsEnabled(true);
    await bridge.setUpAgent({ client: "claude-code", folderIds: ["all"], propose: true });
  });

/** A model in IncarnaMind, with a made-up key: nothing is sent with it here. */
const setUpModel = (window: Page) =>
  window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-api03-a-made-up-key",
      modelId: "claude-haiku-5-5",
    });
  });

const nav = (settings: Locator) =>
  settings
    .locator('[data-testid^="settings-nav-"]')
    .evaluateAll((all) =>
      all.map((each) => each.getAttribute("data-testid")?.replace("settings-nav-", "")),
    );

/** The parts of the page from the top, each by its test id, as far as they are there. */
async function order(settings: Locator, ids: readonly string[]): Promise<string[]> {
  const tops: [string, number][] = [];
  await expect(settings.getByTestId("ai-limits")).toBeVisible();
  for (const id of ids) {
    const part = settings.getByTestId(id).first();
    if ((await part.count()) === 0) continue;
    const box = await part.boundingBox();
    if (box) tops.push([id, box.y]);
  }
  return tops.sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

const PARTS = ["ai-lede", "agents-connected", "ai-jobs", "your-providers", "ai-limits"] as const;

/** The rows of What each job uses that need a model in IncarnaMind. */
const MODEL_ROWS = ["model-default-row-chatModel"] as const;

async function setTheme(window: Page, theme: Theme) {
  await window.evaluate(
    (appearance) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        device: { appearance },
      }),
    theme,
  );
  await expect(window.locator("html")).toHaveAttribute("data-theme", theme);
}

async function expectReadablePlaceholder(field: Locator, surface: string, theme: Theme) {
  await expect(field).toBeVisible();
  const color = await field.evaluate((element) => getComputedStyle(element, "::placeholder").color);
  const hex = (color.match(/\d+/g) ?? [])
    .map((channel) => Number(channel).toString(16).padStart(2, "0"))
    .join("");
  expect(contrast(`#${hex}`, token(surface, theme)), color).toBeGreaterThanOrEqual(4.5);
}

// protects=search finds the one Claude Code install offer in both languages and every Connect button names its own app; fails_when=the installer is counted as a missing result, search is faint or custom setup comes first
test("finds Claude Code before it is installed and names each app to connect", async () => {
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  await dismissChatSetup(window);
  await acceptPlainTextKeys(window);
  const settings = await openSettings(window, "ai");
  for (const [language, theme, width] of [
    ["en", "light", 1440],
    ["zh-CN", "dark", 900],
  ] as const) {
    await setLanguage(window, language);
    await setTheme(window, theme);
    await setWindowSize(app, window, width, 760);
    const search = settings.getByTestId("agents-list-search");
    const offer = settings.getByTestId("claude-code-install-offer");
    await expect(offer).toBeVisible();
    await expectReadablePlaceholder(search, "frame", theme);
    const parts = [
      "agents-list-search",
      "claude-code-install-offer",
      "agents-list",
      "custom-acp-row",
    ];
    expect(await order(settings, parts)).toEqual(parts);
    const list = settings.getByTestId("agents-list");
    await expect(list.locator("> *").last()).toHaveAttribute("data-testid", "custom-acp-row");
    await expect(settings.getByTestId("custom-acp-row")).not.toContainText("ACP");
    // "Another program…" centers its + icon and Add… button vertically like the rows above it.
    const customRow = settings.getByTestId("custom-acp-row");
    await customRow.scrollIntoViewIfNeeded();
    const customRowBox = await customRow.boundingBox();
    const addBtnBox = await customRow.getByTestId("custom-acp-open").boundingBox();
    const otherRow = list.locator('[data-client="other"]');
    const otherRowBox = await otherRow.boundingBox();
    const otherBtnBox = await otherRow.getByTestId("agent-connect").boundingBox();
    expect(customRowBox && addBtnBox && otherRowBox && otherBtnBox).toBeTruthy();
    if (customRowBox && addBtnBox && otherRowBox && otherBtnBox) {
      const customBtnCenterOffset =
        addBtnBox.y + addBtnBox.height / 2 - (customRowBox.y + customRowBox.height / 2);
      const otherBtnCenterOffset =
        otherBtnBox.y + otherBtnBox.height / 2 - (otherRowBox.y + otherRowBox.height / 2);
      expect(Math.abs(customBtnCenterOffset - otherBtnCenterOffset)).toBeLessThanOrEqual(2);
    }
    const names = await settings
      .getByTestId("agent-connect")
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
    expect(names.length).toBeGreaterThan(1);
    expect(names).not.toContain(null);
    expect(new Set(names).size).toBe(names.length);
    const desktop = settings.locator('[data-client="claude-desktop"]').getByTestId("agent-connect");
    await expect(desktop).toHaveAccessibleName(
      language === "en" ? "Connect Claude" : "连接 Claude",
    );
    await shot(window, `ai-setup-${language}-${width}`);
    await search.fill("Claude Code");
    await expect(offer.getByTestId("install-claude-code")).toBeVisible();
    await expect(settings.getByTestId("agents-list-none")).toHaveCount(0);
    await expect(settings.locator('[data-client="claude-code"]')).toHaveCount(0);
    await expect(desktop).toHaveCount(0);
    await shot(window, `ai-search-code-${language}-${width}`);
    await search.fill("ACP");
    await expect(settings.getByTestId("custom-acp-open")).toBeVisible();
    await expect(settings.getByTestId("agents-list-none")).toHaveCount(0);
    await search.fill(language === "en" ? "Another program" : "其他程序");
    await expect(settings.getByTestId("custom-acp-open")).toBeVisible();
    await expect(settings.getByTestId("agents-list-none")).toHaveCount(0);
    for (const query of language === "en"
      ? ["other", "command"]
      : ["other", "command", "其他", "命令"]) {
      await search.fill(query);
      await expect(
        settings.locator('[data-client="other"]'),
        `${language}: ${query}`,
      ).toBeVisible();
      await expect(settings.getByTestId("custom-acp-open"), `${language}: ${query}`).toBeVisible();
      await expect(settings.getByTestId("agents-list-none"), `${language}: ${query}`).toHaveCount(
        0,
      );
    }
    await search.fill(language === "en" ? "Other agent" : "其他智能体");
    await expect(settings.getByTestId("agents-list-none")).toHaveCount(0);
    await search.fill("unknown app");
    await expect(offer).toHaveCount(0);
    await expect(settings.getByTestId("agents-list-none")).toContainText("unknown app");
    await expect(settings.locator('[data-client="other"]')).toBeVisible();
    await search.press("Escape");
    await expect(offer).toBeVisible();
  }
});

// protects=the prompt at the foot of a Note is readable before the User begins typing; fails_when=its placeholder falls below 4.5 to 1 on the sheet in either theme
test("the Note prompt reads on light and dark sheets", async () => {
  const launched = await launchWithOwnAi(dataDir, { home });
  app = launched.app;
  const { window } = launched;
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await newMind(window);
  for (const [language, theme] of [
    ["en", "light"],
    ["zh-CN", "dark"],
  ] as const) {
    await setLanguage(window, language);
    await setTheme(window, theme);
    await expectReadablePlaceholder(window.getByTestId("note-ask-input"), "sheet", theme);
    await shot(window, `ai-ask-${language}-${theme}`);
  }
});

// protects=with nothing set up, AI leads with Your AI's line and the agents to connect, then only the jobs that run without a model, and Limits with no cap; no row to set up a model in IncarnaMind (#3767), no Agents page and no switch to find; fails_when=a row to set up a model shows, a job that needs a model is listed, Accounts and keys, the cap or the switch shows.
test("nothing set up: Your AI and the agents to connect, then only the jobs that run without a model", async () => {
  const window = await launch();
  const settings = await openSettings(window, "ai");
  expect(await nav(settings)).toEqual(["general", "ai", "meetings", "privacy"]);
  // Every agent and Other agent, none left out because another was found (#3767):
  // found CLI programs appear under "On this computer", missing CLI programs under
  // "Available to install", and desktop/other agents unfold from "Connect another AI…".
  const foundPrograms = await settings
    .getByTestId("agents-programs-found")
    .getByTestId("agent-program")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-client")));
  const missingPrograms = await settings
    .getByTestId("agents-programs-missing")
    .getByTestId("agent-program-missing")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-client")));
  expect(foundPrograms).toEqual(["claude-code"]);
  expect(await order(settings, PARTS)).toEqual([
    "ai-lede",
    "agents-connected",
    "ai-jobs",
    "ai-limits",
  ]);
  await expect(settings.getByTestId("agents-enabled")).toHaveCount(0);
  await expect(settings.getByTestId("agents-connect-another")).toBeVisible();
  await settings.getByTestId("agents-connect-another").click();
  const listed = await settings
    .getByTestId("agents-list")
    .getByTestId("agent-client")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-client")));
  expect([...foundPrograms, ...missingPrograms, ...listed].sort()).toEqual(
    AGENT_CLIENT_DEFINITIONS.map((each) => each.id)
      .filter((id) => id !== "custom-acp")
      .sort(),
  );
  const search = settings.getByTestId("agents-list-search");
  await search.fill("claude-code");
  await expect(settings.getByTestId("agent-program")).toHaveAttribute("data-client", "claude-code");
  await expect(settings.getByTestId("agents-list-none")).toHaveCount(0);
  await search.fill("OpenCode");
  await expect(settings.getByTestId("agent-program-missing")).toHaveAttribute(
    "data-client",
    "opencode",
  );
  await expect(settings.getByTestId("agents-list-none")).toHaveCount(0);
  const install = settings.getByTestId("agent-program-install");
  const href = await install.getAttribute("href");
  expect(href).toMatch(/^https:\/\//);
  await install.click();
  await expect.poll(async () => (await urlsOpened(app as ElectronApplication)).at(-1)).toBe(href);
  await search.press("Escape");
  await expect(settings.getByTestId("ai-use-model")).toHaveCount(0);
  for (const row of MODEL_ROWS) await expect(settings.getByTestId(row), row).toHaveCount(0);
  await expect(settings.getByTestId("check-writes-settings")).toContainText(
    "Check what your own AI writes",
  );
  await expect(settings.getByTestId("model-default-row-transcription")).toBeVisible();
  await expect(settings.getByTestId("ai-document-search")).toBeVisible();
  await expect(settings.getByTestId("spending-cap-settings")).toHaveCount(0);
  await expect(settings.getByTestId("local-only-setting")).toContainText(
    "Only local models run, and your own AI is paused.",
  );
  await shot(window, "ai-nothing-en-1440");

  // General's link to the cap goes with the cap.
  await showSettingsPage(window, "general");
  await expect(settings.getByTestId("spending-cap-moved")).toHaveCount(0);
  await closeSettings(window);

  await setLanguage(window, "zh-CN");
  await setWindowSize(app as ElectronApplication, window, 900, 900);
  await window.getByRole("button", { name: "设置", exact: true }).click();
  const chinese = await showSettingsPage(window, "ai");
  await expect(chinese.getByTestId("ai-lede")).toHaveText("让你常用的 AI 工具读取你的文档。");
  await expect(chinese.getByTestId("ai-use-model")).toHaveCount(0);
  await expect(chinese.getByTestId("check-writes-settings")).toContainText(
    "自动核对你自己的 AI 写入的内容",
  );
  const fits = await chinese
    .getByTestId("settings-page-ai")
    .evaluate((element) => element.scrollWidth <= element.clientWidth + 1);
  expect(fits).toBe(true);
  await shot(window, "ai-nothing-zh-900");
});

// protects=with Claude Code connected and no model, Your AI holds its full-width row and Connect another AI…, which unfolds the list ending with Another program… with its search focused and without Claude Code, then the jobs that run without a model and no row to set one up (#3767); while Organize is frozen its row doesn't send the User to ask the connected AI for Suggestions (#4649); at 640 × 460 and 200% zoom nothing spills or overlaps; fails_when=the list is open, the separate custom card shows, the row's text is half width, Claude Code is offered again, Another program… isn't last, the search isn't focused, a model's row or a row to set one up shows, or Organize asks the User to go to the connected AI
test("Claude Code connected, no model: its row, Connect another AI…, then the jobs that run without a model", async () => {
  const window = await launch();
  await connectClaudeCode(window);
  const settings = await openSettings(window, "ai");
  expect(await order(settings, PARTS)).toEqual(["agents-connected", "ai-jobs", "ai-limits"]);
  await expect(settings.getByTestId("ai-use-model")).toHaveCount(0);
  const externalToggle = settings.getByTestId("agent-external-toggle");
  await expect(externalToggle).toHaveAttribute("aria-expanded", "false");
  await expect(settings.getByTestId("agent-pairing")).toHaveCount(0);
  await externalToggle.click();
  await expect(settings.getByTestId("agent-pairing")).toHaveAttribute("data-name", "Claude Code");
  await expect(settings.getByTestId("agents-enabled")).toHaveCount(0);
  await expect(settings.getByTestId("agents-list")).toHaveCount(0);
  await expect(settings.getByTestId("custom-acp-row")).toHaveCount(0);
  for (const row of MODEL_ROWS) await expect(settings.getByTestId(row), row).toHaveCount(0);
  await expectFullWidthPairingRow(settings, "claude-code nested row 1440", { hasFolders: false });
  await shot(window, "ai-claude-en-1440");

  const another = settings.getByTestId("agents-connect-another");
  await expect(another).toHaveText("Connect another AI…");
  await another.click();
  await expect(settings.getByTestId("agents-list-search")).toBeFocused();
  const list = settings.getByTestId("agents-list");
  await expect(list.locator('[data-client="claude-code"]')).toHaveCount(0);
  await expect(list.locator('[data-client="other"]')).toBeVisible();
  await expect(list.locator("> *").last()).toHaveAttribute("data-testid", "custom-acp-row");
  await expect(another).toHaveCount(0);
  await shot(window, "ai-claude-another-en-1440");

  await settings.getByTestId("agents-list-search").fill("Claude Code");
  await expect(settings.getByTestId("agent-pairing")).toHaveAttribute("data-name", "Claude Code");
  await expect(settings.getByTestId("agents-list-none")).toHaveCount(0);
  const search = settings.getByTestId("agents-list-search");
  await search.fill("unlisted program");
  const refresh = settings.getByTestId("agents-programs-refresh");
  await expect(refresh).toBeVisible();
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(search).toHaveValue("unlisted program");
  await search.press("Escape");
  await closeSettings(window);

  for (const language of ["en", "zh-CN"] as const) {
    await setLanguage(window, language);
    await setWindowSize(app as ElectronApplication, window, 900, 560);
    await window
      .getByRole("button", { name: language === "en" ? "Settings" : "设置", exact: true })
      .click();
    const narrow = await showSettingsPage(window, "ai");
    await narrow.getByTestId("agent-external-toggle").click();
    await expect(narrow.getByTestId("agent-pairing")).toBeInViewport();
    await expectFullWidthPairingRow(narrow, `claude-code nested ${language} 900x560`, {
      hasFolders: false,
    });
    const fits = await narrow
      .getByTestId("settings-page-ai")
      .evaluate((element) => element.scrollWidth <= element.clientWidth + 1);
    expect(fits, language).toBe(true);
    await shot(window, `ai-claude-${language}-900x560`);
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("settings")).toBeHidden();
  }
});

// protects=a connected AI row keeps name and Folders…/Activity/Disconnect on one line when wide, wraps buttons under the name at 640 × 460 and 200% zoom, keeps its details full-width underneath, and folds Another program… into Connect another AI…; fails_when=details squeeze to half width, buttons overlap text, or a separate custom card shows
test("connected AI row stays full width at 1440, 640 × 460, and 200% zoom, with one Connect another AI… door", async () => {
  const testInfo = test.info();
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await acceptPlainTextKeys(window);
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({
      name: "Cursor",
      client: "cursor",
      folderIds: ["all"],
      propose: true,
    });
  });

  const settings = await openSettings(window, "ai");
  await expect(settings.getByTestId("agent-pairing")).toHaveAttribute("data-name", "Cursor");
  await expect(settings.getByTestId("agents-list")).toHaveCount(0);
  await expect(settings.getByTestId("custom-acp-row")).toHaveCount(0);

  for (const [language, theme] of [
    ["en", "light"],
    ["zh-CN", "light"],
    ["en", "dark"],
    ["zh-CN", "dark"],
  ] as const) {
    await setLanguage(window, language);
    await setTheme(window, theme);
    for (const [width, height] of [
      [1440, 900],
      [640, 460],
    ] as const) {
      await setWindowSize(app, window, width, height);
      await expectFullWidthPairingRow(settings, `cursor ${language} ${theme} ${width}x${height}`, {
        hasFolders: true,
        singleLine: width === 1440,
        wrappedButtons: width === 640 && language === "en",
      });
      const fits = await settings
        .getByTestId("settings-page-ai")
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1);
      expect(fits, `${language} ${width}x${height}`).toBe(true);
      await shot(window, `ai-connected-${language}-${theme}-${width}`, testInfo);
    }
  }

  // 200% zoom in both languages: details stay full width with no overlap.
  await setTheme(window, "light");
  await setWindowSize(app, window, 1440, 900);
  const browserWindow = await app.browserWindow(window);
  try {
    await browserWindow.evaluate((win) => win.webContents.setZoomFactor(2));
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      await expectFullWidthPairingRow(settings, `cursor ${language} 200%`, { hasFolders: true });
    }
  } finally {
    await browserWindow.evaluate((win) => win.webContents.setZoomFactor(1));
  }

  await setLanguage(window, "en");
  await setWindowSize(app, window, 1440, 900);
  const another = settings.getByTestId("agents-connect-another");
  await expect(another).toHaveText("Connect another AI…");
  await another.click();
  const list = settings.getByTestId("agents-list");
  await expect(list.locator("> *").last()).toHaveAttribute("data-testid", "custom-acp-row");

  for (const [language, theme] of [
    ["en", "light"],
    ["zh-CN", "light"],
    ["en", "dark"],
    ["zh-CN", "dark"],
  ] as const) {
    await setLanguage(window, language);
    await setTheme(window, theme);
    for (const [width, height] of [
      [1440, 900],
      [640, 460],
    ] as const) {
      await setWindowSize(app, window, width, height);
      await list.getByTestId("custom-acp-row").scrollIntoViewIfNeeded();
      await shot(window, `ai-unfolded-${language}-${theme}-${width}`, testInfo);
    }
  }
});

// protects=a User who turned connecting off keeps the switch, off, with their connected agent, and it stays while Settings is open after they turn it on, then goes; nothing turns it on for them; fails_when=the switch is hidden while connecting is off, it vanishes under the pointer, or connecting is on before they turn it on
test("connecting turned off: the switch stays, off, until the User turns it on", async () => {
  const window = await launch();
  await connectClaudeCode(window);
  await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setAgentsEnabled(false),
  );
  const settings = await openSettings(window, "ai");
  const enabled = settings.getByTestId("agents-enabled");
  await expect(enabled).not.toBeChecked();
  await expect(settings.getByTestId("agents-connected")).toContainText(
    "Off: no agent can reach your Documents.",
  );
  await expect(
    settings.getByTestId("agents-programs-found").locator('[data-client="claude-code"]'),
  ).toBeVisible();
  await settings.getByTestId("agent-external-toggle").click();
  await expect(settings.getByTestId("agent-pairing")).toBeVisible();
  await shot(window, "ai-claude-off-en-1440");
  await enabled.click();
  await expect(enabled).toBeChecked();
  expect(
    await window.evaluate(
      async () =>
        (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getAgents())
          .enabled,
    ),
  ).toBe(true);
  await closeSettings(window);
  await openSettings(window, "ai");
  await expect(window.getByTestId("agents-enabled")).toHaveCount(0);
});

// protects=with Claude Code connected and a model set up, Your AI still leads, then every job, Accounts and keys and Limits with the cap, with no row to set up a model; the sorting picker names the model ("Use Claude Haiku 5.5"), not "your AI"; General's cap link shows; fails_when=the model's sections come first, a row to set up a model shows, a job is missing, or the picker says "your AI model"
test("Claude Code connected and a model: Your AI first, then every job, Accounts and keys and Limits", async () => {
  const window = await launch();
  await connectClaudeCode(window);
  await setUpModel(window);
  const settings = await openSettings(window, "ai");
  expect(await nav(settings)).toEqual(["general", "ai", "meetings", "privacy"]);
  expect(await order(settings, PARTS)).toEqual([
    "agents-connected",
    "ai-jobs",
    "your-providers",
    "ai-limits",
  ]);
  await expect(settings.getByTestId("ai-use-model")).toHaveCount(0);
  for (const row of MODEL_ROWS.slice(0, 2))
    await expect(settings.getByTestId(row), row).toBeVisible();
  await expect(settings.getByTestId("check-writes-settings")).toContainText(
    "Check what your own AI writes",
  );
  await expect(settings.getByTestId("spending-cap-settings")).toBeVisible();
  await shot(window, "ai-claude-model-en-1440");
  await showSettingsPage(window, "general");
  await expect(settings.getByTestId("spending-cap-moved")).toBeVisible();
});

// protects=with a model and nothing connected, Your AI is its line and Connect an AI…, folded, which unfolds the list; fails_when=the list of agents is open above the model's sections or the line is missing
test("a model only: Your AI is one line and Connect an AI…", async () => {
  const window = await launch();
  await setUpModel(window);
  const settings = await openSettings(window, "ai");
  expect(await order(settings, PARTS)).toEqual([
    "ai-lede",
    "agents-connected",
    "ai-jobs",
    "your-providers",
    "ai-limits",
  ]);
  await expect(settings.getByTestId("agents-list")).toHaveCount(0);
  await expect(settings.getByTestId("agents-programs")).toHaveCount(0);
  const connect = settings.getByTestId("agents-connect-another");
  await expect(connect).toHaveText("Connect an AI…");
  await connect.click();
  await expect(
    settings.getByTestId("agents-programs-found").locator('[data-client="claude-code"]'),
  ).toBeVisible();
  await expect(settings.getByTestId("agents-list")).toBeVisible();
  await shot(window, "ai-model-en-1440");
});

// protects=a failed read of the agents leaves the rest of Settings › AI on screen, Your AI saying so with Try again, and a Try again still waiting keeps the page and the line until the read lands, then the agents show; fails_when=the page goes blank on the failure or while Try again waits, or the line stays after the read succeeds
test("agents that can't be read: Your AI says so with Try again, and the page stays while it waits", async () => {
  const window = await launch();
  await connectClaudeCode(window);
  await controlReads(app as ElectronApplication, "core:getAgents", { failNext: 1 });
  const settings = await openSettings(window, "ai");
  const failed = settings.getByTestId("agents-read-failed");
  await expect(failed).toContainText("Couldn’t read your AI’s connections");
  await expect(settings.getByTestId("ai-jobs")).toBeVisible();
  await expect(settings.getByTestId("ai-limits")).toBeVisible();

  await controlReads(app as ElectronApplication, "core:getAgents", { hold: 1 });
  await failed.getByRole("button", { name: "Try again" }).click();
  // The retried read is held where the core answers, before anything is checked or settled.
  await expect.poll(() => controlReads(app as ElectronApplication, "core:getAgents", {})).toBe(1);
  await expect(failed).toBeVisible();
  await expect(settings.getByTestId("ai-jobs")).toBeVisible();
  await expect(settings.getByTestId("ai-limits")).toBeVisible();

  await controlReads(app as ElectronApplication, "core:getAgents", { settle: "resolve" });
  await expect(failed).toHaveCount(0);
  await expect(
    settings.getByTestId("agents-programs-found").locator('[data-client="claude-code"]'),
  ).toBeVisible();
  await settings.getByTestId("agent-external-toggle").click();
  await expect(settings.getByTestId("agent-pairing")).toHaveAttribute("data-name", "Claude Code");
});

import { realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  checkNote,
  claudeCodeInHome,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import { installProgram, programAt } from "./program";

/*
 * A request to the User's own Claude Code that fails while the computer has no network connection
 * says to check the connection, with Try again, in the Note's conversation and on its Check; with
 * a connection, the same failure keeps its own line.
 */

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
const OFFLINE_EN =
  "Claude Code couldn’t reach its AI service. Check your internet connection or sign in to this network.";
const OFFLINE_ZH = "Claude Code 无法连接它的 AI 服务。请检查网络连接，或先登录当前网络。";

let dataDir: string;
let sources: string;
let home: string;
let bin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
});
test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);
const offline = () => writeFile(join(bin, "offline"), "");
const online = () => rm(join(bin, "offline"), { force: true });

async function still(window: Page, name: string) {
  await motionSettled(window);
  await test.info().attach(name, { body: await window.screenshot(), contentType: "image/png" });
}

/** A Note in a Folder with one report, Claude Code connected to it, open in front. */
async function harbourNote(window: Page): Promise<string> {
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  const report = join(sources, "Annual report 2025.md");
  await writeFile(
    report,
    "# Harbour report 2025\n\nIn 2025 the harbour handled 1,240 ship calls.\n",
  );
  const folderId = await window.evaluate(async (path) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
    await bridge.addDocuments([path], { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    return folder.id;
  }, report);
  await expectReadyDocuments(window, 1);
  const mindId = await writeNote(
    window,
    "Harbour notes",
    [{ text: "The harbour handled 1,240 ship calls in 2025." }],
    { folderId },
  );
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
  return mindId;
}

test("a request that fails while the computer is offline says to check the connection, with Try again, in the conversation and on the Check, in English and Chinese; online, the same failure keeps its own line", async () => {
  await claudeCodeInHome(home);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: {
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
      INCARNAMIND_TEST_OFFLINE_FILE: join(bin, "offline"),
    },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const problem = group.getByTestId("note-ask-problem");
    const tryAgain = group.getByTestId("note-ask-try-again");
    const send = async (words: string) => {
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
    };

    await offline();
    await nextRun("offline");
    await send("How many ship calls were there?");
    await expect(problem).toContainText(OFFLINE_EN, { timeout: 30_000 });
    await expect(tryAgain).toHaveText("Try again");
    await still(window, "conversation-offline-1440-en");
    await setWindowSize(app, window, 900, 760);
    await still(window, "conversation-offline-900-en");
    await setLanguage(window, "zh-CN");
    await expect(problem).toContainText(OFFLINE_ZH);
    await expect(tryAgain).toHaveText("重试");
    await still(window, "conversation-offline-900-zh-CN");
    await setWindowSize(app, window, 1440, 900);
    await still(window, "conversation-offline-1440-zh-CN");
    await setLanguage(window, "en");

    // Back online, Try again sends it anew; the same failure then keeps its own line.
    await online();
    await pointAndClick(window, tryAgain);
    await expect(problem).toHaveText("Claude Code stopped before it finished. · Try again", {
      timeout: 30_000,
    });

    // The Note's Check, offline: the same words, with Try again.
    await offline();
    await checkNote(window);
    const asked = window.getByTestId("checks-asked");
    await expect(asked).toHaveText(OFFLINE_EN, { timeout: 30_000 });
    await expect(window.getByTestId("checks-asked-line-ask")).toHaveText("Try again");
    await still(window, "check-offline-1440-en");
    await setLanguage(window, "zh-CN");
    await expect(asked).toHaveText(OFFLINE_ZH);
    await expect(window.getByTestId("checks-asked-line-ask")).toHaveText("重试");
    await still(window, "check-offline-1440-zh-CN");
    await setLanguage(window, "en");

    await online();
    await pointAndClick(window, window.getByTestId("checks-asked-line-ask"));
    await expect(asked).toHaveText("Claude Code stopped before it finished. Try again.", {
      timeout: 30_000,
    });
  } finally {
    await app.close();
  }
});

// protects=while a network's sign-in page answers for the AI's service, a question in a Note's conversation says the program can't reach it and tries again, then ends with what to do and Try again, never the page's words, in English and Chinese; fails_when=it looks like work going on for minutes, or HTML shows
test("a question behind a network's sign-in page says it can't reach the service, while it tries and after", async () => {
  await claudeCodeInHome(home);
  const step = join(bin, "mode.step");
  await writeFile(step, "0");
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: {
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
    },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await nextRun("unreachable");
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("How many ship calls were there?");
    await window.keyboard.press("Enter");
    const trying = {
      en: "Claude Code can’t reach its AI service. Trying again…",
      "zh-CN": "Claude Code 暂时无法连接它的 AI 服务，正在重试…",
    } as const;
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(group.getByTestId("note-ask-pill-text")).toHaveText(trying[language], {
        timeout: 30_000,
      });
      await still(window, `conversation-trying-${language}`);
    }
    await writeFile(step, "1");
    await expect(group.getByTestId("note-ask-problem")).toContainText(OFFLINE_EN, {
      timeout: 30_000,
    });
    await expect(group.getByTestId("note-ask-try-again")).toBeVisible();
    await expect(window.locator("body")).not.toContainText(/API Error|Hotel/);
    await still(window, "conversation-sign-in-page");
  } finally {
    await app.close();
  }
});

test("a program that quits during a request shows stopped before it finished with Try again, and keeps the model and mode pickers", async () => {
  await claudeCodeInHome(home);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: {
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
    },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const problem = group.getByTestId("note-ask-problem");
    const tryAgain = group.getByTestId("note-ask-try-again");
    const model = group.getByTestId("note-ask-model");
    const mode = group.getByTestId("note-ask-mode-choice");
    const send = async (words: string) => {
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
    };

    // First turn completes normally so the model and mode pickers are populated.
    await nextRun("explain");
    await send("How many ship calls were there?");
    await expect(model).toHaveText("Sonnet 5.5", { timeout: 30_000 });
    await expect(mode).toHaveText("Asks first", { timeout: 30_000 });
    await expect(model).toBeEnabled({ timeout: 30_000 });

    // Second turn: the program quits mid-request (process.exit(1)).
    await nextRun("quit");
    await send("Break down the 2025 ship calls.");
    await expect(problem).toHaveText("Claude Code stopped before it finished. · Try again", {
      timeout: 30_000,
    });
    await expect(model).toBeVisible();
    await expect(model).toBeEnabled();
    await expect(model).toHaveText("Sonnet 5.5");
    await expect(mode).toBeVisible();
    await expect(mode).toBeEnabled();
    await expect(mode).toHaveText("Asks first");

    // Try again recovers once the program runs cleanly again.
    await nextRun("explain");
    await pointAndClick(window, tryAgain);
    await expect(problem).toHaveCount(0, { timeout: 30_000 });
    await expect(model).toBeVisible();
    await expect(mode).toBeVisible();
  } finally {
    await app.close();
  }
});

// protects=a question to an AI program that was uninstalled offers the way to another one, as a check does (#5142); fails_when=the line only says it isn't installed, its press opens no Settings, or the input goes with the words typed once the app looks for the program
test("a question to a program that was uninstalled offers Open Settings, in English and Chinese", async () => {
  await claudeCodeInHome(home);
  const { app, window } = await launchApp(dataDir, { home, ownAi: programAt(bin, "claude") });
  try {
    await setWindowSize(app, window, 1440, 900);
    await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await expect(group.getByTestId("note-ask-input")).toBeVisible();
    await rm(programAt(bin, "claude"));
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("How many ship calls were there?");
    // The second look ends after what the window reads again because of the first.
    const looks = await (await coreOf(window)).evaluate(async (core) => [
      await core.ownAiRunsHere(),
      await core.ownAiRunsHere(),
    ]);
    for (const here of looks) expect(here).not.toContain("claude-code");
    await expect(group.getByTestId("note-ask-input")).toHaveValue(
      "How many ship calls were there?",
    );
    await window.keyboard.press("Enter");
    const open = group.getByTestId("note-ask-open-settings");
    await expect(open).toHaveText("Open Settings", { timeout: 30_000 });
    await still(window, "conversation-uninstalled-en");
    await setLanguage(window, "zh-CN");
    await expect(group.getByTestId("note-ask-problem")).toContainText("尚未安装在这台电脑上。");
    await expect(open).toHaveText("打开设置");
    await still(window, "conversation-uninstalled-zh-CN");
    await pointAndClick(window, open);
    await expect(window.getByTestId("settings")).toBeVisible();
  } finally {
    await app.close();
  }
});

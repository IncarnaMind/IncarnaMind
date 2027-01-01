import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { openDatabase } from "../src/core/storage";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { processRunning } from "../tests/helpers/processRunning";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  agentsToConnect,
  catchCopies,
  checkCard,
  checkNote,
  claudeCodeInHome,
  copied,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  noteCheck,
  openAgentConnectDialog,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  urlsOpened,
  writeNote,
} from "./app";
import { installProgram, programAt } from "./program";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
/*
 * A Check pressed with no model set up runs on the User's own Claude Code in the background (#3606).
 * A Node script stands in for `claude`: the app starts it as it would start Claude Code, and it
 * reaches IncarnaMind only through the settings it was given. Nothing opens: every link the app
 * would open is recorded. The Note's line says it is checking with Stop beside it, the marks land,
 * and a run that can't start or fails says why; a take-back in Settings › Privacy keeps the link
 * with no dialog, and a connection made before asks once.
 */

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
  await installProgram(programAt(bin, "codex"), join(__dirname, "fixtures", "fakeCodex.mjs"));
});
test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

/** What the stand-in does at its next start. */
const nextRun = (
  mode:
    | "check"
    | "wait"
    | "signed-out"
    | "limit"
    | "outside"
    | "extra-tool"
    | "old"
    | "config-read-fail",
) => writeFile(join(bin, "mode"), mode);

/** The rules a check judges by reached the program whole, whatever a command line may hold (#4036). */
const expectRulesInstructed = async () =>
  expect(await readFile(join(bin, "mode.instructions"), "utf8")).toMatch(
    /# IncarnaMind's rules for judging sentences\n[\s\S]{15000,}until it gives none\.$/,
  );

/** Saves a screenshot when INCARNAMIND_SCREENSHOTS names a folder for them. */
async function shot(window: Page, name: string) {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await window.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

/** "Kestrel Bay" with its annual report, and Claude Code (or the ChatGPT app and Codex) connected to it. */
async function connected(
  window: Page,
  client: "claude-code" | "codex" = "claude-code",
): Promise<{ folderId: string; pairingId: string }> {
  const report = join(sources, "Annual report 2025.md");
  await writeFile(
    report,
    "# Kestrel Bay Harbour Authority: annual report 2025\n\nIn 2025 the harbour handled 1,240 ship calls.\n",
  );
  const made = await window.evaluate(
    async ({ path, client }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
      await bridge.addDocuments([path], { groupId: folder.id });
      await bridge.setAgentsEnabled(true);
      const agent = await bridge.connectAgent({
        name: client === "codex" ? "ChatGPT app and Codex" : "Claude Code",
        client,
        folderIds: [folder.id],
      });
      return { folderId: folder.id, pairingId: agent.pairing.id };
    },
    { path: report, client },
  );
  await expectReadyDocuments(window, 1);
  return made;
}

async function open(window: Page, mindId: string) {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

/** Each shot at 1440 wide in English and 900 wide in Chinese, then back to English. */
async function both(
  app: Parameters<typeof setWindowSize>[0],
  window: Page,
  name: string,
  zh: () => Promise<void>,
) {
  await shot(window, `${name}-en`);
  await setLanguage(window, "zh-CN");
  await setWindowSize(app, window, 900, 760);
  await zh();
  await shot(window, `${name}-zh-CN`);
  await setLanguage(window, "en");
  await setWindowSize(app, window, 1440, 900);
}

/** The data folder as a connection made before the background existed left it: no decision on it. */
function madeBefore() {
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    db.run("DELETE FROM data_flow_consents WHERE flow = 'hosted-agents'");
  } finally {
    db.close();
  }
}

test("with no model, one press checks a Note the User wrote on their own Claude Code in the background, with nothing opened; Stop stops it; a run that can't start or fails says why; a take-back keeps the link; a connection made before asks once", async () => {
  await claudeCodeInHome(home);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await catchCopies(window);
    await setWindowSize(app, window, 1440, 900);
    const { folderId, pairingId } = await connected(window);
    const first = await writeNote(
      window,
      "Harbour notes",
      [
        { text: "The harbour handled 1,240 ship calls in 2025." },
        { text: "Harbour pilots went on strike in July." },
      ],
      { folderId },
    );
    await open(window, first);
    const asked = window.getByTestId("checks-asked");

    // While it runs: the button says so, naming it in its tooltip, with Stop right after it for a
    // keyboard User, and no card opens by the press; the card, opened from the button, says it in
    // its head with no Stop or Check of its own: the button's Stop is the run's one (#3840);
    // nothing opens or is copied.
    await nextRun("wait");
    const button = noteCheck(window);
    await expect(button).toHaveAttribute("data-state", "check");
    await button.focus();
    await window.keyboard.press("Enter");
    await expect(button).toHaveAttribute("data-state", "checking");
    await expect(button.locator(".note-check-words")).toHaveText("Checking… 0 of 2");
    await expect(button).toHaveAttribute("title", "Checking this note in Claude Code.");
    await expect(window.getByTestId("check-card")).toHaveCount(0);
    const stop = window.getByTestId("note-check-stop");
    await expect(stop).toBeVisible();
    await button.focus();
    await window.keyboard.press("Tab");
    await expect(stop).toBeFocused();
    await pointAndClick(window, button);
    await expect(asked).toHaveText("Checking this note in Claude Code.");
    await expect(asked).toHaveClass(/\bsr-only\b/);
    const card = window.getByTestId("check-card");
    await expect(card.getByTestId("check-card-head")).toHaveAttribute("data-stage", "checking");
    await expect(card.getByTestId("check-card-head")).toContainText("Checking…");
    await expect(card.getByTestId("check-card-head-aside")).toHaveText("0 of 2");
    await expect(card.getByTestId("check-card-foot")).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Check", exact: true })).toHaveCount(0);
    await expect(stop).toHaveAccessibleName("Stop");
    await both(app, window, "background-running", async () => {
      await expect(asked).toHaveText("Claude Code 正在核对这篇笔记。");
      await expect(stop).toHaveAccessibleName("停止");
    });
    await pointAndClick(window, stop);
    await expect(asked).toHaveCount(0);
    await expect(button).toHaveAttribute("data-state", "check");
    await expect(window.locator('[data-testid="claim-mark"]')).toHaveCount(0);

    // One press, and its marks land on the Note the User wrote.
    await nextRun("check");
    await checkNote(window);
    await expect(window.locator('[data-testid="claim-mark"]')).toHaveCount(2);
    await expect(asked).toHaveCount(0);
    expect(await urlsOpened(app)).toEqual([]);
    await expectRulesInstructed();
    expect(await copied(window)).toBe("");

    // Resting on a second margin mark while one claim card is open shows one card, not two (#3815).
    if ((await window.getByTestId("check-card").count()) > 0) {
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("check-card")).toHaveCount(0);
    }
    const marks = window.locator('[data-testid="claim-mark"]');
    const claimCards = window.getByTestId("claim-card");
    // Open the lower mark first so its bottom-end card leaves the upper mark unobstructed to hover.
    await pointAndClick(window, marks.nth(1));
    await expect(claimCards).toHaveCount(1);
    await expect(marks.nth(1)).toHaveAttribute("data-open", "true");
    await expect(claimCards.first()).toHaveAttribute("aria-label", /pilots went on strike/);
    await marks.nth(0).hover();
    await expect(marks.nth(0)).toHaveAttribute("data-open", "true");
    await expect(marks.nth(1)).not.toHaveAttribute("data-open", "true");
    await expect(claimCards).toHaveCount(1);
    await expect(claimCards.first()).toHaveAttribute("aria-label", /1,240 ship calls/);
    await window.mouse.move(10, 10);
    await window.keyboard.press("Escape");
    await expect(claimCards).toHaveCount(0);

    // A run that can't start, and one that fails, say why, with Sign in (no terminal) and Check
    // again; Claude Code is the way this card checks, so it offers no model to set up (#3756, #3815).
    const second = await writeNote(
      window,
      "Harbour notes, second draft",
      [{ text: "Dredging of the north channel finished in March 2025." }],
      { folderId },
    );
    await open(window, second);
    await nextRun("signed-out");
    await checkNote(window);
    await expect(asked).toHaveText("Claude Code isn’t signed in on this computer.");
    await expect(window.getByTestId("checks-asked-sign-in")).toHaveText("Sign in");
    await expect(window.getByTestId("checks-asked-line-ask")).toHaveText("Check again");
    await expect(window.getByTestId("checks-asked-set-up")).toHaveCount(0);
    await expect(window.getByTestId("check-card")).not.toContainText("Set up a model");
    await both(app, window, "background-signed-out", async () => {
      await expect(asked).toHaveText("Claude Code 尚未在这台电脑上登录。");
      await expect(window.getByTestId("checks-asked-sign-in")).toHaveText("登录");
      await expect(window.getByTestId("checks-asked-line-ask")).toHaveText("重新核对");
      await expect(window.getByTestId("check-card")).not.toContainText("设置 AI 模型");
    });
    await nextRun("limit");
    await pointAndClick(window, window.getByTestId("checks-asked-line-ask"));
    await expect(asked).toHaveText(
      "Claude Code stopped: your Claude plan or API key has reached its limit. Try again later.",
    );
    await both(app, window, "background-plan-limit", async () => {
      await expect(asked).toHaveText(
        "Claude Code 已停止：你的 Claude 订阅或 API 密钥已达用量上限。稍后再试。",
      );
    });

    // Taken back in Settings › Privacy: Check goes by the link, with no dialog.
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.revokeConsent("hosted-agents", `agent:${id}`);
    }, pairingId);
    await nextRun("check");
    await pointAndClick(window, window.getByTestId("checks-asked-line-ask"));
    await expect.poll(() => urlsOpened(app)).toHaveLength(1);
    // The link opened only once the press was decided: a dialog would have come before it.
    const dialog = window.getByTestId("consent-dialog");
    await expect(dialog).toBeHidden();

    // A connection made before this asks once, in the consent dialog; no keeps the link.
    const third = await writeNote(
      window,
      "Harbour notes, third draft",
      [{ text: "The harbour master retired in 2024." }],
      { folderId },
    );
    await open(window, third);
    madeBefore();
    await checkNote(window);

    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("consent-hosted-line")).toContainText("Claude Code");
    const details = dialog.getByTestId("consent-details");
    await expect(details).not.toHaveAttribute("open", "");
    await pointAndClick(window, details.locator("summary"));
    await expect(dialog).toContainText(
      "To start your own AI on this computer when you press Check, ask in a note, or ask call help",
    );
    await both(app, window, "background-consent", async () => {
      await expect(dialog).toContainText(
        "在你点“核对”、在笔记底部提问或在通话中使用通话助手时，在这台电脑上启动你自己的 AI",
      );
    });
    await pointAndClick(window, dialog.getByTestId("consent-decline"));
    await expect.poll(() => urlsOpened(app)).toHaveLength(2);

    // Connecting Claude Code says so where the User allows it.
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.disconnectAgent(id);
    }, pairingId);
    const settings = await openSettings(window, "ai");
    await openAgentConnectDialog(settings, "claude-code");
    const sheet = window.getByTestId("connect-agent-dialog");
    await sheet.getByTestId("connect-agent-details").locator("summary").first().click();
    await expect(sheet.getByTestId("connect-agent-note-run")).toHaveText(
      "When you ask in a note, Claude Code runs on this computer with its own settings and tools.",
    );
    await expect(sheet.getByTestId("connect-agent-background")).toContainText(
      "Checks run Claude Code in the background on your Claude plan or API key.",
    );
    await expect(sheet.getByTestId("connect-agent-background-details")).toHaveText(
      "Only while no AI model is set up here: nothing opens, no chat is added, and a check works only through IncarnaMind.",
    );
    await both(app, window, "background-connect-sheet", async () => {
      await expect(sheet.getByTestId("connect-agent-note-run")).toHaveText(
        "在笔记里提问时，Claude Code 会在这台电脑上按自己的设置和工具运行。",
      );
      await expect(sheet.getByTestId("connect-agent-background")).toContainText(
        "核对会在后台运行 Claude Code，用你的 Claude 订阅或 API 密钥。",
      );
      await expect(sheet.getByTestId("connect-agent-background-details")).toHaveText(
        "只在没设置 AI 模型时这样运行：不打开窗口，也不新增对话，核对只通过 IncarnaMind 工作。",
      );
    });
  } finally {
    await app.close();
  }
});

test("with no model, a press checks the Note on the User's own Codex in the background; Stop ends it and the server it started; a stopped or failed run says why; a Codex that can't be held to the check's Tools keeps the link, and one signed out says so and offers its app; connecting it says what it reads", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    ownCodex: programAt(bin, "codex"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await catchCopies(window);
    await setWindowSize(app, window, 1440, 900);
    const { folderId, pairingId } = await connected(window, "codex");
    const first = await writeNote(
      window,
      "Harbour notes",
      [
        { text: "The harbour handled 1,240 ship calls in 2025." },
        { text: "Harbour pilots went on strike in July." },
      ],
      { folderId },
    );
    await open(window, first);
    const asked = window.getByTestId("checks-asked");

    // While it runs the button and the card's line name Codex, with Stop; Stop ends Codex and the server it started.
    await nextRun("wait");
    await checkNote(window);
    const button = noteCheck(window);
    await expect(button).toHaveAttribute("data-state", "checking");
    await expect(button).toHaveAttribute("title", "Checking this note in Codex.");
    await pointAndClick(window, button);
    await expect(asked).toHaveText("Checking this note in Codex.");
    const stop = window.getByTestId("note-check-stop");
    await expect(stop).toHaveAccessibleName("Stop");
    await both(app, window, "codex-running", async () => {
      await expect(asked).toHaveText("Codex 正在核对这篇笔记。");
    });
    await expect.poll(() => existsSync(join(bin, "pids"))).toBe(true);
    const pids = (await readFile(join(bin, "pids"), "utf8")).split(" ").map(Number);
    await pointAndClick(window, stop);
    await expect(asked).toHaveCount(0);
    await expect.poll(() => pids.filter(processRunning)).toEqual([]);
    await expect(window.locator('[data-testid="claim-mark"]')).toHaveCount(0);

    // One press, and its marks land; nothing opens and nothing is copied.
    await nextRun("check");
    await checkNote(window);
    await expect(window.locator('[data-testid="claim-mark"]')).toHaveCount(2);
    await expect(asked).toHaveCount(0);
    expect(await urlsOpened(app)).toEqual([]);
    await expectRulesInstructed();
    expect(await copied(window)).toBe("");

    // A plan's limit, which Codex tells by its sentence alone, and a run its watch stopped, say why.
    const second = await writeNote(
      window,
      "Harbour notes, second draft",
      [{ text: "Dredging of the north channel finished in March 2025." }],
      { folderId },
    );
    await open(window, second);
    await nextRun("config-read-fail");
    await checkNote(window);
    await expect(asked).toHaveText(
      "The settings of Codex couldn’t be read, so the check didn’t start. Try again.",
    );
    await expect(window.getByTestId("checks-asked-line-ask")).toHaveText("Try again");
    await test.info().attach("codex-settings-unreadable-en", {
      body: await window.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
    await both(app, window, "codex-settings-unreadable", async () => {
      await expect(asked).toHaveText("无法读取 Codex 的设置，核对没有开始。再试一次。");
      await test.info().attach("codex-settings-unreadable-zh-CN", {
        body: await window.screenshot({ animations: "disabled" }),
        contentType: "image/png",
      });
    });
    await nextRun("limit");
    await pointAndClick(window, window.getByTestId("checks-asked-line-ask"));
    await expect(asked).toHaveText(/^Your Codex plan has reached its limit\. It resets .+$/);
    await both(app, window, "codex-plan-limit", async () => {
      await expect(asked).toHaveText(/^你的 Codex 订阅已达用量上限。重置时间：.+$/);
    });
    await nextRun("outside");
    await pointAndClick(window, window.getByTestId("checks-asked-line-ask"));
    await expect(asked).toHaveText(
      "Codex asked to act outside this check and was stopped. Open the check in Codex.",
    );
    await both(app, window, "codex-outside", async () => {
      await expect(asked).toHaveText(
        "Codex 要执行这次核对以外的操作，已停止。在 Codex 中打开这次核对。",
      );
    });
    // Its one action opens the check in the User's app, by its link.
    await expect(window.getByTestId("checks-asked-line-ask")).toHaveText(
      "Ask ChatGPT app and Codex",
    );
    await pointAndClick(window, window.getByTestId("checks-asked-line-ask"));
    await expect.poll(() => urlsOpened(app)).toHaveLength(1);
    expect((await urlsOpened(app))[0]).toMatch(/^codex:\/\/new\?prompt=/);

    // Another agent picked from that line still checks in the background, as it can.
    const third = await writeNote(
      window,
      "Harbour notes, third draft",
      [{ text: "The harbour handled 1,240 ship calls in 2025." }],
      { folderId },
    );
    await open(window, third);
    await nextRun("outside");
    await checkNote(window);
    await expect(asked).toHaveText(
      "Codex asked to act outside this check and was stopped. Open the check in Codex.",
    );
    const claudeCode = await window.evaluate(async (folderId) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const made = await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folderId],
      });
      return made.pairing.id;
    }, folderId);
    await nextRun("check");
    await pointAndClick(window, window.getByTestId("checks-asked-line-others"));
    await pointAndClick(window, window.getByRole("menuitem", { name: "Check with Claude Code" }));
    await expect(window.locator('[data-testid="claim-mark"]')).toHaveCount(1);
    expect(await urlsOpened(app)).toHaveLength(1);
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.disconnectAgent(id);
    }, claudeCode);

    // A Codex that can't be held to the check's Tools keeps the link, with no line saying so; one signed out says so and offers its app (#4995).
    for (const [mode, opened] of [
      ["extra-tool", 2],
      ["signed-out", 3],
    ] as const) {
      const note = await writeNote(
        window,
        `Harbour notes, ${mode}`,
        [{ text: "The harbour master retired in 2024." }],
        {
          folderId,
        },
      );
      await open(window, note);
      await nextRun(mode);
      await checkNote(window);
      if (mode === "signed-out") {
        await expect(asked).toContainText("Codex isn’t signed in on this computer.");
        expect(await urlsOpened(app)).toHaveLength(opened - 1);
        await pointAndClick(window, window.getByTestId("checks-asked-line-app"));
      }
      await expect.poll(() => urlsOpened(app)).toHaveLength(opened);
      // The press opens no card: its line is read from the card, opened as the User would.
      await expect(noteCheck(window)).not.toContainText("stopped");
      await checkCard(window);
      await expect(asked).toBeVisible();
      await expect(asked).not.toContainText("stopped");
      await window.keyboard.press("Escape");
    }

    // A connection made before asks once, and says Codex reads the User's own instructions file.
    const older = await writeNote(
      window,
      "Harbour notes, made before",
      [{ text: "The ferry runs hourly." }],
      {
        folderId,
      },
    );
    await open(window, older);
    madeBefore();
    await nextRun("check");
    await checkNote(window);
    const dialog = window.getByTestId("consent-dialog");
    await expect(dialog).toBeVisible();
    const codexDetails = dialog.getByTestId("consent-details");
    await expect(codexDetails).not.toHaveAttribute("open", "");
    await pointAndClick(window, codexDetails.locator("summary"));
    await expect(dialog.getByTestId("consent-codex-note")).toHaveText(
      "In these runs Codex also reads your own instructions file, AGENTS.md in your Codex folder (or AGENTS.override.md, if you have one).",
    );
    await both(app, window, "codex-consent", async () => {
      await expect(dialog.getByTestId("consent-codex-note")).toHaveText(
        "这样运行时，Codex 也会读取你自己的说明文件，即 Codex 文件夹里的 AGENTS.md（如有 AGENTS.override.md，则改读它）。",
      );
    });
    await pointAndClick(window, dialog.getByTestId("consent-allow"));
    await expect(window.locator('[data-testid="claim-mark"]')).toHaveCount(1);

    // Connecting it says what runs, on what, and what it reads of the User's own.
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.disconnectAgent(id);
    }, pairingId);
    const settings = await openSettings(window, "ai");
    await (await agentsToConnect(settings))
      .locator('[data-client="codex"]')
      .getByTestId("agent-connect")
      .click();
    const sheet = window.getByTestId("connect-agent-dialog");
    await sheet.getByTestId("connect-agent-details").locator("summary").first().click();
    await expect(sheet.getByTestId("connect-agent-note-run")).toHaveText(
      "When you ask in a note, Codex runs on this computer with its own settings and tools.",
    );
    await expect(sheet.getByTestId("connect-agent-background-codex")).toHaveText(
      "Checks run Codex in the background on your ChatGPT plan or API key. Only while no AI model is set up here: nothing opens, no chat is added, and it may use only IncarnaMind, which stops it at anything else. In these runs Codex also reads your own instructions file, AGENTS.md in your Codex folder (or AGENTS.override.md, if you have one).",
    );
    await both(app, window, "codex-connect-sheet", async () => {
      await expect(sheet.getByTestId("connect-agent-note-run")).toHaveText(
        "在笔记里提问时，Codex 会在这台电脑上按自己的设置和工具运行。",
      );
      await expect(sheet.getByTestId("connect-agent-background-codex")).toHaveText(
        "核对在后台运行你的 Codex，用你的 ChatGPT 订阅或 API 密钥。只在没设置 AI 模型时这样运行：不打开窗口，也不新增对话。它只能使用 IncarnaMind，做其他事会被 IncarnaMind 停下。这样运行时，Codex 也会读取你自己的说明文件，即 Codex 文件夹里的 AGENTS.md（如有 AGENTS.override.md，则改读它）。",
      );
    });
  } finally {
    await app.close();
  }
});

import { chmod, realpath, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { translate } from "../src/shared/i18n";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  interceptOpenExternal,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  toggleConversationFromPageMenu,
  urlsOpened,
  writeNote,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-ins start from shell scripts.");

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
  await writeFile(
    join(bin, "codex"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeCodex.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "codex"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const nextMode = (mode: string) => writeFile(join(bin, "mode"), mode);
const stepTo = (n: number) => writeFile(join(bin, "mode.step"), String(n));

async function openNoteById(window: Page, mindId: string): Promise<void> {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

async function ensurePanelOpen(window: Page) {
  const group = window.locator('[data-testid="tab-group"][data-focused]');
  const panel = group.getByTestId("note-ask-panel");
  if ((await panel.count()) === 0) {
    await toggleConversationFromPageMenu(window, group);
  }
  await expect(panel).toBeVisible();
  return panel;
}

test("blank conversation sign-in failure keeps both sent turns Not sent and typed draft across reload (before and after sign-in returns) and restart, in EN and ZH", async () => {
  test.setTimeout(180_000);
  const launch = async () => {
    const launched = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    await acceptPlainTextKeys(launched.window);
    await dismissChatSetup(launched.window);
    await setWindowSize(launched.app, launched.window, 1200, 760);
    return launched;
  };
  let running = await launch();
  try {
    const report = join(sources, "Schedule.md");
    await writeFile(report, "# Schedule\n\nMorning ferry leaves at 07:40.\n");
    const folderId = await running.window.evaluate(async (path) => {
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
    await expectReadyDocuments(running.window, 1);

    const noteId = await writeNote(
      running.window,
      "Ferry brief",
      [{ text: "North quay has 42 boats." }],
      { folderId },
    );
    await openNoteById(running.window, noteId);

    const first = "First request while signed out";
    const second = "Second queued while sign-in pending";
    const third = "Third typed draft";

    const group = () => running.window.locator('[data-testid="tab-group"][data-focused]');
    const box = () => group().getByTestId("note-ask-box");
    const input = () => box().getByTestId("note-ask-input");

    await stepTo(0);
    await nextMode("signed-out-gated");

    await pointAndClick(running.window, input());
    await running.window.keyboard.type(first);
    await running.window.keyboard.press("Enter");
    await expect(box().getByTestId("note-ask-stop")).toBeVisible();

    await pointAndClick(running.window, input());
    await running.window.keyboard.type(second);
    await running.window.keyboard.press("Enter");
    await expect(box().getByTestId("note-ask-panel")).toBeVisible();
    await expect(box().getByTestId("note-column-held")).toBeVisible();

    await pointAndClick(running.window, input());
    await running.window.keyboard.type(third);
    await expect(input()).toHaveValue(third);

    await running.window.reload();
    await expect(frontMind(running.window)).toHaveAttribute("data-mind-id", noteId, {
      timeout: 20_000,
    });
    await expect(input()).toHaveValue(third, { timeout: 20_000 });
    await expect(box().getByTestId("note-ask-pill")).toHaveAttribute("data-state", "working", {
      timeout: 20_000,
    });
    const beforeFailPanel = await ensurePanelOpen(running.window);
    await expect(beforeFailPanel.getByTestId("note-conversation-body")).toContainText(first);
    await expect(beforeFailPanel.getByTestId("note-conversation-body")).toContainText(second);
    await expect(beforeFailPanel.getByTestId("note-column-held")).toBeVisible();

    await stepTo(1);
    await expect(box().getByTestId("note-ask-problem")).toContainText(
      "Claude Code isn’t signed in on this computer.",
      { timeout: 20_000 },
    );
    await expect(box().getByTestId("note-ask-sign-in")).toBeVisible();
    await expect(input()).toHaveValue(third);

    const checkNotSent = async (lang: "en" | "zh-CN") => {
      await setLanguage(running.window, lang);
      const panel = await ensurePanelOpen(running.window);
      const body = panel.getByTestId("note-conversation-body");
      await expect(body).toContainText(first);
      await expect(body).toContainText(second);
      const notSentRows = panel.getByTestId("note-column-not-sent");
      await expect(notSentRows).toHaveCount(2);
      await expect(notSentRows.first().locator(".note-column-sent-word")).toHaveText(
        lang === "en" ? "Not sent" : "未发送",
      );
      await expect(notSentRows.nth(1).locator(".note-column-sent-word")).toHaveText(
        lang === "en" ? "Not sent" : "未发送",
      );
      await expect(box().getByTestId("note-ask-problem")).toContainText(
        lang === "en"
          ? "Claude Code isn’t signed in on this computer."
          : "Claude Code 尚未在这台电脑上登录。",
      );
      await expect(box().getByTestId("note-ask-sign-in")).toBeVisible();
    };

    await checkNotSent("en");
    await checkNotSent("zh-CN");
    await setLanguage(running.window, "en");

    await running.window.reload();
    await expect(frontMind(running.window)).toHaveAttribute("data-mind-id", noteId, {
      timeout: 20_000,
    });
    await expect(input()).toHaveValue(third, { timeout: 20_000 });
    await checkNotSent("en");
    await checkNotSent("zh-CN");
    await setLanguage(running.window, "en");

    await running.app.close();
    running = await launch();
    await openNoteById(running.window, noteId);
    await checkNotSent("en");
    await checkNotSent("zh-CN");
  } finally {
    await running.app.close();
  }
});

test("blank conversation B's sign-in failure never leaks into stored conversation A, and B's Send uses B's id across reload and restart, in EN and ZH", async () => {
  test.setTimeout(180_000);
  const launch = async () => {
    const launched = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    await acceptPlainTextKeys(launched.window);
    await dismissChatSetup(launched.window);
    await setWindowSize(launched.app, launched.window, 1200, 760);
    return launched;
  };
  let running = await launch();
  try {
    const report = join(sources, "Schedule.md");
    await writeFile(report, "# Schedule\n\nMorning ferry leaves at 07:40.\n");
    const folderId = await running.window.evaluate(async (path) => {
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
    await expectReadyDocuments(running.window, 1);

    const noteId = await writeNote(
      running.window,
      "Harbour ledger",
      [{ text: "North quay has 42 boats." }],
      { folderId },
    );
    await openNoteById(running.window, noteId);
    const group = () => running.window.locator('[data-testid="tab-group"][data-focused]');
    const box = () => group().getByTestId("note-ask-box");
    const input = () => box().getByTestId("note-ask-input");

    await nextMode("explain");
    await pointAndClick(running.window, input());
    await running.window.keyboard.type("Question in A");
    await running.window.keyboard.press("Enter");
    await expect(group().getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
      timeout: 20_000,
    });

    const panelA = await ensurePanelOpen(running.window);
    await expect(panelA.getByTestId("note-conversation-body")).toContainText("Question in A");

    // Restart so Claude Code's cached preflight from A (#4088) is cleared before B tests sign-in failure.
    await running.app.close();
    running = await launch();
    await openFromAllByKey(running.window, `mind:${noteId}`);
    const panel = await ensurePanelOpen(running.window);
    await expect(panel.getByTestId("note-conversation-body")).toContainText("Question in A");

    await pointAndClick(running.window, panel.getByTestId("conversation-new-button"));
    await expect(panel.getByTestId("note-conversation-body")).not.toContainText("Question in A");

    await stepTo(0);
    await nextMode("signed-out-gated");
    const signedOutAt = new Date(Date.now() + 2000);
    await utimes(join(bin, "claude"), signedOutAt, signedOutAt);
    await pointAndClick(running.window, input());
    await running.window.keyboard.type("First in B");
    await running.window.keyboard.press("Enter");
    await expect(box().getByTestId("note-ask-stop")).toBeVisible();
    await pointAndClick(running.window, input());
    await running.window.keyboard.type("Follow-up in B");
    await running.window.keyboard.press("Enter");
    await expect(panel.getByTestId("note-column-held")).toBeVisible();
    await stepTo(1);
    await expect(panel.getByTestId("note-column-not-sent")).toHaveCount(2, { timeout: 20_000 });

    const pickFromHistory = async (label: string) => {
      const openPanel = await ensurePanelOpen(running.window);
      await pointAndClick(running.window, openPanel.getByTestId("conversation-history-button"));
      const popover = running.window.getByTestId("note-history-popover");
      await expect(popover).toBeVisible();
      await pointAndClick(
        running.window,
        popover
          .getByTestId("note-history-row")
          .filter({ hasText: label })
          .first()
          .getByTestId("note-history-row-pick"),
      );
    };

    const verifyCleanA = async () => {
      const openPanel = await ensurePanelOpen(running.window);
      const body = openPanel.getByTestId("note-conversation-body");
      await expect(body).toContainText("Question in A");
      await expect(body).not.toContainText("First in B");
      await expect(body).not.toContainText("Follow-up in B");
      await expect(openPanel.getByTestId("note-column-not-sent")).toHaveCount(0);
    };

    await pickFromHistory("Question in A");
    await verifyCleanA();

    await running.window.reload();
    await expect(frontMind(running.window)).toHaveAttribute("data-mind-id", noteId, {
      timeout: 20_000,
    });
    await verifyCleanA();

    await pickFromHistory("First in B");
    const panelB = await ensurePanelOpen(running.window);
    await expect(panelB.getByTestId("note-column-not-sent")).toHaveCount(2);
    await nextMode("explain");
    await pointAndClick(
      running.window,
      panelB.getByTestId("note-column-not-sent").first().getByTestId("note-column-send"),
    );
    await expect(panelB.getByTestId("note-column-reply").last()).toContainText(
      "It counts the ship calls",
      { timeout: 20_000 },
    );
    await expect(panelB.getByTestId("note-column-not-sent")).toHaveCount(1);
    await setLanguage(running.window, "zh-CN");
    await expect(
      panelB.getByTestId("note-column-not-sent").locator(".note-column-sent-word"),
    ).toHaveText("未发送");
    await setLanguage(running.window, "en");

    await running.app.close();
    running = await launch();
    await openNoteById(running.window, noteId);
    await pickFromHistory("Question in A");
    await verifyCleanA();
    await pickFromHistory("Follow-up in B");
    const restartedB = await ensurePanelOpen(running.window);
    await expect(restartedB.getByTestId("note-conversation-body")).toContainText("First in B");
    await expect(restartedB.getByTestId("note-conversation-body")).toContainText("Follow-up in B");
    await expect(restartedB.getByTestId("note-conversation-body")).not.toContainText(
      "Question in A",
    );
    await expect(restartedB.getByTestId("note-column-not-sent")).toHaveCount(1);
  } finally {
    await running.app.close();
  }
});

test("usage limit with a queued follow-up shows Not sent on the first row and keeps key, reset time, and both actions across draft edit, reload, and restart, in EN and ZH", async () => {
  test.setTimeout(180_000);
  const launch = async () => {
    const launched = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    await acceptPlainTextKeys(launched.window);
    await dismissChatSetup(launched.window);
    await setWindowSize(launched.app, launched.window, 1200, 760);
    return launched;
  };
  let running = await launch();
  try {
    const report = join(sources, "Schedule.md");
    await writeFile(report, "# Schedule\n\nMorning ferry leaves at 07:40.\n");
    const folderId = await running.window.evaluate(async (path) => {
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
    await expectReadyDocuments(running.window, 1);

    const noteId = await writeNote(
      running.window,
      "October ferry brief",
      [{ text: "The north quay holds 42 boats." }],
      { folderId },
    );
    await openNoteById(running.window, noteId);
    const group = () => running.window.locator('[data-testid="tab-group"][data-focused]');
    const box = () => group().getByTestId("note-ask-box");
    const input = () => box().getByTestId("note-ask-input");

    const resetsAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    await writeFile(join(bin, "mode.limit"), JSON.stringify({ kind: "key", resetsAt }));
    await stepTo(0);
    await nextMode("limit-gated");

    const first = "Make it shorter";
    const followUp = "And add a title";
    await pointAndClick(running.window, input());
    await running.window.keyboard.type(first);
    await running.window.keyboard.press("Enter");
    await expect(box().getByTestId("note-ask-stop")).toBeVisible();

    await pointAndClick(running.window, input());
    await running.window.keyboard.type(followUp);
    await running.window.keyboard.press("Enter");
    const panel = box().getByTestId("note-ask-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("note-column-held")).toBeVisible();

    await stepTo(1);
    const checkLimitState = async (lang: "en" | "zh-CN") => {
      await setLanguage(running.window, lang);
      const openPanel = await ensurePanelOpen(running.window);
      const firstRow = openPanel.getByTestId("note-column-turn").first();
      const secondRow = openPanel.getByTestId("note-column-turn").nth(1);
      await expect(firstRow.locator(".note-column-sent-word")).toHaveText(
        lang === "en" ? "Not sent" : "未发送",
        { timeout: 20_000 },
      );
      await expect(
        secondRow.getByTestId("note-column-not-sent").locator(".note-column-sent-word"),
      ).toHaveText(lang === "en" ? "Not sent" : "未发送");
      const problem = firstRow.getByTestId("note-ask-problem");
      await expect(problem).toContainText(
        lang === "en"
          ? "Your Claude Code API key has reached its limit."
          : "Claude Code API 密钥已达用量上限。",
      );
      await expect(problem).toContainText(lang === "en" ? /Resets/ : "将于 ");
      await expect(problem.getByTestId("note-ask-settings-ai")).toBeVisible();
      await expect(problem.getByTestId("note-ask-try-again")).toBeVisible();
    };

    await expect(input()).toHaveValue(first, { timeout: 20_000 });
    await checkLimitState("en");

    await pointAndClick(
      running.window,
      panel.getByTestId("note-column-not-sent").getByTestId("note-column-edit"),
    );
    await expect(input()).toHaveValue(followUp);
    await expect(input()).toBeFocused();
    await running.window.keyboard.type(" please");
    await expect(input()).toHaveValue(`${followUp} please`);
    await checkLimitState("en");
    await checkLimitState("zh-CN");
    await setLanguage(running.window, "en");

    await running.window.reload();
    await expect(frontMind(running.window)).toHaveAttribute("data-mind-id", noteId, {
      timeout: 20_000,
    });
    await checkLimitState("en");
    await checkLimitState("zh-CN");
    await setLanguage(running.window, "en");

    await running.app.close();
    running = await launch();
    await openNoteById(running.window, noteId);
    await checkLimitState("en");
    await checkLimitState("zh-CN");
  } finally {
    await running.app.close();
  }
});

test("unseen other-Note notices across Claude Code and Codex survive reload and restart, clear when opening a Note from the sidebar, and open their own Note and conversation, in EN and ZH", async () => {
  test.setTimeout(180_000);
  const launch = async () => {
    const launched = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      ownCodex: join(bin, "codex"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    await acceptPlainTextKeys(launched.window);
    await dismissChatSetup(launched.window);
    await setWindowSize(launched.app, launched.window, 1280, 780);
    return launched;
  };
  let running = await launch();
  try {
    const reportA = join(sources, "Harbour.md");
    const reportB = join(sources, "Pier.md");
    await writeFile(reportA, "# Harbour\n\nMorning ferry leaves at 07:40.\n");
    await writeFile(reportB, "# Pier\n\nSouth pier holds 19 boats.\n");
    const folders = await running.window.evaluate(
      async ({ a, b }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folderA = await bridge.createLibraryGroup({ name: "Claude Folder", description: "" });
        const folderB = await bridge.createLibraryGroup({ name: "Codex Folder", description: "" });
        await bridge.addDocuments([a], { groupId: folderA.id });
        await bridge.addDocuments([b], { groupId: folderB.id });
        await bridge.setAgentsEnabled(true);
        await bridge.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folderA.id],
          propose: true,
        });
        await bridge.connectAgent({
          name: "ChatGPT app and Codex",
          client: "codex",
          folderIds: [folderB.id],
          propose: true,
        });
        return { folderA: folderA.id, folderB: folderB.id };
      },
      { a: reportA, b: reportB },
    );
    await expectReadyDocuments(running.window, 2);

    const noteA = await writeNote(
      running.window,
      "Harbour brief",
      [{ text: "North quay details." }],
      { folderId: folders.folderA },
    );
    const noteB = await writeNote(
      running.window,
      "Pier report",
      [{ text: "South pier details." }],
      { folderId: folders.folderB },
    );
    const noteC = await writeNote(running.window, "Winter agenda", [{ text: "Meeting notes." }], {
      folderId: folders.folderA,
    });

    const group = () => running.window.locator('[data-testid="tab-group"][data-focused]');
    const input = () => group().getByTestId("note-ask-input");
    const otherRows = () => group().getByTestId("note-ask-other-note");

    await stepTo(0);
    await nextMode("explain-gated");
    await openNoteById(running.window, noteA);
    await pointAndClick(running.window, input());
    await running.window.keyboard.type("Explain harbour crossing");
    await running.window.keyboard.press("Enter");
    await expect(group().getByTestId("note-ask-stop")).toBeVisible();

    await openNoteById(running.window, noteB);
    await pointAndClick(running.window, input());
    await running.window.keyboard.type("Check pier capacity");
    await running.window.keyboard.press("Enter");
    const consent = running.window.getByTestId("consent-dialog");
    await expect(consent).toBeVisible({ timeout: 20_000 });
    await pointAndClick(running.window, consent.getByTestId("consent-allow"));
    await expect(group().getByTestId("note-ask-stop")).toBeVisible({ timeout: 20_000 });

    await openNoteById(running.window, noteC);
    await stepTo(1);

    const expectBothNotices = async () => {
      await expect(otherRows()).toHaveCount(2, { timeout: 20_000 });
      const texts = await otherRows().allInnerTexts();
      expect(texts.some((text) => text.startsWith("Harbour brief"))).toBe(true);
      expect(texts.some((text) => text.startsWith("Pier report"))).toBe(true);
    };

    await expectBothNotices();
    await pointAndClick(running.window, input());
    await running.window.keyboard.type("Draft on Winter agenda");
    await expectBothNotices();
    await setLanguage(running.window, "zh-CN");
    await expectBothNotices();
    await setLanguage(running.window, "en");

    await running.window.reload();
    await expect(frontMind(running.window)).toHaveAttribute("data-mind-id", noteC, {
      timeout: 20_000,
    });
    await expectBothNotices();

    await running.app.close();
    running = await launch();
    await openNoteById(running.window, noteC);
    await expectBothNotices();

    await openNoteById(running.window, noteA);
    await openNoteById(running.window, noteC);
    await expect(otherRows()).toHaveCount(1, { timeout: 20_000 });
    await expect(otherRows().first()).toContainText("Pier report");

    await running.window.reload();
    await expect(frontMind(running.window)).toHaveAttribute("data-mind-id", noteC, {
      timeout: 20_000,
    });
    await expect(otherRows()).toHaveCount(1, { timeout: 20_000 });
    await expect(otherRows().first()).toContainText("Pier report");

    await pointAndClick(
      running.window,
      otherRows().first().getByTestId("note-ask-other-note-reply"),
    );
    await expect(frontMind(running.window)).toHaveAttribute("data-mind-id", noteB, {
      timeout: 20_000,
    });
    const codexPanel = group().getByTestId("note-ask-panel");
    await expect(codexPanel).toBeVisible({ timeout: 20_000 });
    await expect(codexPanel.getByTestId("note-conversation-body")).toContainText(
      "Check pier capacity",
    );

    await running.app.close();
    running = await launch();
    await openNoteById(running.window, noteC);
    await expect(otherRows()).toHaveCount(0);
  } finally {
    await running.app.close();
  }
});

test("installed program with failing version probe says unreachable, and removed program says missing on both Ask and Check without opening a link in EN and ZH (#4243, #4260)", async () => {
  test.setTimeout(180_000);
  const launch = async () => {
    const launched = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    await interceptOpenExternal(launched.app);
    await acceptPlainTextKeys(launched.window);
    await dismissChatSetup(launched.window);
    await setWindowSize(launched.app, launched.window, 1200, 760);
    return launched;
  };
  const running = await launch();
  try {
    const report = join(sources, "Schedule.md");
    await writeFile(report, "# Schedule\n\nMorning ferry leaves at 07:40.\n");
    const folderId = await running.window.evaluate(async (path) => {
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
    await expectReadyDocuments(running.window, 1);

    const noteId = await writeNote(
      running.window,
      "Harbour brief",
      [{ text: "The morning ferry leaves at 07:40." }],
      { folderId },
    );
    await openNoteById(running.window, noteId);
    const group = () => running.window.locator('[data-testid="tab-group"][data-focused]');
    const input = () => group().getByTestId("note-ask-input");
    await expect(input()).toBeVisible({ timeout: 20_000 });

    // 1. Binary stays on disk, but its --version probe fails: both Ask and Check report
    //    "can’t be reached right now" / "暂时无法连接", never "isn’t installed" (#4260 #2).
    await nextMode("missing");

    const expectAskProblem = async (
      lang: "en" | "zh-CN",
      requestText: string,
      key: "noteAsk.problem.unreachable" | "noteAsk.problem.missing",
      forbidden: string,
    ) => {
      await setLanguage(running.window, lang);
      await pointAndClick(running.window, input());
      await input().fill(requestText);
      await running.window.keyboard.press("Enter");
      const pill = group().locator('[data-testid="note-ask-pill"][data-state="failed"]');
      await expect(pill).toContainText(translate(lang, key, { agent: "Claude Code" }));
      await expect(pill).not.toContainText(forbidden);
      expect(
        (await urlsOpened(running.app)).filter((url) => url.startsWith("claude-cli://")),
      ).toHaveLength(0);
      await expect(input()).toHaveValue(requestText);
      await expect(
        group().locator('[data-testid="note-ask-pill"][data-state="working"]'),
      ).toHaveCount(0);
      const panel = await ensurePanelOpen(running.window);
      await expect(panel.getByTestId("note-column-working")).toHaveCount(0);
      const row = panel.getByTestId("note-column-turn").filter({ hasText: requestText });
      await expect(row).toHaveCount(1);
      await expect(
        row.getByTestId("note-column-not-sent").locator(".note-column-sent-word"),
      ).toHaveText(lang === "en" ? "Not sent" : "未发送");
    };

    const expectCheckProblem = async (
      lang: "en" | "zh-CN",
      key: "agents.ownCheck.problem.unreachable" | "noteAsk.problem.missing",
      forbidden: string,
    ) => {
      await setLanguage(running.window, lang);
      const checkBtn = group().getByTestId("note-check");
      await expect(checkBtn).toBeVisible();
      const stateBefore = await checkBtn.getAttribute("data-state");
      await pointAndClick(running.window, checkBtn);
      const line = running.window.getByTestId("checks-asked");
      if (stateBefore === "check") {
        await expect(checkBtn).toHaveAttribute("data-state", "failed", { timeout: 15_000 });
        if ((await line.count()) === 0) {
          await pointAndClick(running.window, checkBtn);
        }
      }
      await expect(line).toBeVisible({ timeout: 15_000 });
      await expect(line).toContainText(translate(lang, key, { agent: "Claude Code" }));
      await expect(line).not.toContainText(forbidden);
      expect(
        (await urlsOpened(running.app)).filter((url) => url.startsWith("claude-cli://")),
      ).toHaveLength(0);
      await running.window.keyboard.press("Escape");
      await expect(line).toHaveCount(0);
    };

    await expectAskProblem(
      "en",
      "Check the morning timetable",
      "noteAsk.problem.unreachable",
      "isn’t installed",
    );
    await expectCheckProblem("en", "agents.ownCheck.problem.unreachable", "isn’t installed");
    await expectAskProblem(
      "zh-CN",
      "检查早班渡轮时刻表",
      "noteAsk.problem.unreachable",
      "尚未安装",
    );
    await expectCheckProblem("zh-CN", "agents.ownCheck.problem.unreachable", "尚未安装");

    await running.window.reload();
    await expect(frontMind(running.window)).toHaveAttribute("data-mind-id", noteId, {
      timeout: 20_000,
    });
    const panel = await ensurePanelOpen(running.window);
    await expect(panel.getByTestId("note-column-working")).toHaveCount(0);
    await expect(panel.getByTestId("note-column-not-sent")).toHaveCount(2);

    // 2. Remove the binary from disk after it was seen installed: both Ask and Check report
    //    missing ("isn’t installed") without falling back to a link (#4243, #4260 #3).
    await unlink(join(bin, "claude"));
    await expectAskProblem(
      "en",
      "Ask after uninstall",
      "noteAsk.problem.missing",
      "can’t be reached",
    );
    await expectAskProblem("zh-CN", "卸载后提问", "noteAsk.problem.missing", "暂时无法连接");
    await expectCheckProblem("en", "noteAsk.problem.missing", "can’t be reached");
    await expectCheckProblem("zh-CN", "noteAsk.problem.missing", "暂时无法连接");
  } finally {
    await running.app.close();
  }
});

test("an unchecked saved quote shows why it was not sent in English and Chinese", async () => {
  const running = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await acceptPlainTextKeys(running.window);
    await dismissChatSetup(running.window);
    const { folderId, pairingId } = await running.window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Notes", description: "" });
      await bridge.setAgentsEnabled(true);
      const { pairing } = await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      await bridge.allowDataFlow("agents", `agent:${pairing.id}`);
      await bridge.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
      return { folderId: folder.id, pairingId: pairing.id };
    });
    const noteId = await writeNote(running.window, "Brief", [{ text: "A sentence." }], {
      folderId,
    });
    await openNoteById(running.window, noteId);
    const result = await running.window.evaluate(
      async ({ mindId, pairingId }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return bridge.askInNote({
          mindId,
          pairingId,
          words: "Fix this sentence with its saved quote.",
          quoteCheck: { kind: "unverifiable" },
        });
      },
      { mindId: noteId, pairingId },
    );
    expect(result.kind).toBe("problem");
    await running.window.reload();
    await expect(frontMind(running.window)).toHaveAttribute("data-mind-id", noteId);
    const panel = await ensurePanelOpen(running.window);
    await expect(panel.getByTestId("note-column-unsent-problem")).toHaveText(
      "This request can’t be checked any more. Ask again from the sentence.",
    );
    await setLanguage(running.window, "zh-CN");
    await expect(panel.getByTestId("note-column-unsent-problem")).toHaveText(
      "无法再核对这条请求，请从原句重新发起。",
    );
  } finally {
    await running.app.close();
  }
});

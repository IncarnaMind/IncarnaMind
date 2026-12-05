import { chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  sidebarFolder,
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

async function openNoteInFolder(window: Page, folderName: string, mindId: string): Promise<void> {
  const folderRow = sidebarFolder(window, folderName).getByTestId("folder-row");
  if ((await folderRow.getAttribute("aria-expanded")) !== "true") {
    await pointAndClick(window, folderRow);
  }
  await pointAndClick(
    window,
    window.locator(`[data-testid="mind-row"][data-mind-id="${mindId}"]`).first(),
  );
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

test("preflight sign-in failure preserves both sent messages in the conversation and keeps the typed draft, in EN and ZH", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1200, 760);
    const report = join(sources, "Schedule.md");
    await writeFile(report, "# Schedule\n\nMorning ferry leaves at 07:40.\n");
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

    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      const noteId = await writeNote(
        window,
        language === "en" ? "Ferry brief" : "渡轮简报",
        [{ text: "North quay has 42 boats." }],
        { folderId },
      );
      await openNoteInFolder(window, "Kestrel Bay", noteId);
      const group = window.locator('[data-testid="tab-group"][data-focused]');
      const box = group.getByTestId("note-ask-box");
      const input = box.getByTestId("note-ask-input");

      await stepTo(0);
      await nextMode("signed-out-gated");
      const first = `First request ${language}`;
      const second = `Second queued ${language}`;
      const third = `Third typed draft ${language}`;

      await pointAndClick(window, input);
      await window.keyboard.type(first);
      await window.keyboard.press("Enter");
      await expect(box.getByTestId("note-ask-stop")).toBeVisible();

      await pointAndClick(window, input);
      await window.keyboard.type(second);
      await window.keyboard.press("Enter");

      await pointAndClick(window, input);
      await window.keyboard.type(third);

      await stepTo(1);
      await expect(box.getByTestId("note-ask-problem")).toBeVisible({ timeout: 20_000 });
      await expect(input).toHaveValue(third);

      const panel = box.getByTestId("note-ask-panel");
      if ((await panel.count()) === 0) {
        await pointAndClick(window, group.getByTestId("note-ask-conversation-toggle"));
      }
      await expect(panel).toBeVisible();
      const body = panel.getByTestId("note-conversation-body");
      await expect(body).toContainText(first);
      await expect(body).toContainText(second);
      const notSentRows = panel.getByTestId("note-column-not-sent");
      await expect(notSentRows).toHaveCount(2);
      await expect(notSentRows.first().locator(".note-column-sent-word")).toHaveText(
        language === "en" ? "Not sent" : "未发送",
      );

      await input.fill("");
      await pointAndClick(window, notSentRows.first().getByTestId("note-column-edit"));
      await expect(input).toHaveValue(first);
      await input.fill("");
      while ((await notSentRows.count()) > 0) {
        await pointAndClick(window, notSentRows.first().getByTestId("note-column-discard"));
      }
      await pointAndClick(window, group.getByTestId("note-ask-conversation-toggle"));
    }
  } finally {
    await app.close();
  }
});

test("two other Notes finishing on Claude Code and Codex both keep their own rows while a third Note is open and typed in, in EN and ZH", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    ownCodex: join(bin, "codex"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1280, 780);
    const reportA = join(sources, "Harbour.md");
    const reportB = join(sources, "Pier.md");
    await writeFile(reportA, "# Harbour\n\nMorning ferry leaves at 07:40.\n");
    await writeFile(reportB, "# Pier\n\nSouth pier holds 19 boats.\n");
    const folders = await window.evaluate(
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
    await expectReadyDocuments(window, 2);

    const noteA = await writeNote(window, "Harbour brief", [{ text: "North quay details." }], {
      folderId: folders.folderA,
    });
    const noteB = await writeNote(window, "Pier report", [{ text: "South pier details." }], {
      folderId: folders.folderB,
    });
    const noteC = await writeNote(window, "Winter agenda", [{ text: "Meeting notes." }], {
      folderId: folders.folderA,
    });

    await nextMode("explain");
    await openNoteInFolder(window, "Claude Folder", noteA);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    await pointAndClick(window, input);
    await window.keyboard.type("Explain harbour crossing");
    await window.keyboard.press("Enter");
    await expect(group.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
      timeout: 20_000,
    });

    await openNoteInFolder(window, "Codex Folder", noteB);
    await pointAndClick(window, input);
    await window.keyboard.type("slow:400");
    await window.keyboard.press("Enter");
    const consent = window.getByTestId("consent-dialog");
    await expect(consent).toBeVisible({ timeout: 20_000 });
    await pointAndClick(window, consent.getByTestId("consent-allow"));
    await openNoteInFolder(window, "Claude Folder", noteC);

    const otherRows = group.getByTestId("note-ask-other-note");
    await expect(otherRows).toHaveCount(2, { timeout: 20_000 });
    const rowTextsEn = await otherRows.allInnerTexts();
    expect(rowTextsEn.some((text) => text.startsWith("Harbour brief"))).toBe(true);
    expect(rowTextsEn.some((text) => text.startsWith("Pier report"))).toBe(true);

    await pointAndClick(window, input);
    await window.keyboard.type("Draft on Winter agenda");
    await expect(otherRows).toHaveCount(2);

    await setLanguage(window, "zh-CN");
    await expect(otherRows).toHaveCount(2);
    const rowTextsZh = await otherRows.allInnerTexts();
    expect(rowTextsZh.some((text) => text.startsWith("Harbour brief"))).toBe(true);
    expect(rowTextsZh.some((text) => text.startsWith("Pier report"))).toBe(true);

    await pointAndClick(window, otherRows.first().getByTestId("note-ask-other-note-dismiss"));
    await expect(otherRows).toHaveCount(1);

    await pointAndClick(window, otherRows.first().getByTestId("note-ask-other-note-name"));
    await expect(otherRows).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("after a usage limit, Edit on a Not sent follow-up loads it into the input and editing the restored draft preserves key/reset details and actions, in EN and ZH", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1200, 760);
    const report = join(sources, "Schedule.md");
    await writeFile(report, "# Schedule\n\nMorning ferry leaves at 07:40.\n");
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

    const noteId = await writeNote(
      window,
      "October ferry brief",
      [{ text: "The north quay holds 42 boats." }],
      { folderId },
    );
    await openNoteInFolder(window, "Kestrel Bay", noteId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const box = group.getByTestId("note-ask-box");
    const input = box.getByTestId("note-ask-input");

    const resetsAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    await writeFile(join(bin, "mode.limit"), JSON.stringify({ kind: "key", resetsAt }));
    await stepTo(0);
    await nextMode("limit-gated");

    const first = "Make it shorter";
    const followUp = "And add a title";
    await pointAndClick(window, input);
    await window.keyboard.type(first);
    await window.keyboard.press("Enter");
    await expect(box.getByTestId("note-ask-stop")).toBeVisible();

    await pointAndClick(window, input);
    await window.keyboard.type(followUp);
    await window.keyboard.press("Enter");
    const panel = box.getByTestId("note-ask-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("note-column-held")).toBeVisible();

    await stepTo(1);
    const problem = panel.getByTestId("note-ask-problem");
    await expect(problem).toBeVisible({ timeout: 20_000 });
    await expect(input).toHaveValue(first);

    await pointAndClick(window, input);
    await window.keyboard.type(" right now");
    await expect(input).toHaveValue(`${first} right now`);
    await expect(problem).toContainText("Your Claude Code API key has reached its limit.");
    await expect(problem).toContainText(/Resets/);
    await expect(problem.getByTestId("note-ask-settings-ai")).toBeVisible();
    await expect(problem.getByTestId("note-ask-try-again")).toBeVisible();

    await setLanguage(window, "zh-CN");
    await expect(problem).toContainText("Claude Code API 密钥已达用量上限。");
    await expect(problem).toContainText("将于 ");
    await expect(problem.getByTestId("note-ask-settings-ai")).toBeVisible();
    await expect(problem.getByTestId("note-ask-try-again")).toBeVisible();

    await pointAndClick(window, group.getByTestId("note-ask-conversation-toggle"));
    await expect(panel).toHaveCount(0);
    const foldedProblem = box.getByTestId("note-ask-problem");
    await expect(foldedProblem).toContainText("Claude Code API 密钥已达用量上限。");
    await expect(foldedProblem.getByTestId("note-ask-settings-ai")).toBeVisible();
    await expect(foldedProblem.getByTestId("note-ask-try-again")).toBeVisible();

    await setLanguage(window, "en");
    await pointAndClick(window, group.getByTestId("note-ask-conversation-toggle"));
    await expect(panel).toBeVisible();
    await input.fill("");
    await stepTo(0);
    await nextMode("limit-gated");
    await pointAndClick(window, input);
    await window.keyboard.type(first);
    await window.keyboard.press("Enter");
    await expect(box.getByTestId("note-ask-stop")).toBeVisible();
    await pointAndClick(window, input);
    await window.keyboard.type(followUp);
    await window.keyboard.press("Enter");
    await expect(panel.getByTestId("note-column-held")).toBeVisible();
    await stepTo(1);
    const notSent = panel.getByTestId("note-column-not-sent").last();
    await expect(notSent).toBeVisible({ timeout: 20_000 });
    await expect(input).toHaveValue(first);

    await pointAndClick(window, notSent.getByTestId("note-column-edit"));
    await expect(input).toHaveValue(followUp);
    await input.fill("");
    const failedTurn = panel.getByTestId("note-column-turn").filter({ hasText: first }).last();
    await pointAndClick(window, failedTurn.getByTestId("note-column-edit"));
    await expect(input).toHaveValue(first);

    await setLanguage(window, "zh-CN");
    await input.fill("");
    await pointAndClick(window, notSent.getByTestId("note-column-edit"));
    await expect(input).toHaveValue(followUp);
  } finally {
    await app.close();
  }
});

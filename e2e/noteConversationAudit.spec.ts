import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
  toggleConversationFromPageMenu,
  writeNote,
} from "./app";
import { installProgram, programAt } from "./program";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

async function shot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`), animations: "disabled" });
}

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

const nextRun = (mode: "wait" | "limit" | "write" | "write-gated" | "explain") =>
  writeFile(join(bin, "mode"), mode);
const stepTo = (n: number) => writeFile(join(bin, "mode.step"), String(n));

async function connected(window: Page): Promise<{ folderId: string }> {
  const report = join(sources, "Harbour schedule.md");
  await writeFile(report, "# Harbour schedule\n\nMorning ferry departs at 07:40 with 42 riders.\n");
  const made = await window.evaluate(async (path) => {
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
    return { folderId: folder.id };
  }, report);
  await expectReadyDocuments(window, 1);
  return made;
}

async function openNote(window: Page, mindId: string): Promise<void> {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

test("opening a Note conversation during a run shows the request, live status and queued follow-up, and the collapsed composer shows a queued stub", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 900, 720);
    await runCommand(window, "appearance.switch", "Switch to Dark");
    const { folderId } = await connected(window);
    const ferryId = await writeNote(
      window,
      "October ferry brief",
      [{ text: "The north quay holds 42 boats and the south quay holds 19 boats." }],
      { folderId },
    );
    await openNote(window, ferryId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const box = group.getByTestId("note-ask-box");
    const input = box.getByTestId("note-ask-input");

    await nextRun("wait");
    await pointAndClick(window, input);
    await window.keyboard.type("Summarise the autumn ferry schedule");
    await window.keyboard.press("Enter");
    await expect(box.getByTestId("note-ask-stop")).toBeVisible();
    await toggleConversationFromPageMenu(window, group);
    const panel = box.getByTestId("note-ask-panel");
    await expect(panel).toBeVisible();
    await shot(window, "conv-open-running-en-dark-900");
    const immediateHeader = (await panel.getByTestId("conversation-name").textContent()) ?? "";
    const immediateBody = (await panel.getByTestId("note-conversation-body").textContent()) ?? "";

    await pointAndClick(window, input);
    await window.keyboard.type("Also compare the passenger counts");
    await window.keyboard.press("Enter");
    await expect(panel.getByTestId("note-conversation-body")).toContainText(
      "Also compare the passenger counts",
      { timeout: 15_000 },
    );
    await toggleConversationFromPageMenu(window, group);
    await expect(panel).toHaveCount(0);
    await shot(window, "conv-queued-collapsed-en-dark-900");

    await setWindowSize(app, window, 1300, 780);
    await setLanguage(window, "zh-CN");
    await runCommand(window, "appearance.switch", "切换到浅色");
    await shot(window, "conv-queued-collapsed-zh-light-1300");

    const stub = box.getByTestId("note-ask-queued-stub");
    const hasStub = (await stub.count()) > 0;
    const stubZhText = hasStub ? ((await stub.textContent()) ?? "") : "";

    await setLanguage(window, "en");
    const stubEnText = hasStub ? ((await stub.textContent()) ?? "") : "";
    await shot(window, "conv-queued-collapsed-en-light-1300");

    expect(immediateHeader, "header must not say New conversation while running").not.toBe(
      "New conversation",
    );
    expect(immediateBody, "body must not say Nothing asked yet while running").not.toContain(
      "Nothing asked yet.",
    );
    expect(immediateBody, "body must show the submitted request").toContain(
      "Summarise the autumn ferry schedule",
    );

    expect(hasStub, "collapsed composer must show queued message stub").toBe(true);
    expect(stubEnText).toContain("1 queued");
    expect(stubEnText).toContain("Also compare the passenger counts");
    expect(stubZhText).toContain("1 条排队中");
    expect(stubZhText).toContain("Also compare the passenger counts");

    await pointAndClick(window, input);
    await window.keyboard.press("Enter");
    await expect(box.getByTestId("note-ask-panel")).toBeVisible();
    await expect(box.getByTestId("note-conversation-body")).toContainText(
      "Also compare the passenger counts",
    );

    await toggleConversationFromPageMenu(window, group);
    await expect(box.getByTestId("note-ask-panel")).toHaveCount(0);
    await pointAndClick(window, stub);
    await expect(box.getByTestId("note-ask-panel")).toBeVisible();

    await pointAndClick(window, box.getByTestId("note-ask-stop"));
  } finally {
    await app.close();
  }
});

test("plan or key limit keeps draft and offers Settings > AI next to Try again, and another Note's reply shows in its own line naming that Note", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1300, 780);
    const { folderId } = await connected(window);
    const ferryId = await writeNote(
      window,
      "October ferry brief",
      [{ text: "The north quay holds 42 boats and the south quay holds 19 boats." }],
      { folderId },
    );
    const meetingId = await writeNote(
      window,
      "Meeting, 4 December",
      [{ text: "Agenda for the winter timetable." }],
      { folderId },
    );
    await openNote(window, ferryId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const box = group.getByTestId("note-ask-box");
    const input = box.getByTestId("note-ask-input");

    const resetsAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    await writeFile(join(bin, "mode.limit"), JSON.stringify({ kind: "plan", resetsAt }));
    await nextRun("limit");
    await pointAndClick(window, input);
    const prompt = "Compare the passenger counts across crossings";
    await window.keyboard.type(prompt);
    await window.keyboard.press("Enter");
    const problem = box.getByTestId("note-ask-problem");
    await expect(problem).toBeVisible({ timeout: 20_000 });
    await shot(window, "conv-limit-en-light-1300");

    const draftAfterLimit = await input.inputValue();
    const problemEn = (await problem.textContent()) ?? "";
    const hasSwitchAiEn = (await problem.getByTestId("note-ask-settings-ai").count()) > 0;
    const hasTryAgainEn = (await problem.getByTestId("note-ask-try-again").count()) > 0;
    if (hasSwitchAiEn) {
      await pointAndClick(window, problem.getByTestId("note-ask-settings-ai"));
      await expect(window.getByTestId("settings-page-ai")).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("settings")).toBeHidden();
    }

    await setWindowSize(app, window, 900, 720);
    await setLanguage(window, "zh-CN");
    await runCommand(window, "appearance.switch", "切换到深色");
    await shot(window, "conv-limit-zh-dark-900");
    const problemZh = (await problem.textContent()) ?? "";

    await setWindowSize(app, window, 1300, 780);
    await setLanguage(window, "en");
    await runCommand(window, "appearance.switch", "Switch to Light");

    await stepTo(0);
    await nextRun("write-gated");
    await pointAndClick(window, input);
    await window.keyboard.press("ControlOrMeta+a");
    await window.keyboard.type("Write a ferry summary note");
    await window.keyboard.press("Enter");
    await expect(box.getByTestId("note-ask-stop")).toBeVisible();
    await openNote(window, meetingId);
    await stepTo(1);
    await expect(box.getByTestId("note-ask-other-note")).toBeVisible({ timeout: 20_000 });
    const writtenId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const minds = await bridge.listMinds();
      return minds.find((each) => (each.title || each.autoTitle) === "Ferry summary")?.id ?? "";
    });
    expect(writtenId).not.toBe("");
    await expect(window.getByTestId(`agent-note-${writtenId}`)).toHaveCount(0);
    await shot(window, "conv-other-note-en-light-1300");

    const otherLineCount = await box.getByTestId("note-ask-other-note").count();
    const otherLineEn =
      otherLineCount > 0
        ? ((await box.getByTestId("note-ask-other-note").textContent()) ?? "")
        : "";
    const ownPillOpenOnMeeting = await box.getByTestId("note-ask-pill-open").count();

    await setWindowSize(app, window, 900, 720);
    await setLanguage(window, "zh-CN");
    await runCommand(window, "appearance.switch", "切换到深色");
    await expect(window.getByTestId(`agent-note-${writtenId}`)).toHaveCount(0);
    await shot(window, "conv-other-note-zh-dark-900");
    const otherLineZh =
      otherLineCount > 0
        ? ((await box.getByTestId("note-ask-other-note").textContent()) ?? "")
        : "";

    await pointAndClick(window, window.getByTestId("sidebar-home"));
    await expect(window.getByTestId(`agent-note-${writtenId}`)).toBeVisible();

    expect(draftAfterLimit, "draft must be kept in the composer after plan limit").toBe(prompt);
    expect(problemEn).toContain("Your Claude Code plan has reached its limit.");
    expect(problemEn.match(/Claude Code/g)?.length).toBe(1);
    expect(problemEn).toMatch(/Resets (at )?/);
    expect(problemZh).toContain("Claude Code 订阅已达用量上限。");
    expect(problemZh.match(/Claude Code/g)?.length).toBe(1);
    expect(problemZh).toContain("将于 ");
    expect(problemZh).toContain("重置。");
    expect(hasSwitchAiEn, "must offer Settings > AI action next to Try again").toBe(true);
    expect(hasTryAgainEn, "must still offer Try again").toBe(true);

    expect(
      ownPillOpenOnMeeting,
      "another Note's reply must not render as this Note's own reply line",
    ).toBe(0);
    expect(otherLineCount, "another Note's news must show as its own line").toBe(1);
    expect(otherLineEn).toMatch(/^October ferry brief/);
    expect(otherLineZh).toMatch(/^October ferry brief/);

    // Back on the other Note, the line's own Open goes to what was written, and the line is done.
    await openNote(window, meetingId);
    const otherLine = box.getByTestId("note-ask-other-note");
    await pointAndClick(window, otherLine.getByTestId("note-ask-open"));
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", writtenId);
    await openNote(window, meetingId);
    await expect(otherLine).toHaveCount(0);
  } finally {
    await app.close();
  }
});

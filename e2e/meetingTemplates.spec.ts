import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  film,
  firstTranscriptLine,
  launchApp,
  motionSettled,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stopMeeting,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
} from "./ownAiStandIn";

const COPY = {
  en: {
    first: "Customer priorities",
    second: "Open commitments",
    ownLine: "Keep my live note intact.",
    width: 1440,
  },
  "zh-CN": {
    first: "客户重点",
    second: "未完承诺",
    ownLine: "保留我现场写下的这句笔记。",
    width: 900,
  },
} as const;

async function shot(window: Page, name: string): Promise<void> {
  const directory = process.env.INCARNAMIND_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(directory, `${name}.png`) });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a Meeting template leaves the live Note blank and a saved Note refills with one Undo and Redo (${language})`, async () => {
    const dir = await createDataFolder();
    const binDir = await createDataFolder();
    const shim = await installOwnAiDriverShim(binDir);
    const { app, window } = await launchApp(dir, { ownAi: shim });
    const words = COPY[language];
    try {
      await setWindowSize(app, window, words.width, 850);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      const bridge = await coreOf(window);
      const ids = await bridge.evaluate(async (core, titles) => {
        const first = await core.createSkill({
          name: "fixture-first",
          description: "A fixture Meeting template.",
          steps: `## Sections\n\n- ${titles.first}`,
          meetingTemplate: true,
        });
        const second = await core.createSkill({
          name: "fixture-second",
          description: "A different fixture Meeting template.",
          steps: `## Sections\n\n- ${titles.second}`,
          meetingTemplate: true,
        });
        if (!first.ok || !second.ok) throw new Error("Couldn't create the fixture templates.");
        return [first.skill.id, second.skill.id];
      }, words);
      await film(window, async () => {
        await recordMeeting(window);
        // While it records, the template is one of the Transcript sheet's ⋯ rows (#3762).
        const sheet = await openMeetingSheet(window);
        await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
        const first = window.getByTestId("meeting-writeup-fixture-first");
        await expect(first).toBeVisible();
        await expect(window.getByTestId("meeting-writeup-default")).toHaveAttribute(
          "aria-checked",
          "true",
        );
        // Fill in again is for a saved Note only.
        await expect(window.getByTestId("meeting-writeup-again")).toHaveCount(0);
        await shot(window, `meeting-template-live-${language}`);
        await pointAndClick(window, first);
        await expect(first).toBeHidden();
        const selected = () =>
          bridge.evaluate(async (core) => (await core.listMeetings())[0]?.writeupTemplateId);
        await expect.poll(selected).toBe(ids[0]);
        await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
        await expect(sheet).toBeHidden();

        const editor = window.getByTestId("mind-editor");
        await expect(editor.locator("h2")).toHaveCount(0);
        await editor.click();
        await window.keyboard.type(words.ownLine);
        await expect(editor).toContainText(words.ownLine);
        await firstTranscriptLine(window);
        await stopMeeting(window);
        const writeNotes = window.getByTestId("meeting-write-notes");
        await expect(writeNotes).toBeVisible({ timeout: 30_000 });
        await pointAndClick(window, writeNotes);
        await expect(editor.locator("h2")).toHaveText([words.first], { timeout: 30_000 });
        await expect(editor).toContainText(words.ownLine);
        const firstCount = await editor.getByTestId("citation").count();
        expect(firstCount).toBeGreaterThanOrEqual(1);
        await expect(editor.locator("li")).toHaveCount(firstCount);
        await expect.poll(selected).toBe(ids[0]);
        await shot(window, `meeting-template-saved-${language}`);

        await editor.locator(":scope > p[data-id], :scope > ul").last().click();
        await window.keyboard.press("End");
        await window.keyboard.press("Enter");
        await window.keyboard.press("Enter");
        await window.keyboard.type("/fixture-second");
        const option = window.getByTestId("slash-item-meeting-template-fixture-second");
        await expect(option).toBeVisible();
        await option.click();
        await expect(editor.locator("h2")).toHaveText([words.second], { timeout: 30_000 });
        await expect(editor).toContainText(words.ownLine);
        await expect(editor.getByTestId("citation")).toHaveCount(firstCount);
        await expect(editor.locator("li")).toHaveCount(firstCount);
        await expect.poll(selected).toBe(ids[1]);
        await editor.focus();
        await window.keyboard.press("ControlOrMeta+z");
        await expect(editor.locator("h2")).toHaveText([words.first], { timeout: 15_000 });
        await expect(editor).toContainText(words.ownLine);
        await expect.poll(selected).toBe(ids[0]);
        await window.keyboard.press("ControlOrMeta+Shift+z");
        await expect(editor.locator("h2")).toHaveText([words.second], { timeout: 15_000 });
        await expect(editor).toContainText(words.ownLine);
        await expect.poll(selected).toBe(ids[1]);

        // Choosing another template from the Transcript sheet ⋯ menu and Fill in again both run cleanly.
        const savedSheet = await openMeetingSheet(window);
        await pointAndClick(window, savedSheet.getByTestId("meeting-sheet-more"));
        await pointAndClick(window, window.getByTestId("meeting-writeup-fixture-first"));
        await expect(savedSheet).toBeHidden();
        await expect(editor.locator("h2")).toHaveText([words.first], { timeout: 30_000 });
        await expect(editor).toContainText(words.ownLine);
        await expect.poll(selected).toBe(ids[0]);

        const againSheet = await openMeetingSheet(window);
        await pointAndClick(window, againSheet.getByTestId("meeting-sheet-more"));
        await pointAndClick(window, window.getByTestId("meeting-writeup-again"));
        await expect(againSheet).toBeHidden();
        await expect(editor.locator("h2")).toHaveText([words.first], { timeout: 30_000 });
        await expect(editor).toContainText(words.ownLine);
      });
    } finally {
      await app.close();
      await removeDataFolder(dir);
      await removeDataFolder(binDir);
    }
  });
}

test("choosing a Meeting template with no AI connected shows a plain problem line instead of doing nothing", async () => {
  const dir = await createDataFolder();
  const { app, window } = await launchApp(dir);
  try {
    await setWindowSize(app, window, 1280, 850);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    const bridge = await coreOf(window);
    await bridge.evaluate(async (core) => {
      const created = await core.createSkill({
        name: "fixture-plain",
        description: "A fixture Meeting template.",
        steps: "## Sections\n\n- Key outcomes",
        meetingTemplate: true,
      });
      if (!created.ok) throw new Error("Couldn't create fixture-plain template.");
    });
    await recordMeeting(window);
    await firstTranscriptLine(window);
    await stopMeeting(window);
    const sheet = await openMeetingSheet(window);
    await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
    await pointAndClick(window, window.getByTestId("meeting-writeup-fixture-plain"));
    await expect(sheet).toBeHidden();
    await expect(window.getByTestId("meeting-template-problem")).toBeVisible({ timeout: 15_000 });
    await expect(window.getByTestId("meeting-template-problem")).toContainText(
      /connect your AI/i,
    );
  } finally {
    await app.close();
    await removeDataFolder(dir);
  }
});

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { ASKED_ANEW } from "../src/main/fakeChat/meetingHelp";
import {
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  expectQuoteLines,
  firstTranscriptLine,
  heldGlobalKeys as held,
  launchApp,
  openMeetingSheet,
  openSettings,
  panelOf,
  pointAndClick,
  pressHelp,
  pressHelpPrompt,
  pressHeldKeys as pressKeys,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setMeetingKeys,
  setWindowSize,
  stopMeeting,
  useLocalChatModel,
} from "./app";

/**
 * Engine-in-the-app meeting specs (split unchanged from Group 3 meeting specs for #4256):
 * cases that specifically exercise built-in model features not yet on the User's own AI path
 * (shared-screen reading & visual citations; Call Help answering from Documents, streaming/live-text-behind/error cases).
 * Kept with `fakeChat: true` until the engine in the app is decided.
 */
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function shot(window: Page | Locator, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const PRICE = "Enterprise plan: $45 per seat a month, single sign-on included.";
const BUYER = [
  "Can you do thirty-five dollars a seat for Enterprise?",
  "How much is the Enterprise plan per seat, and does it include single sign-on?",
];
const BUYER_ZH = ["企业版能便宜一点吗？", "Enterprise 每个席位多少钱，包含单点登录吗？"];
const mac = process.platform === "darwin";
const LINUX = process.platform === "linux";
const NO_FIELD = "On Linux the panel has no field (#2925), so no typed question.";
const FIRST_KEYS = "Ctrl+Alt+1";

const core = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

async function recordingMeeting(window: Page) {
  const control = await recordMeeting(window);
  await firstTranscriptLine(window);
  return control;
}

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

test("help during the call: Answer their question cites the price sheet, checked; the shortcuts are held only while recording, work with another app in front and can be changed; the level bars hold still with reduced motion", async () => {
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    transcriber: { theirLines: BUYER },
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await setMeetingKeys(window);
  await useLocalChatModel(window);
  // Documents wait while a meeting records: the price sheet is added first.
  const sheet = join(sources, "Price sheet.txt");
  await writeFile(
    sheet,
    `Price sheet 2026\n\nTeam plan: $25 per seat a month.\n${PRICE}\nPilot: 30 days, free.\n`,
  );
  await (await core(window)).evaluate((bridge, path) => bridge.addDocuments([path]), sheet);
  await expect
    .poll(async () =>
      (await core(window)).evaluate(async (bridge) =>
        (await bridge.listDocuments()).map((document) => document.status),
      ),
    )
    .toEqual(["ready"]);
  const control = await recordingMeeting(window);
  const panel = await panelOf(app);

  const answer = await pressHelp(panel, "Answer their question");
  await expect(answer.getByTestId("help-option-say").first()).toContainText("$45 per seat");
  // Under it, the price line word for word, which the app found in the sheet: ✓ (#2847).
  expect((await expectQuoteLines(window, answer))[0]).toMatchObject({
    words: `“${PRICE}”`,
    found: true,
  });
  await expect(answer.getByTestId("help-source")).toHaveText([/^1 · Price sheet · /]);
  await shot(panel, "help-panel-answer-en");

  // Held while recording; a press with another app in front writes that button's options.
  await expect.poll(() => held(app, FIRST_KEYS)).toBe(true);
  await pressKeys(app, "say");
  const said = panel.getByTestId("help-suggestion");
  await expect(said.getByTestId("help-heading")).toContainText("What should I say?", {
    timeout: 20_000,
  });
  await expect(said).toHaveAttribute("data-status", "done", { timeout: 20_000 });

  // Paused from the sheet, the keys go back to other apps; resumed at the control, where the
  // level bars were, they are held again.
  const transcriptSheet = await openMeetingSheet(window);
  await pointAndClick(window, transcriptSheet.getByTestId("meeting-sheet-pause"));
  await expect(control).toHaveAttribute("data-status", "paused");
  await expect.poll(() => held(app, FIRST_KEYS)).toBe(false);
  await pointAndClick(window, control.getByTestId("meeting-foot-resume-recording"));
  await expect(control).toHaveAttribute("data-status", "recording");
  await expect.poll(() => held(app, FIRST_KEYS)).toBe(true);

  // The level bars in the meeting's control; with reduced motion they hold still and only change height.
  const meter = control.getByTestId("meeting-foot-level").getByTestId("level-bars");
  await expect(meter).toHaveAttribute("data-motion", "on");
  await (await core(window)).evaluate((bridge) =>
    bridge.updateSettings({ device: { motion: "reduced" } }),
  );
  await expect(meter).toHaveAttribute("data-motion", "reduced");
  await expect
    .poll(async () => {
      const heights = await meter
        .getByTestId("level-bar")
        .evaluateAll((bars) => bars.map((each) => Math.round(each.getBoundingClientRect().height)));
      return (
        heights[0] === heights[4] &&
        heights[1] === heights[3] &&
        (heights[2] ?? 0) >= (heights[1] ?? 0)
      );
    })
    .toBe(true);

  // Changed in Settings › Meetings, held at once; keys another app holds say so and stay unchosen.
  const settings = await openSettings(window, "meetings");
  const first = settings.locator('[data-testid="help-keys"][data-kind="say"]');
  await first.click();
  await expect(first).toHaveText("Press the new keys…");
  await window.keyboard.press("Control+Alt+9");
  await expect(first).toHaveText(mac ? "⌃⌥9" : "Ctrl+Alt+9");
  await expect.poll(() => held(app, "Ctrl+Alt+9")).toBe(true);
  await expect.poll(() => held(app, FIRST_KEYS)).toBe(false);
  await app.evaluate(({ globalShortcut }) =>
    globalShortcut.register("Ctrl+Alt+8", () => undefined),
  );
  await first.click();
  await window.keyboard.press("Control+Alt+8");
  await expect(settings.getByTestId("help-keys-problem")).toHaveText(
    "In use by another app · Choose another",
  );
  await expect(first).toHaveText(mac ? "⌃⌥9" : "Ctrl+Alt+9");
  await closeSettings(window);

  // Stopped, nothing is held.
  await stopMeeting(window);
  await expect.poll(() => held(app, "Ctrl+Alt+9")).toBe(false);
  await app.close();
});

// protects=the notes a model writes before its records, which the core takes back, never show in the panel: its outline holds until the first option, then the options stand; fails_when=the notes are drawn and then vanish; no_claim=what a real model writes (#2526).
test("help during the call: a model's notes before its records never show, the outline holding until its first option", async () => {
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    transcriber: { theirLines: BUYER },
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await useLocalChatModel(window, "fake-model-notes-first");
  const sheet = join(sources, "Price sheet.txt");
  await writeFile(sheet, `Price sheet 2026\n\nTeam plan: $25 per seat a month.\n${PRICE}\n`);
  await (await core(window)).evaluate((bridge, path) => bridge.addDocuments([path]), sheet);
  await expect
    .poll(async () =>
      (await core(window)).evaluate(async (bridge) =>
        (await bridge.listDocuments()).map((document) => document.status),
      ),
    )
    .toEqual(["ready"]);
  await recordingMeeting(window);
  const panel = await panelOf(app);

  await pressHelpPrompt(panel, "Answer their question");
  const suggestion = panel.getByTestId("help-suggestion").last();
  await expect(suggestion).toHaveAttribute("data-status", "streaming", { timeout: 20_000 });
  const seen: string[] = [];
  while ((await suggestion.getAttribute("data-status")) === "streaming") {
    seen.push(await suggestion.innerText());
    if (seen.length === 1) await expect(suggestion.getByTestId("help-outline")).toHaveCount(2);
    if (seen.length === 12) await shot(panel, "help-panel-notes-streaming");
  }
  expect(seen.some((text) => /newest lines ask|最新的几句/.test(text))).toBe(false);
  await expect(suggestion).toHaveAttribute("data-status", "done");
  await expect(suggestion.getByTestId("help-option-say").first()).toContainText("$45 per seat");
  await expect(suggestion).not.toContainText("newest lines ask");
  await shot(panel, "help-panel-notes-done");
  await app.close();
});

// protects=a reading that showed while it was written stays once the reply ends, though it came without its "→" line, instead of the panel keeping only its heading; fails_when=the reading vanishes when the reply ends; no_claim=why a reply comes without the line (#2767).
test("help during the call: a reading that came without its → line stays once the reply ends", async () => {
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    transcriber: { theirLines: BUYER },
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await useLocalChatModel(window, "fake-model-moves-taken-back");
  await recordingMeeting(window);
  const panel = await panelOf(app);

  await pressHelpPrompt(panel, "What do they want?");
  const suggestion = panel.getByTestId("help-suggestion").last();
  await expect(suggestion).toHaveAttribute("data-status", "done", { timeout: 20_000 });
  await shot(panel, "help-panel-move-taken-back-done");
  const reading = suggestion.getByTestId("help-option");
  await expect(reading).toHaveCount(1);
  await expect(reading).toHaveAttribute("data-recommended", "true");
  await expect(reading.getByTestId("help-option-say")).toHaveText(
    "They want a firm date for the launch",
  );
  // Its moment of the call is a plain one, drawn as a moment line (#2847).
  await expect(reading.getByTestId("help-moment")).toHaveCount(1);
  await expect(reading.getByTestId("help-option-effect")).toHaveCount(0);
  await expect(suggestion.getByTestId("help-nothing")).toHaveCount(0);
  await app.close();
});

test("help during the call with the live text behind and no line yet: the panel says so in one line, not options, in English and Chinese (#1366)", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    // No line is decoded in time: the audio piles up until the live text falls behind.
    transcriber: { decodeMs: 600_000 },
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await recordMeeting(window);
  await expect
    .poll(
      async () =>
        (await (await core(window)).evaluate((bridge) => bridge.listMeetings()))[0]?.transcript
          ?.state,
      { timeout: 60_000 },
    )
    .toBe("behind");
  const panel = await panelOf(app);

  const english = await pressHelp(panel, "Answer their question");
  const line = english.getByTestId("help-option");
  await expect(line).toHaveCount(1);
  await expect(line).toContainText(
    "The live text is behind; the call is written out after the meeting stops.",
  );
  await expect(english.getByTestId("help-option-effect")).toHaveCount(0);
  await shot(panel, "help-panel-behind-en");

  await setLanguage(window, "zh-CN");
  await expect(panel.getByTestId("help-more")).toContainText("更多…");
  const chinese = await pressHelp(panel, "回答对方的问题");
  await expect(chinese.getByTestId("help-option")).toHaveCount(1);
  await expect(chinese.getByTestId("help-option")).toContainText(
    "实时转写跟不上，会议结束后才会转写出来。",
  );
  await shot(panel, "help-panel-behind-zh");
  await app.close();
});

test("help during the call: a model that can't answer says why in the panel, in English and Chinese, with Try again, instead of the provider's own words", async () => {
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    transcriber: { theirLines: BUYER },
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await setMeetingKeys(window);
  await useLocalChatModel(window, "fake-not-found");
  await recordingMeeting(window);
  const panel = await panelOf(app);
  await pressHelpPrompt(panel, "Sum up so far");
  const failed = panel.getByTestId("help-failed");
  await expect(failed).toHaveText(
    "No help this time: Ollama doesn’t know fake-not-found · Try again",
    {
      timeout: 20_000,
    },
  );
  await setLanguage(window, "zh-CN");
  await expect(failed).toHaveText("这次没能给出建议：Ollama 找不到 fake-not-found · 重试");
  await setLanguage(window, "en");
  await expect(failed.getByRole("button")).toHaveText("Try again");
  // With a model that answers chosen, Try again gets the same help.
  await useLocalChatModel(window);
  await pointAndClick(panel, failed.getByRole("button"));
  await expect(panel.getByTestId("help-suggestion").last()).toHaveAttribute("data-status", "done", {
    timeout: 20_000,
  });
  await expect(failed).toHaveCount(0);
  await stopMeeting(window);
  await app.close();
});

test("a Chinese question on a Chinese call answered in English is asked anew once: the English line stays until the Chinese reply's first words replace it", async () => {
  test.skip(LINUX, NO_FIELD);
  test.setTimeout(120_000);
  // A call in Chinese on both sides, as the question is.
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    transcriber: {
      theirLines: BUYER_ZH,
      lines: ["我们先看一下报价。", "企业版的价格在报价单上。"],
    },
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await setMeetingKeys(window);
  await useLocalChatModel(window);
  await setLanguage(window, "zh-CN");
  const sheet = join(sources, "Price sheet.txt");
  await writeFile(sheet, `Price sheet 2026\n\nTeam plan: $25 per seat a month.\n${PRICE}\n`);
  await (await core(window)).evaluate((bridge, path) => bridge.addDocuments([path]), sheet);
  await expect
    .poll(async () =>
      (await core(window)).evaluate(async (bridge) =>
        (await bridge.listDocuments()).map((document) => document.status),
      ),
    )
    .toEqual(["ready"]);
  await recordMeeting(window);
  await firstTranscriptLine(window);
  const panel = await panelOf(app);
  await pointAndClick(
    panel,
    panel.getByTestId("field-mode").locator("label").filter({ hasText: "追问" }),
  );
  // Watches the reply's line from the first words on: it may change, never be empty. The English
  // line may stand for a moment only, so it is caught as it is drawn, not looked for afterwards.
  await panel.evaluate(() => {
    const seen = { written: false, emptied: false, english: false };
    (globalThis as unknown as { anew: typeof seen }).anew = seen;
    new MutationObserver(() => {
      const line = [...document.querySelectorAll('[data-testid="help-suggestion"]')]
        .at(-1)
        ?.querySelector('[data-testid="help-option-say"]');
      const text = line?.textContent?.trim() ?? "";
      if (text.includes("The Enterprise plan is $45 a seat")) seen.english = true;
      if (text !== "") seen.written = true;
      else if (seen.written) seen.emptied = true;
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await pointAndClick(panel, panel.getByTestId("quick-note-field"));
  await panel.keyboard.type(ASKED_ANEW);
  await panel.keyboard.press("Enter");

  const answer = panel.getByTestId("help-suggestion").last();
  const line = answer.getByTestId("help-option-say").first();
  await expect(line).toContainText("企业版每个席位每月 45 美元", { timeout: 20_000 });
  await expect(answer).toHaveAttribute("data-status", "done");
  await expect(answer.getByTestId("help-option-say")).toHaveCount(1);
  expect(
    await panel.evaluate(() => (globalThis as unknown as { anew: { emptied: boolean } }).anew),
  ).toEqual({ written: true, emptied: false, english: true });
  await app.close();
});

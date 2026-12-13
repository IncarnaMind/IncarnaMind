import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { ASKED_ANEW } from "../src/main/fakeChat/meetingHelp";
import {
  askInAssistant,
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  emit,
  expectQuoteLines,
  firstTranscriptLine,
  heldGlobalKeys as held,
  launchApp,
  motionSettled,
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
  useOutputLocation,
} from "./app";

/**
 * Engine-in-the-app meeting specs (split unchanged from Group 3 meeting specs for #4256):
 * cases that specifically exercise built-in model features not yet on the User's own AI path
 * (shared-screen reading & visual citations; Call Help answering from Documents, streaming/live-text-behind/error cases).
 * Kept with `fakeChat: true` and `assistantPanel: true` until the engine in the app is decided.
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

const bridge = (window: Page) =>
  window.evaluate(async () =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMeetings(),
  );

/** A slide, as the window someone shares in a call shows it (ADR-0031): its lines, a table's cells apart. */
const SLIDE = `<!doctype html><html><head><meta charset="utf-8"><title>Q3 review · slides</title>
<style>body{margin:0;background:#1f2430;color:#fff;font:28px sans-serif}main{padding:48px}td{padding:6px 24px}</style>
</head><body><main><h1>Launch budget</h1><table>
<tr><td>Budget</td><td>£1.2m</td></tr><tr><td>Spent to date</td><td>£640k</td></tr>
<tr><td>Contingency left</td><td>£90k</td></tr></table></main></body></html>`;

/** What the fake text recognition reads on the first screen read: the slide's lines. */
const SLIDE_READ = {
  pages: {
    "1": {
      lines: [
        { text: "Launch budget", quad: [0.04, 0.13, 0.34, 0.13, 0.34, 0.21, 0.04, 0.21] },
        { text: "Budget £1.2m", quad: [0.055, 0.28, 0.34, 0.28, 0.34, 0.33, 0.055, 0.33] },
        { text: "Spent to date £640k", quad: [0.055, 0.35, 0.34, 0.35, 0.34, 0.4, 0.055, 0.4] },
        { text: "Contingency left £90k", quad: [0.055, 0.42, 0.34, 0.42, 0.34, 0.47, 0.055, 0.47] },
      ],
    },
  },
};

const screenOf = async (window: Page) => (await bridge(window))[0]?.screen ?? null;

type ChooseSeen = { starting: boolean; left: number; top: number };

async function screenLineHoldsAsTranscriptStarts(
  app: ElectronApplication,
  window: Page,
): Promise<void> {
  await window.evaluate(() => {
    const seen: ChooseSeen[] = [];
    const scope = globalThis as unknown as { chooseSeen?: ChooseSeen[] };
    scope.chooseSeen = seen;
    const tick = () => {
      if (scope.chooseSeen !== seen) return;
      const over = document.querySelector(".meeting-foot-over");
      const choose = over?.querySelector('[data-testid="meeting-screen-choose"]');
      if (choose) {
        const box = choose.getBoundingClientRect();
        seen.push({
          starting: Boolean(over?.querySelector('[data-testid="meeting-transcript-line"]')),
          left: Math.round(box.left),
          top: Math.round(box.top),
        });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const seen = () =>
    window.evaluate(
      () => (globalThis as unknown as { chooseSeen?: ChooseSeen[] }).chooseSeen ?? [],
    );
  const starting = (await bridge(window)).map((meeting) => ({
    ...meeting,
    transcript: {
      documentId: null,
      lines: 0,
      partials: [],
      model: null,
      cloud: null,
      fellBack: null,
      savedPath: null,
      ...meeting.transcript,
      state: "preparing",
      problem: null,
    },
  }));
  await expect
    .poll(async () => {
      await emit(app, "meetings.changed", starting);
      return (await seen()).some((each) => each.starting);
    })
    .toBe(true);
  await firstTranscriptLine(window);
  await expect(
    window.locator(".meeting-foot-over").getByTestId("meeting-transcript-line"),
  ).toHaveCount(0);
  const frames = await window.evaluate(() => {
    const scope = globalThis as unknown as { chooseSeen?: ChooseSeen[] };
    const all = scope.chooseSeen ?? [];
    scope.chooseSeen = undefined;
    return all;
  });
  expect(frames.some((each) => !each.starting)).toBe(true);
  const places = new Set(frames.map((each) => `${each.left},${each.top}`));
  const seenAt = new Set(
    frames.map((each) => `${each.starting ? "starting" : "started"} at ${each.left},${each.top}`),
  );
  expect(places.size, [...seenAt].join("; ")).toBe(1);
}

test("the shared screen: one line over the control asks at the start, one chosen window is read, an Answer cites it, and after Stop the Citation says it was deleted; Not this time reads nothing, and the sheet offers it later", async () => {
  const slide = join(sources, "slide.html");
  await writeFile(slide, SLIDE);
  const scans = join(sources, "slide-read.json");
  await writeFile(scans, JSON.stringify(SLIDE_READ));
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    sharedWindow: slide,
    scans,
    assistantPanel: true,
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await useOutputLocation(window, sources);
  const control = await recordMeeting(window);

  // Asked over the meeting's control as recording starts: one line, not a dialog.
  const line = window.locator(".meeting-foot-over").getByTestId("meeting-screen-line");
  await expect(line).toHaveAttribute("data-state", "ask");
  await expect(line).toHaveText(
    /^Read a shared screen\? When you ask, .*Ollama.* gets its text, or a picture if needed\. · Choose window… · Not this time$/,
  );
  const lineBox = await line.boundingBox();
  const footBox = await control.boundingBox();
  expect((lineBox?.y ?? 0) + (lineBox?.height ?? 0)).toBeLessThanOrEqual((footBox?.y ?? 0) + 1);
  await motionSettled(window);
  await shot(window, "screen-ask-en");

  // The line saying the Transcript starts stands farther out: its going moves nothing pressed.
  await screenLineHoldsAsTranscriptStarts(app, window);

  // Choose window…: IncarnaMind's picker lists the one window there is to read.
  await pointAndClick(window, line.getByTestId("meeting-screen-choose"));
  const picker = window.getByTestId("screen-picker");
  await expect(picker).toBeVisible();
  await expect(picker.getByTestId("screen-picker-window")).toHaveText(["Q3 review · slides"]);
  await shot(window, "screen-picker-en");
  await pointAndClick(window, picker.getByTestId("screen-picker-read"));
  await expect(picker).toBeHidden();
  await expect(line).toHaveText("Reading the “Q3 review · slides” window · Stop");
  // Read once it has settled, on this computer.
  await expect.poll(async () => (await screenOf(window))?.screens, { timeout: 20_000 }).toBe(1);

  // A Question about the slide: its Answer cites the shared screen, the card shows the screen.
  await window.getByTestId("mind-editor").click();
  const answer = await askInAssistant(window, "How much has been spent, as the slide shows?");
  await expect(answer.getByTestId("answer-steps")).toContainText("Used the screen text");
  const chip = answer.getByTestId("citation-chip").first();
  await expect(chip).toHaveAttribute("aria-label", /^Citation 1: Shared screen \d{1,2}:\d{2}.*$/);
  await pointAndClick(window, chip);
  const card = window.getByTestId("screen-citation-card");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("screen-citation-where")).toContainText(
    "Q3 review · slides window",
  );
  await expect(card.getByTestId("screen-citation-quote")).toHaveText("Spent to date £640k");
  await expect(card.getByTestId("screen-citation-picture")).toBeVisible();
  await motionSettled(window);
  await shot(window, "screen-reading-en");

  // After Stop nothing of the screen is kept: the Citation says it was deleted, with nothing to open.
  await window.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await stopMeeting(window);
  await expect(line).toHaveCount(0);
  await expect(chip).toHaveAttribute("data-check", "cant-check");
  await pointAndClick(window, chip);
  await expect(card).toHaveAttribute("data-gone", "true");
  await expect(card.getByTestId("citation-badge")).toHaveText("Deleted after the meeting");
  await expect(card.getByTestId("screen-citation-picture")).toHaveCount(0);
  await expect(card.getByTestId("screen-citation-quote")).toHaveCount(0);
  await motionSettled(window);
  await shot(window, "screen-after-en");
  await window.keyboard.press("Escape");
  await expect(card).toBeHidden();

  // In Chinese, Not this time: nothing is read, the line goes, and the sheet's Shared screen…
  // offers it for later in the call.
  await window.evaluate(async () =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
      user: { language: "zh-CN" },
    }),
  );
  await recordMeeting(window);
  const asked = window.locator(".meeting-foot-over").getByTestId("meeting-screen-line");
  await expect(asked).toHaveText(
    /^要读取共享屏幕吗？你提问时，.*Ollama.* 会收到屏幕文字，需要时收到一张画面。 · 选择窗口… · 这次不用$/,
  );
  await motionSettled(window);
  await shot(window, "screen-ask-zh");
  await pointAndClick(window, asked.getByTestId("meeting-screen-decline"));
  await expect(asked).toHaveCount(0);
  const later = (await openMeetingSheet(window)).getByTestId("meeting-sheet-screen");
  await expect(later).toBeEnabled();
  await expect(later).toHaveText("共享屏幕…");
  await pointAndClick(window, window.getByTestId("meeting-sheet-hide"));
  await expect(window.getByTestId("meeting-sheet")).toBeHidden();
  await window.getByTestId("assistant-new-chat").click();
  await window.getByTestId("mind-editor").click();
  const plain = await askInAssistant(window, "屏幕上的预算花了多少？");
  await expect(plain.getByTestId("answer-steps")).not.toContainText("共享屏幕");
  const meetings = await bridge(window);
  expect(meetings[0]?.screen).toMatchObject({ state: "off", screens: 0 });
  await app.close();
});

test("help during the call: Answer their question cites the price sheet, checked; the shortcuts are held only while recording, work with another app in front and can be changed; the level bars hold still with reduced motion", async () => {
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    transcriber: { theirLines: BUYER },
    assistantPanel: true,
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
    assistantPanel: true,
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
    assistantPanel: true,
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
    assistantPanel: true,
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
    assistantPanel: true,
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
    assistantPanel: true,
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

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  expectSheetFootOneRow,
  firstTranscriptLine,
  heldGlobalKeys as held,
  launchApp,
  openMeetingSheet,
  openSettings,
  paletteFound,
  panelOf,
  panelOpen,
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
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiControl,
} from "./ownAiStandIn";

/**
 * One-click help during a call on the User's own AI stand-in and the fake capture and transcriber
 * every smoke test gets (#4256): the floating panel above the meeting with the ask bar and the
 * latest suggestion, the shortcuts held only while a meeting records, and the level bars. Built-in
 * model cases live in `meetingInAppModel.spec.ts`. Set INCARNAMIND_SCREENSHOTS to a folder to also
 * save screenshots.
 */
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function shot(page: Page | Locator, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

/** The other side of a sales call, as the fake transcriber hears them. */
const BUYER = [
  "Can you do thirty-five dollars a seat for Enterprise?",
  "How much is the Enterprise plan per seat, and does it include single sign-on?",
];
const mac = process.platform === "darwin";
/** Call help's shortcut: macOS's default, which `setMeetingKeys` gives the other systems. */
const PANEL_KEYS = "Ctrl+Alt+H";
const PANEL_LABEL = mac ? "⌃⌥H" : "Ctrl+Alt+H";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const core = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

/** A meeting recording from both sides, its first lines in: its control at the Note's foot. */
async function recordingMeeting(window: Page) {
  const control = await recordMeeting(window);
  await firstTranscriptLine(window);
  return control;
}

/** Up to three short lines, none starred and none with an arrow. */
async function expectLines(suggestion: Locator): Promise<void> {
  const lines = suggestion.getByTestId("help-option");
  await expect(lines.first()).toBeVisible();
  expect(await lines.count()).toBeLessThanOrEqual(3);
  await expect(suggestion.getByTestId("help-option-effect")).toHaveCount(0);
  await expect(suggestion.locator('[data-recommended="true"]')).toHaveCount(0);
}

/** Runs a command from ⌘K by its full name. */
async function fromPalette(window: Page, name: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(name);
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("palette-search")).toBeHidden();
}

/** One or two own-AI options, the first recommended and starred, grounded in confirmed speech. */
async function expectOptions(suggestion: Locator): Promise<void> {
  const options = suggestion.getByTestId("help-option");
  const count = await options.count();
  expect(count).toBeGreaterThanOrEqual(1);
  expect(count).toBeLessThanOrEqual(2);
  await expect(options.first()).toHaveAttribute("data-recommended", "true");
  await expect(options.first()).toContainText("★");
  for (const option of await options.all()) {
    await expect(option.getByTestId("help-option-say")).toHaveText(/\S/);
  }
}

test("help during the call: the floating panel above the meeting gives one or two options per button in English and Chinese, never takes the focus, and changes with the template", async () => {
  test.setTimeout(150_000);
  const { app, window } = await launchWithOwnAi(dataDir, {
    transcriber: { theirLines: BUYER },
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await setMeetingKeys(window);
  await recordingMeeting(window);

  // With no AI model and no AI of the User's, the panel keeps its one line and the way to the
  // User's own AI in the app's Settings.
  await window.getByTestId("mind-editor").click();
  await expect(window.getByTestId("meeting-needs-model")).toHaveCount(0);
  await expect(window.getByTestId("meeting-starter")).toBeHidden();
  const panel = await panelOf(app);
  await pressHelpPrompt(panel, "Say no politely");
  await expect(panel.getByTestId("help-set-up")).toHaveText(
    "Help during the call needs your AI · Connect your AI",
  );
  await pointAndClick(panel, panel.getByTestId("help-set-up").getByRole("button"));
  await expect(window.getByTestId("settings-page-ai")).toBeVisible();
  await closeSettings(window);
  await connectOwnAiStandIn(window);

  // The panel opened with the recording: above other windows, never focused, kept out of
  // capture where the system can.
  const panelWindow = await app.browserWindow(panel);
  const state = () =>
    panelWindow.evaluate((win) => ({
      onTop: win.isAlwaysOnTop(),
      focusable: win.isFocusable(),
      focused: win.isFocused(),
      hidden: process.platform === "linux" ? null : win.isContentProtected(),
    }));
  expect(await state()).toEqual({
    onTop: true,
    focusable: false,
    focused: false,
    hidden: process.platform === "linux" ? null : true,
  });
  // It doesn't say so until real screen shares confirm it.
  await expect(panel.getByTestId("panel-hidden")).toHaveCount(0);
  // The bar shows three prompts with their keys and More…; the other four are under More….
  const bar = panel.getByTestId("ask-bar").getByTestId("help-prompt");
  const more = panel.getByTestId("help-more");
  const moreList = panel.getByTestId("help-more-list").getByTestId("help-prompt");
  await expect(bar).toHaveText([
    /^What should I say\?/,
    /^Answer their question/,
    /^What do they want\?/,
  ]);
  await expect(bar.first().getByTestId("help-prompt-keys")).toHaveText(mac ? "⌃⌥1" : "Ctrl+Alt+1");
  await expect(more).toHaveText(process.platform === "linux" ? "More…" : "More…/");
  await pointAndClick(panel, more);
  await expect(moreList).toHaveText([
    /^Sum up so far/,
    /^Say no politely/,
    /^What to ask next/,
    /^Check what was said/,
  ]);
  await expect(moreList.first().getByTestId("help-prompt-keys")).toHaveText(
    mac ? "⌃⌥4" : "Ctrl+Alt+4",
  );
  await pointAndClick(panel, more);
  await expect(panel.getByTestId("help-more-list")).toHaveCount(0);

  // A press returns grounded options from confirmed speech; the panel still isn't focused.
  const sayNo = await pressHelp(panel, "Say no politely");
  await expect(sayNo.getByTestId("help-heading")).toHaveText(/^Say no politely · They said: “.+”$/);
  await expectOptions(sayNo);
  const sayNoSource = sayNo.getByTestId("help-source").first();
  await expect(sayNoSource).toContainText(/^Source 1 · /);
  await pointAndClick(panel, sayNoSource.locator("summary"));
  await expect(sayNoSource.locator("blockquote")).toContainText(/\S/);
  // Its place in the call opens in the app, beside the meeting's notes.
  await pointAndClick(panel, sayNoSource.getByRole("button", { name: "Open in transcript" }));
  await expect(window.getByTestId("viewer-transcript")).toBeVisible();
  expect((await state()).focused).toBe(false);
  await shot(panel, "help-panel-say-no-en");

  // "What do they want?": readings, grounded in confirmed speech from the User's own AI.
  const want = await pressHelp(panel, "What do they want?");
  await expect(want.getByTestId("help-heading")).toHaveText(
    "What do they want? · Read from what they said",
  );
  await expect(want).toContainText("Claude Code · Recent meeting transcript");
  await expectOptions(want);
  // Added to the notes by the panel's own button, and taken out by its Undo.
  const reading = await want.getByTestId("help-option").first().innerText();
  const inNotes = window.getByTestId("mind-editor").getByTestId("citation");
  expect(reading.trim()).not.toBe("");
  await expect(inNotes).toHaveCount(0);
  await pointAndClick(panel, panel.getByTestId("help-add"));
  const added = panel.getByTestId("help-added");
  await expect(added).toHaveText("Added to note · Undo");
  await expect(inNotes).not.toHaveCount(0);
  await pointAndClick(panel, added.getByRole("button", { name: "Undo" }));
  await expect(added).toHaveCount(0);
  await expect(inNotes).toHaveCount(0);

  // What to ask next writes options; Check what was said says transcript alone is not enough on own AI.
  await expectOptions(await pressHelp(panel, "What to ask next"));
  const checked = await pressHelp(panel, "Check what was said");
  await expectLines(checked);
  await expect(checked.getByTestId("help-option").first()).toContainText(
    "The meeting transcript so far does not contain enough information to answer.",
  );

  // The template adds its buttons, and takes them back.
  await pointAndClick(panel, panel.getByTestId("panel-template"));
  await pointAndClick(
    panel,
    panel.locator('[data-testid="panel-template-option"][data-template="sales"]'),
  );
  await pointAndClick(panel, more);
  await expect(moreList).toHaveText([
    "Handle the objection",
    "Propose the next step",
    "Facts from my documents",
    /^Sum up so far/,
    /^Say no politely/,
    /^What to ask next/,
    /^Check what was said/,
  ]);
  await pointAndClick(panel, more);
  await expect(panel.getByTestId("panel-template")).toHaveText("Sales call");
  await expectOptions(await pressHelp(panel, "Handle the objection"));
  await expectOptions(await pressHelp(panel, "Propose the next step"));
  await expectLines(await pressHelp(panel, "Facts from my documents"));
  await pointAndClick(panel, panel.getByTestId("panel-template"));
  await pointAndClick(
    panel,
    panel.locator('[data-testid="panel-template-option"][data-template="interview"]'),
  );
  await pointAndClick(panel, more);
  await expect(moreList.nth(1)).toHaveText("Am I leading them?");
  await pointAndClick(panel, more);
  const leading = await pressHelp(panel, "Am I leading them?");
  await expect(leading.getByTestId("help-heading")).toHaveText(
    /^Am I leading them\? · You said: “.+”$/,
  );
  await expectOptions(await pressHelp(panel, "A follow-up question"));
  await expectLines(await pressHelp(panel, "Not covered yet"));
  await pointAndClick(panel, panel.getByTestId("panel-template"));
  await pointAndClick(
    panel,
    panel.locator('[data-testid="panel-template-option"][data-template="team"]'),
  );
  await pointAndClick(panel, more);
  await expect(moreList).toHaveCount(6);
  await expect(moreList.nth(1)).toHaveText("Where we disagree");
  await pointAndClick(panel, more);
  await expectLines(await pressHelp(panel, "Decisions and owners so far"));
  await expectLines(await pressHelp(panel, "Where we disagree"));
  await shot(panel, "help-panel-team-en");

  // In a Chinese interface the buttons and headings are Chinese; the options keep the call's
  // language, here English.
  await (await core(window)).evaluate((bridge) =>
    bridge.updateSettings({ user: { language: "zh-CN" } }),
  );
  await expect(bar.first()).toContainText("我该怎么说？");
  const sayNoZh = await pressHelp(panel, "礼貌地拒绝");
  await expect(sayNoZh.getByTestId("help-heading")).toHaveText(/^礼貌地拒绝 · 对方说：“.+”$/);
  await expectOptions(sayNoZh);
  await expect(sayNoZh.getByTestId("help-option-say").first()).toContainText(/[A-Za-z]{3,}/);
  await expectOptions(await pressHelp(panel, "接下来问什么"));
  await expectLines(await pressHelp(panel, "核对刚才说的话"));
  await expectLines(await pressHelp(panel, "分歧在哪里"));
  await shot(panel, "help-panel-say-no-zh");

  // The earlier replies: the rest of them shown, and one opened by its line.
  const earlier = panel.getByTestId("help-earlier");
  const lines = await earlier.count();
  await pointAndClick(panel, panel.getByTestId("help-show-earlier"));
  await expect(panel.getByTestId("help-show-earlier")).toHaveCount(0);
  expect(await earlier.count()).toBeGreaterThan(lines);
  await pointAndClick(panel, earlier.first());
  await expect(panel.getByTestId("help-suggestion").first()).toContainText("礼貌地拒绝");
  await app.close();
});

test("help during the call: the panel folds to level bars that become Stop, ⌘K folds it, pins and adds its suggestion, and closed, ⌘K shows it again", async () => {
  const { app, window } = await launchWithOwnAi(dataDir, {
    transcriber: { theirLines: BUYER },
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await setMeetingKeys(window);
  await connectOwnAiStandIn(window);
  await recordingMeeting(window);
  const panel = await panelOf(app);
  const sum = await pressHelp(panel, "Sum up so far");
  await expectLines(sum);
  const firstLine = (await sum.getByTestId("help-option-say").first().innerText())
    .replace(/\s*\[\d+\]\s*$/, "")
    .trim()
    .slice(0, 24);

  // Folded to a pill: only the dot, the time, the level bars and expand show; the rest is in its
  // name. The level bars move with the voices, and pointed at or focused, are Stop.
  await pointAndClick(panel, panel.getByTestId("panel-collapse"));
  const pill = panel.getByTestId("panel-pill");
  await expect(pill).toBeVisible();
  const keys = mac ? "⌃⌥1–7" : "Ctrl\\+Alt\\+1–7";
  await expect(pill).toHaveText(/^\d+:\d\d$/);
  await expect(pill).toHaveAccessibleName(
    new RegExp(`^Call help · Recording \\d+:\\d\\d · ${keys} for help$`),
  );
  await setLanguage(window, "zh-CN");
  await expect(pill).toHaveAccessibleName(
    new RegExp(`^通话助手 · 正在录制 \\d+:\\d\\d · ${keys} 获取帮助$`),
  );
  await expect(pill).toHaveText(/^\d+:\d\d$/);
  await setLanguage(window, "en");
  const stop = pill.getByTestId("level-stop");
  await expect(stop.getByTestId("level-bar")).toHaveCount(5);
  await shot(panel, "help-panel-pill-en");
  await stop.hover();
  await expect(stop.getByTestId("level-stop-icon")).toBeVisible();
  await pill.getByTestId("panel-expand").hover();
  await expect(stop.getByTestId("level-bars")).toBeVisible();
  await stop.focus();
  await expect(stop.getByTestId("level-stop-icon")).toBeVisible();
  await stop.blur();
  await pointAndClick(panel, pill.getByTestId("panel-expand"));
  await expect(panel.getByTestId("ask-bar")).toBeVisible();

  // ⌘K in the app's window folds and unfolds the panel, pins its suggestion and adds it to notes.
  await fromPalette(window, "Collapse the call help panel");
  await expect(pill).toBeVisible();
  await fromPalette(window, "Expand the call help panel");
  await expect(panel.getByTestId("ask-bar")).toBeVisible();
  await fromPalette(window, "Pin the latest suggestion");
  await expect(panel.getByTestId("help-pin").last()).toHaveAttribute("aria-pressed", "true");
  await fromPalette(window, "Add the latest suggestion to the note");
  await expect(window.getByTestId("mind-editor")).toContainText(firstLine);
  await expect(window.getByTestId("undo-message")).toHaveText("Added to note");
  await pointAndClick(window, window.getByTestId("undo-action"));
  await expect(window.getByTestId("mind-editor")).not.toContainText(firstLine);

  // Closed, it stays closed for this meeting until ⌘K shows it again with its latest suggestion.
  const close = panel.getByTestId("panel-close");
  await close.hover();
  await close.evaluate((button) => setTimeout(() => (button as HTMLElement).click(), 0));
  await expect.poll(() => panelOpen(app)).toBe(false);
  await expect(window.getByTestId("help-strip")).toHaveCount(0);
  await window.keyboard.press("ControlOrMeta+k");
  await window.keyboard.type("Show the call help panel");
  await window.keyboard.press("Enter");
  const shown = await panelOf(app);
  await expect(shown.getByTestId("help-heading")).toContainText("Sum up so far");

  // Stop ends the meeting, and the panel goes with it.
  await stopMeeting(window);
  await expect.poll(() => panelOpen(app)).toBe(false);
  await app.close();
});

test("help during the call: Call help in the Transcript sheet's foot shows and hides the panel for the meeting, its tooltip, ⌘K and Settings name its shortcut, held only while recording, and the foot stays one row when narrow, in English and Chinese", async () => {
  const { app, window } = await launchApp(dataDir, {
    transcriber: { theirLines: BUYER },
  });
  await setWindowSize(app, window, 1600, 900);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setMeetingKeys(window);
  await recordingMeeting(window);
  await panelOf(app);
  const sheet = await openMeetingSheet(window);

  // The panel opened with the recording: Call help is pressed, and hides it.
  const callHelp = sheet.getByTestId("meeting-call-help");
  await expect(callHelp).toHaveText("Call help");
  await expect(callHelp).toHaveAttribute("aria-pressed", "true");
  await expect(callHelp).toHaveAttribute("title", "Hide the call help panel");
  await expect.poll(() => held(app, PANEL_KEYS)).toBe(true);
  await pointAndClick(window, callHelp);
  await expect.poll(() => panelOpen(app)).toBe(false);
  await expect(callHelp).toHaveAttribute("aria-pressed", "false");
  await expect(callHelp).toHaveAttribute("title", `Show the call help panel (${PANEL_LABEL})`);

  // Paused, its keys go back to other apps; resumed, they are held again and the panel stays
  // hidden, the User's choice for this meeting. The shortcut shows it, and hides it again.
  await pointAndClick(window, sheet.getByTestId("meeting-sheet-pause"));
  await expect.poll(() => held(app, PANEL_KEYS)).toBe(false);
  await pointAndClick(window, sheet.getByTestId("meeting-sheet-resume"));
  await expect.poll(() => held(app, PANEL_KEYS)).toBe(true);
  await pressKeys(app, "panel");
  await panelOf(app);
  await expect(callHelp).toHaveAttribute("aria-pressed", "true");
  await pressKeys(app, "panel");
  await expect.poll(() => panelOpen(app)).toBe(false);
  await expect(callHelp).toHaveAttribute("aria-pressed", "false");

  // ⌘K has the same words and keys.
  await window.keyboard.press("ControlOrMeta+k");
  await window.keyboard.type("Show the call help panel");
  await expect(paletteFound(window).filter({ hasText: "Show the call help panel" })).toContainText(
    PANEL_LABEL,
  );
  if (SCREENSHOTS) {
    await window.evaluate(() =>
      Promise.all(document.getAnimations().map((animation) => animation.finished)),
    );
  }
  await shot(window, "call-help-palette-en");
  await window.keyboard.press("Enter");
  await panelOf(app);
  await expect(callHelp).toHaveAttribute("aria-pressed", "true");

  // Changed in Settings › Meetings with the others, held at once, and the tooltip says so.
  const settings = await openSettings(window, "meetings");
  const keys = settings.locator('[data-testid="help-keys"][data-kind="panel"]');
  await expect(settings.getByTestId("help-keys-row").first()).toContainText("Call help");
  await expect(keys).toHaveText(PANEL_LABEL);
  await shot(settings.getByTestId("help-settings"), "call-help-settings-en");
  await keys.click();
  await window.keyboard.press("Control+Alt+J");
  await expect(keys).toHaveText(mac ? "⌃⌥J" : "Ctrl+Alt+J");
  await expect.poll(() => held(app, "Ctrl+Alt+J")).toBe(true);
  await expect.poll(() => held(app, PANEL_KEYS)).toBe(false);
  await closeSettings(window);
  await pointAndClick(window, callHelp);
  await expect(callHelp).toHaveAttribute(
    "title",
    `Show the call help panel (${mac ? "⌃⌥J" : "Ctrl+Alt+J"})`,
  );

  await window.mouse.move(1, 1);
  await expectSheetFootOneRow(sheet);
  await shot(sheet, "call-help-sheet-en-1600");
  await setWindowSize(app, window, 1100, 800);
  await expectSheetFootOneRow(sheet);
  await shot(sheet, "call-help-sheet-en-1100");
  await (await core(window)).evaluate((bridge) =>
    bridge.updateSettings({ user: { language: "zh-CN" } }),
  );
  await expect(callHelp).toHaveText("通话助手");
  await expect(callHelp).toHaveAttribute(
    "title",
    `显示通话助手浮窗（${mac ? "⌃⌥J" : "Ctrl+Alt+J"}）`,
  );
  await pointAndClick(window, callHelp);
  await panelOf(app);
  await expect(callHelp).toHaveAttribute("title", "隐藏通话助手浮窗");
  await window.mouse.move(1, 1);
  await expectSheetFootOneRow(sheet);
  await shot(sheet, "call-help-sheet-zh-1100");
  await setWindowSize(app, window, 1600, 900);
  await expectSheetFootOneRow(sheet);
  await shot(sheet, "call-help-sheet-zh-1600");

  // Stopped, nothing is held.
  await stopMeeting(window);
  await expect.poll(() => held(app, "Ctrl+Alt+J")).toBe(false);
  await app.close();
});

// protects=a failed or empty own-AI Call Help reply says so in plain words in English and Chinese with nothing to pin or add on failure, and recovers on retry; fails_when=a failure leaves only a blank panel or adds/pins nothing.
test("help during the call: a reply with nothing to show says so, with nothing to pin or add on failure, in English and Chinese", async () => {
  const scenarioDir = await createDataFolder();
  await writeOwnAiControl(scenarioDir, { callHelpFail: true });
  const { app, window } = await launchWithOwnAi(dataDir, {
    transcriber: { theirLines: BUYER },
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await recordingMeeting(window);
    const panel = await panelOf(app);

    await pressHelpPrompt(panel, "Sum up so far");
    const problem = panel.getByTestId("help-problem");
    await expect(problem).toHaveText(
      "The selected AI could not answer. Try again from Call Help.",
      {
        timeout: 20_000,
      },
    );
    await expect(panel.getByTestId("help-pin")).toHaveCount(0);
    await expect(panel.getByTestId("help-add")).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type("Add the latest suggestion to the note");
    await expect(
      paletteFound(window).filter({ hasText: "Add the latest suggestion to the note" }),
    ).toHaveCount(0);
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette-search")).toBeHidden();
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type("Pin the latest suggestion");
    await expect(paletteFound(window).filter({ hasText: "Pin the latest suggestion" })).toHaveCount(
      0,
    );
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette-search")).toBeHidden();
    await expect(window.getByTestId("undo-message")).toHaveCount(0);

    await setLanguage(window, "zh-CN");
    await pressHelpPrompt(panel, "到目前为止的总结");
    await expect(problem).toHaveText("所选 AI 未能回答。请在通话助手中重试。", {
      timeout: 20_000,
    });
    await expect(panel.getByTestId("help-pin")).toHaveCount(0);

    await writeOwnAiControl(scenarioDir, { callHelpEmpty: true });
    const emptyZh = await pressHelp(panel, "到目前为止的总结");
    await expect(emptyZh.getByTestId("help-option")).toHaveText(
      "目前的会议转写稿还不足以回答这个问题。",
    );
    await setLanguage(window, "en");
    const emptyEn = await pressHelp(panel, "Sum up so far");
    await expect(emptyEn.getByTestId("help-option")).toHaveText(
      "The meeting transcript so far does not contain enough information to answer.",
    );

    await writeOwnAiControl(scenarioDir, null);
    const recovered = await pressHelp(panel, "Sum up so far");
    await expectLines(recovered);
    await expect(panel.getByTestId("help-pin")).toHaveCount(1);
    await app.close();
  } finally {
    await removeDataFolder(scenarioDir);
  }
});

test("help during the call follows the call's language: a Chinese call gets Chinese help in an English interface, for Sum up, What to ask next, and a template's button", async () => {
  const { app, window } = await launchWithOwnAi(dataDir, {
    transcriber: {
      lines: ["我们先看一下报价。", "团队版每个席位每月二十五美元。"],
      theirLines: ["企业版能便宜一点吗？", "四十个席位一共多少钱？"],
    },
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await recordingMeeting(window);
  const panel = await panelOf(app);
  const han = /\p{Script=Han}/u;

  const sum = await pressHelp(panel, "Sum up so far");
  await expectLines(sum);
  await expect(sum.getByTestId("help-option-say").first()).toHaveText(han);
  const ask = await pressHelp(panel, "What to ask next");
  await expectOptions(ask);
  await expect(ask.getByTestId("help-option-say").first()).toHaveText(han);
  await expect(ask.getByTestId("help-heading")).toHaveText(/^What to ask next · They said: “.+”$/);

  await (await core(window)).evaluate((bridge) =>
    bridge.updateSettings({ user: { language: "zh-CN" } }),
  );
  await pointAndClick(panel, panel.getByTestId("panel-template"));
  await pointAndClick(
    panel,
    panel.locator('[data-testid="panel-template-option"][data-template="sales"]'),
  );
  const objection = await pressHelp(panel, "处理异议");
  await expectOptions(objection);
  await expect(objection.getByTestId("help-option-say").first()).toHaveText(han);
  await expect(objection.getByTestId("help-heading")).toHaveText(/^处理异议 · 对方说：“.+”$/);
  await app.close();
});

test("help during the call on Windows and Linux: no shortcut is held until the User sets one in Settings › Meetings, which says so at 900 px in English and Chinese, and a key another app holds is refused", async () => {
  test.skip(mac, "macOS keeps its ⌃⌥ defaults, which the tests above cover.");
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 900, 800);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await recordingMeeting(window);
  const panel = await panelOf(app);

  for (const keys of [
    ...Array.from({ length: 9 }, (_, index) => `Ctrl+Shift+${index + 1}`),
    ...["1", "7", "H", "M"].map((key) => `Ctrl+Alt+${key}`),
  ]) {
    expect(await held(app, keys), keys).toBe(false);
  }
  await expect(panel.getByTestId("help-prompt").first()).toBeVisible();
  await expect(panel.getByTestId("help-prompt-keys")).toHaveCount(0);
  const mic = panel.getByTestId("panel-mic");
  await expect(mic).toHaveAttribute("title", "Pause my mic. The other side is still recorded");
  await window.keyboard.press("ControlOrMeta+k");
  await window.keyboard.type("Hide the call help panel");
  const hide = paletteFound(window).filter({ hasText: "Hide the call help panel" });
  await expect(hide).toHaveCount(1);
  await expect(hide).not.toContainText("Ctrl");
  await window.keyboard.press("Escape");

  // On Linux the panel has no field for quick notes (#2925): nothing offers one, its key included.
  const linux = process.platform === "linux";
  await window.keyboard.press("ControlOrMeta+k");
  await window.keyboard.type("Quick note");
  await expect(paletteFound(window).filter({ hasText: "Quick note" })).toHaveCount(linux ? 0 : 1);
  await window.keyboard.press("Escape");
  await expect(panel.getByTestId("quick-note-field")).toHaveCount(linux ? 0 : 1);
  await expect(panel.getByTestId("help-more")).toHaveText(linux ? "More…" : "More…/");

  const settings = await openSettings(window, "meetings");
  const rows = settings.getByTestId("help-keys-row");
  await expect(rows).toHaveCount(linux ? 9 : 10);
  await expect(settings.locator('[data-testid="help-keys"][data-kind="note"]')).toHaveCount(
    linux ? 0 : 1,
  );
  const field = (kind: string) =>
    settings.locator(`[data-testid="help-keys"][data-kind="${kind}"]`);
  const remove = settings.getByTestId("help-keys-remove");
  const problem = settings.getByTestId("help-keys-problem");
  const hint = settings
    .getByTestId("help-settings")
    .getByText("Keys you set work over the meeting app, only while recording.");
  const hintZh = settings.getByText("设置的快捷键可在会议应用中使用，仅在录制时有效。");
  await expect(hint).toBeVisible();
  for (const row of await rows.all()) {
    await expect(row.getByTestId("help-keys")).toHaveText("No key set");
  }
  await expect(remove).toHaveCount(0);
  await expectRowsFit(settings, rows);
  await shot(settings, "meeting-keys-none-en-900");

  await field("mic").click();
  await expect(field("mic")).toHaveText("Press the new keys…");
  await window.keyboard.press("Control+Alt+F8");
  await expect(field("mic")).toHaveText("Ctrl+Alt+F8");
  await expect.poll(() => held(app, "Ctrl+Alt+F8")).toBe(true);
  await expect(remove).toHaveCount(1);
  await expect(mic).toHaveAttribute(
    "title",
    "Pause my mic. The other side is still recorded (Ctrl+Alt+F8)",
  );
  await expectRowsFit(settings, rows);
  await field("mic").scrollIntoViewIfNeeded();
  await shot(settings, "meeting-keys-set-en-900");

  await field("say").click();
  await window.keyboard.press("Control+Alt+F8");
  await expect(problem).toHaveText("Already the shortcut for “Pause my mic”");
  await expect(field("say")).toHaveText("No key set");

  await app.evaluate(({ globalShortcut }) =>
    globalShortcut.register("Ctrl+Alt+F9", () => undefined),
  );
  await field("say").click();
  await window.keyboard.press("Control+Alt+F9");
  await expect(problem).toHaveText("In use by another app · Choose another");
  await expect(field("say")).toHaveText("No key set");
  await expect.poll(() => held(app, "Ctrl+Alt+F9")).toBe(true);
  await pointAndClick(window, problem.getByRole("button", { name: "Choose another" }));
  await expect(problem).toHaveCount(0);
  await expect(field("say")).toHaveText("Press the new keys…");
  await window.keyboard.press("Escape");
  await expect(field("say")).toHaveText("No key set");

  await setLanguage(window, "zh-CN");
  await expect(hint).toBeHidden();
  await expect(hintZh).toBeVisible();
  await expect(field("say")).toHaveText("未设置快捷键");
  await expect(field("panel")).toHaveText("未设置快捷键");
  await expect(field("mic")).toHaveText("Ctrl+Alt+F8");
  await expect(remove).toHaveText("移除");
  await expectRowsFit(settings, rows);
  await field("mic").scrollIntoViewIfNeeded();
  await shot(settings, "meeting-keys-set-zh-900");

  await remove.click();
  await expect(field("mic")).toHaveText("未设置快捷键");
  await expect(remove).toHaveCount(0);
  await hintZh.scrollIntoViewIfNeeded();
  await shot(settings, "meeting-keys-none-zh-900");
  await expect.poll(() => held(app, "Ctrl+Alt+F8")).toBe(false);
  await setLanguage(window, "en");
  await expect(field("mic")).toHaveText("No key set");
  await expect(mic).toHaveAttribute("title", "Pause my mic. The other side is still recorded");
  await closeSettings(window);
  await stopMeeting(window);
  await app.close();
});

async function expectRowsFit(settings: Locator, rows: Locator): Promise<void> {
  const page = await settings.getByTestId("help-settings").boundingBox();
  if (!page) throw new Error("Settings › Meetings isn't drawn.");
  for (const row of await rows.all()) {
    const [box, controls] = await Promise.all([
      row.boundingBox(),
      row.getByTestId("help-keys").boundingBox(),
    ]);
    if (!box || !controls) throw new Error("A shortcut row isn't drawn.");
    expect(box.x).toBeGreaterThanOrEqual(page.x - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(page.x + page.width + 1);
    expect(controls.x).toBeGreaterThanOrEqual(box.x - 1);
    expect(controls.x + controls.width).toBeLessThanOrEqual(box.x + box.width + 1);
  }
}

import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge, Meeting } from "../src/core/api";
import { parseClockTime } from "../src/shared/clock";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
  stopMeeting,
  turnOf,
} from "./app";
import { encode, film } from "./feel";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/**
 * A saved Meeting's Transcript plays from a clicked word while its audio is kept, and a line
 * splits at a word to say who spoke the rest (#138). The app starts muted: nothing is heard on
 * the computer the spec runs on. Set INCARNAMIND_SCREENSHOTS to keep stills and a film.
 */
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function shot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

async function recordOnClose(app: ElectronApplication, window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  const frames = resolve(SCREENSHOTS, `${name}-frames`);
  const stop = await film(window, frames);
  const close = app.close.bind(app);
  let closing: Promise<void> | undefined;
  app.close = () => {
    closing ??= (async () => {
      try {
        await stop();
        await encode(frames, resolve(SCREENSHOTS, `${name}.mp4`));
      } finally {
        await close();
      }
    })();
    return closing;
  };
}

const WORDS = {
  en: {
    what: "Transcribed automatically. Names, numbers and “not” can be misheard.",
    tell: "Tell everyone you’re recording.",
    whole:
      "Transcribed automatically. Names, numbers and “not” can be misheard. Click a word to play from there.",
    playHere: "Play from here",
    pause: "Pause (Space)",
    play: "Play (Space)",
    spaceToPause: "Space to pause",
    whoRest: "Who speaks the rest?",
    newSpeaker: "New speaker…",
    name: "Sam",
    split: "Split the line",
    splitCommand: "Split the line here",
    pauseCommand: "Pause the meeting audio",
    showTranscript: "Show the Transcript",
    showNotes: "Show notes",
  },
  "zh-CN": {
    what: "自动转写，人名、数字和“不”字可能听错。",
    tell: "告诉所有人你正在录制。",
    whole: "自动转写，人名、数字和“不”字可能听错。点一个词，从那里开始播放。",
    playHere: "从这里播放",
    pause: "暂停（空格）",
    play: "播放（空格）",
    spaceToPause: "按空格暂停",
    whoRest: "后半句是谁说的？",
    newSpeaker: "新建发言人…",
    name: "王丽",
    split: "已拆分这一行",
    splitCommand: "在此处拆分这一行",
    pauseCommand: "暂停会议音频",
    showTranscript: "显示转写稿",
    showNotes: "显示笔记",
  },
} as const;

const meetingsOf = (window: Page): Promise<Meeting[]> =>
  window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMeetings(),
  );

/** A line's start and end, in ms, as its `data-line` names it. */
async function spanOf(line: Locator): Promise<{ startMs: number; endMs: number }> {
  const [start, end] = ((await line.getAttribute("data-line")) ?? "").split("-");
  return { startMs: Number(start), endMs: Number(end) };
}

/** Who speaks a line, as its turn says. */
const speakerOf = (line: Locator) => turnOf(line).getByTestId("transcript-speaker");

/** Where the player says it is, in ms, to the second it shows. */
async function playerAt(player: Locator): Promise<number> {
  const [at] = (await player.getByTestId("transcript-player-time").innerText()).split(" / ");
  return parseClockTime(at ?? "") ?? Number.NaN;
}

/** Fully inside the box of `outer`, as laid out now. */
async function expectInside(inner: Locator, outer: Locator): Promise<void> {
  const box = await inner.boundingBox();
  const frame = await outer.boundingBox();
  if (!box || !frame) throw new Error("Not shown.");
  expect(box.x).toBeGreaterThanOrEqual(frame.x);
  expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
  expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height);
}

for (const language of ["en", "zh-CN"] as const) {
  test.describe(`Playing a Transcript from a word, and splitting a line (${language})`, () => {
    let dataDir: string;
    test.beforeEach(async () => {
      dataDir = await createDataFolder();
    });
    test.afterEach(async () => {
      await removeDataFolder(dataDir);
    });

    // protects=while a saved Meeting's audio is kept, its words say "Play from here", the line at the Transcript sheet's head says so, and a click plays from that word; while it records the sheet's line only asks the User to tell everyone and no word offers to play; once the audio is deleted the head line says only what a Transcript is, and a selection of the sheet never takes it: the player shows where it is within the clicked line, Space pauses and plays again from the line, and Esc closes it; Enter at a word splits the line, asks who speaks the rest, and one ⌘Z sets the line back; Right puts the caret on a line's words and Esc keeps the rest's Speaker; ⌘K splits and plays; once the audio is deleted words don't offer to play and nothing breaks; at 1,100 px in English and Chinese the player sits inside the Transcript; fails_when=a click doesn't play or plays from outside its line, Space scrolls instead of pausing, Enter adds to the note with a caret, the split asks nothing, Undo takes two steps, or a word offers to play once the audio is gone; no_claim=the sound itself (the app is muted), and word times from a cloud service, which the core tests cover.
    test("a word plays from where it was said, and a line splits at a word with one Undo", async () => {
      const words = WORDS[language];
      const { app, window } = await launchApp(dataDir, {
        switches: ["--mute-audio"],
      });
      await setWindowSize(app, window, 1100, 720);
      await recordOnClose(app, window, `transcript-play-split-${language}`);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);

      await recordMeeting(window);
      await expect
        .poll(async () => (await meetingsOf(window))[0]?.transcript?.lines ?? 0, {
          timeout: 30_000,
        })
        .toBeGreaterThanOrEqual(14);

      // While it records, the sheet's one line asks the User to tell everyone, and says nothing
      // of playing (#3762).
      const transcript = window.getByTestId("meeting-sheet");
      const headLine = transcript.getByTestId("transcript-head").filter({ visible: true });
      await runCommand(window, "meeting.showTranscript", words.showTranscript);
      await expect(transcript.getByTestId("transcript-line").first()).toBeVisible();
      await expect(transcript.getByText(words.tell, { exact: true })).toBeVisible();
      await expect(headLine).toHaveCount(0);
      await expect(transcript.locator(`[data-word][title="${words.playHere}"]`)).toHaveCount(0);
      await shot(window, `transcript-head-recording-${language}`);
      await runCommand(window, "meeting.showNotes", words.showNotes);
      await expect(transcript).toBeHidden();

      await stopMeeting(window);
      await expect
        .poll(async () => (await meetingsOf(window))[0]?.transcript?.state, { timeout: 30_000 })
        .toBe("saved");
      await expect(transcript).toBeHidden();
      await runCommand(window, "meeting.showTranscript", words.showTranscript);
      const lines = transcript.getByTestId("transcript-line");
      await expect(lines.first()).toBeVisible();
      const count = await lines.count();

      // Saved, with its audio: the head line says how, and every word offers to play from where
      // it was said. A selection of the whole view takes the Transcript's words, not the line.
      await expect(headLine).toHaveText(words.whole);
      const selected = await transcript.evaluate((view) => {
        const selection = getSelection();
        selection?.selectAllChildren(view);
        const taken = selection?.toString() ?? "";
        selection?.removeAllRanges();
        return taken;
      });
      expect(selected).toContain(
        (await lines.first().locator("[data-word]").first().innerText()).trim(),
      );
      expect(selected).not.toContain(words.what);
      const line = lines.nth(1);
      const word = line.locator("[data-word]").nth(3);
      await expect(word).toHaveAttribute("title", words.playHere);
      await shot(window, `transcript-word-${language}`);

      // A click plays from the word: the player says where, within the clicked line, and on by
      // no more than the time since.
      const clicked = Date.now();
      await pointAndClick(window, word);
      const player = transcript.getByTestId("transcript-player");
      await expect(player).toBeVisible();
      await expect(headLine).toHaveText(words.whole);
      const toggle = player.getByTestId("transcript-player-toggle");
      await expect(toggle).toHaveAttribute("title", words.pause);
      await expect(player).toContainText(words.spaceToPause);
      const { startMs, endMs } = await spanOf(line);
      const at = await playerAt(player);
      expect(at).toBeGreaterThanOrEqual(startMs - 1250);
      expect(at).toBeLessThanOrEqual(endMs + (Date.now() - clicked));
      // Each word washed as being said is in a line said then: two at once when two people talk.
      const playing = await transcript.evaluate((root) => ({
        time: root.querySelector("[data-testid='transcript-player-time']")?.textContent ?? "",
        lines: [...root.querySelectorAll("[data-word][data-playing]")].map(
          (each) => each.closest("[data-line]")?.getAttribute("data-line") ?? "",
        ),
      }));
      const now = parseClockTime(playing.time.split(" / ")[0] ?? "") ?? Number.NaN;
      expect(playing.lines.length).toBeGreaterThan(0);
      for (const each of playing.lines) {
        const [from, to] = each.split("-").map(Number);
        expect(now).toBeGreaterThan((from ?? 0) - 1000);
        expect(now).toBeLessThanOrEqual(to ?? 0);
      }
      await expect(word).toHaveAttribute("data-caret", "true");
      await expectInside(player, transcript);
      await shot(window, `transcript-play-${language}`);

      // Space pauses and plays again, from the line; Esc closes the player.
      await expect(line).toBeFocused();
      const scrolled = await transcript
        .getByTestId("viewer-transcript")
        .evaluate((each) => each.scrollTop);
      await window.keyboard.press("Space");
      await expect(toggle).toHaveAttribute("title", words.play);
      await window.keyboard.press("Space");
      await expect(toggle).toHaveAttribute("title", words.pause);
      expect(
        await transcript.getByTestId("viewer-transcript").evaluate((each) => each.scrollTop),
      ).toBe(scrolled);
      await window.keyboard.press("Escape");
      await expect(player).toHaveCount(0);
      await expect(word).toHaveAttribute("data-caret", "true");

      // Enter at the word splits the line there and asks who speaks the rest.
      const before = await line.locator("[data-word]").allInnerTexts();
      await window.keyboard.press("Enter");
      await expect(lines).toHaveCount(count + 1);
      const menu = window.locator('[data-testid="speaker-menu"]:popover-open');
      await expect(menu).toBeVisible();
      await expect(menu.getByText(words.whoRest)).toBeVisible();
      await shot(window, `transcript-split-${language}`);
      await pointAndClick(window, menu.getByTestId("speaker-new"));
      await window.keyboard.insertText(words.name);
      await window.keyboard.press("Enter");
      await expect(menu).toHaveCount(0);
      const head = lines.nth(1);
      const rest = lines.nth(2);
      await expect(head.locator("[data-word]")).toHaveText(before.slice(0, 3));
      await expect(rest.locator("[data-word]")).toHaveText(before.slice(3));
      await expect(speakerOf(rest)).toHaveText(words.name);
      expect((await spanOf(rest)).startMs).toBeGreaterThan(startMs);
      await expect(window.getByTestId("undo-line")).toContainText(words.split);
      await expect(rest).toBeFocused();
      await shot(window, `transcript-split-named-${language}`);

      // One ⌘Z sets the line back whole, its Speaker as before.
      await window.keyboard.press("ControlOrMeta+z");
      await expect(lines).toHaveCount(count);
      await expect(lines.nth(1).locator("[data-word]")).toHaveText(before);

      // The keyboard: Right puts the caret on the line's words, Enter splits there, and Esc in
      // the menu keeps the rest with the same Speaker.
      const speaker = await speakerOf(lines.nth(1)).innerText();
      await lines.nth(1).focus();
      await window.keyboard.press("ArrowRight");
      await expect(lines.nth(1).locator("[data-word]").first()).toHaveAttribute(
        "data-caret",
        "true",
      );
      await window.keyboard.press("Enter");
      await expect(lines).toHaveCount(count);
      await window.keyboard.press("ArrowRight");
      await window.keyboard.press("ArrowRight");
      await expect(lines.nth(1).locator("[data-word]").nth(2)).toHaveAttribute(
        "data-caret",
        "true",
      );
      await window.keyboard.press("Enter");
      await expect(menu).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(lines).toHaveCount(count + 1);
      await expect(speakerOf(lines.nth(2))).toHaveText(speaker);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(lines).toHaveCount(count);

      // ⌘K: the caret's line splits, and plays from the caret.
      await pointAndClick(window, lines.nth(1).locator("[data-word]").nth(2));
      await window.keyboard.press("Escape");
      await expect(player).toHaveCount(0);
      await runCommand(window, "meeting.playFromHere", words.playHere);
      await expect(player).toBeVisible();
      await runCommand(window, "meeting.splitLine", words.splitCommand);
      await expect(menu).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(lines).toHaveCount(count + 1);

      // ⌘K pauses what plays, and the player's × closes it.
      const again = lines.nth(4).locator("[data-word]").nth(1);
      await pointAndClick(window, again);
      await expect(toggle).toHaveAttribute("title", words.pause);
      await runCommand(window, "meeting.togglePlayback", words.pauseCommand);
      await expect(toggle).toHaveAttribute("title", words.play);
      await pointAndClick(window, player.getByTestId("transcript-player-close"));
      await expect(player).toHaveCount(0);
      await pointAndClick(window, again);
      await expect(player).toBeVisible();

      // Once the audio is deleted, words don't offer to play, and the player goes.
      await window.evaluate(
        async (meetingId) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.deleteMeetingAudio(meetingId);
        },
        (await meetingsOf(window))[0]?.id ?? "",
      );
      await expect(player).toHaveCount(0);
      await expect(headLine).toHaveText(words.what);
      const gone = lines.nth(4).locator("[data-word]").nth(1);
      await expect(gone).not.toHaveAttribute("title", words.playHere);
      await pointAndClick(window, gone);
      await expect(gone).toHaveAttribute("data-caret", "true");
      await expect(player).toHaveCount(0);
      await expect(lines).toHaveCount(count + 1);
      await shot(window, `transcript-audio-deleted-${language}`);
      await app.close();
    });
  });
}

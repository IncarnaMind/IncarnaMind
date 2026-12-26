import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge, Meeting } from "../src/core/api";
import { FAKE_LINES } from "../src/core/transcription/fake";
import {
  capture,
  createDataFolder,
  dismissChatSetup,
  emit,
  frontMindName,
  launchApp,
  leaveText,
  paletteFound,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  useOutputLocation,
} from "./app";
import {
  assertNoBuiltInChatModel,
  checkAndCiteInNote,
  connectOwnAiStandIn,
  launchWithOwnAi,
} from "./ownAiStandIn";

/*
 * A voice memo (#1568): + › Voice memo and ⌘K record at once, the first time too (#3762), the bar
 * reads "Voice memo · 00:42 · Pause · Stop" with no call's parts, and Stop writes the note as one
 * Undo: a title line that names the Mind, then the speech with its times; with no model, the
 * Transcript as it is.
 */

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

const ZH_LINES = ["我们先定一下发布日期。", "发布推迟到十一月十八日。", "合作伙伴预览保持不变。"];

const WORDS = {
  en: {
    menu: "Voice memo",
    command: "Record a voice memo",
    stop: "Stop recording",
    bar: "Voice memo",
    hint: "Speak, then Stop: your note is written here.",
    written: "Memo written",
    undone: "Memo undone",
    asIs: "Transcript written in as it is: connect your AI first",
    title: FAKE_LINES[0]?.split(" ").slice(0, 4).join(" ") ?? "",
    dated: /^Voice memo, /,
  },
  "zh-CN": {
    menu: "语音备忘",
    command: "录一段语音备忘",
    stop: "停止录制",
    bar: "语音备忘",
    hint: "说完后停止录制，笔记就会写在这里。",
    written: "已写入语音备忘",
    undone: "已撤销语音备忘",
    asIs: "已按原样写入转写稿：请先连接你的 AI",
    title: (ZH_LINES[0] ?? "").replace("。", ""),
    dated: /^语音备忘，/,
  },
} as const;

const bridge = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

const memosOf = async (window: Page): Promise<Meeting[]> =>
  (await (await bridge(window)).evaluate((core) => core.listMeetings())).filter(
    (each) => each.kind === "memo",
  );

const mindCount = async (window: Page) =>
  (await (await bridge(window)).evaluate((core) => core.listMinds())).length;

const heard = (window: Page, lines: number) =>
  expect
    .poll(async () => (await memosOf(window))[0]?.transcript?.lines ?? 0, { timeout: 30_000 })
    .toBeGreaterThanOrEqual(lines);

async function expectBarFits(bar: Locator): Promise<void> {
  const layout = await bar.evaluate((element) => {
    const controls = element.querySelector<HTMLElement>('[data-testid="meeting-controls"]');
    if (!controls) throw new Error("The bar has no controls.");
    const frame = controls.getBoundingClientRect();
    const middle = (box: DOMRect) => box.top + box.height / 2;
    const seen = [...controls.children].filter(
      (each): each is HTMLElement => each instanceof HTMLElement && each.offsetParent !== null,
    );
    const page = element.closest<HTMLElement>('[data-testid="mind-editor"]')?.parentElement;
    return {
      oneRow: seen.every(
        (each) => Math.abs(middle(each.getBoundingClientRect()) - middle(frame)) < 2,
      ),
      inside: seen.every((each) => each.getBoundingClientRect().right <= frame.right + 1),
      fits: element.scrollWidth <= element.clientWidth + 1,
      noPageScroll: page ? page.scrollWidth <= page.clientWidth + 1 : true,
    };
  });
  expect(layout).toEqual({ oneRow: true, inside: true, fits: true, noPageScroll: true });
}

async function expectNoCallParts(bar: Locator): Promise<void> {
  for (const testId of ["meeting-mic", "meeting-mark", "meeting-call-help", "meeting-more"]) {
    await expect(bar.getByTestId(testId), testId).toHaveCount(0);
  }
  // A call's control at the Note's foot and its Transcript sheet are not a memo's (#3762).
  const window = bar.page();
  for (const testId of ["meeting-foot", "meeting-sheet", "meeting-call-help"]) {
    await expect(window.getByTestId(testId), testId).toHaveCount(0);
  }
}

async function expectNote(window: Page, title: string): Promise<void> {
  const notes = window.getByTestId("mind-editor");
  const heading = notes.locator("h1").first();
  await expect(heading).toHaveText(title, { timeout: 30_000 });
  await expect(heading.locator(".generated-text")).toHaveCount(1);
  await expect(notes.locator("p").first()).not.toHaveText("");
  await expect(frontMindName(window)).toHaveText(title);
}

for (const [language, width] of [
  ["en", 1600],
  ["zh-CN", 900],
] as const) {
  test(`+ › Voice memo records at once the first time too, with no card and no call's parts, and Stop lets the User's own AI write a titled note with its times, one Undo (${language}, ${width}px)`, async () => {
    const words = WORDS[language];
    const { app, window } = await launchWithOwnAi(dataDir, {
      ...(language === "zh-CN" && { transcriber: { lines: ZH_LINES } }),
    });
    await setWindowSize(app, window, width, 820);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await connectOwnAiStandIn(window);
    await assertNoBuiltInChatModel(window);
    await useOutputLocation(window, sources);
    try {
      await pointAndClick(window, window.getByTestId("plus-menu"));
      const item = window.getByTestId("plus-record-memo");
      await expect(item).toHaveText(words.menu);
      await pointAndClick(window, item);

      // The first time on this device too, it records at once: no card or dialog to read first.
      const bar = window.getByTestId("meeting-bar");
      await expect(bar).toHaveAttribute("data-status", "recording");
      await expect(window.locator("dialog[open]")).toHaveCount(0);
      await expect(bar).toHaveAttribute("data-kind", "memo");
      await expect(bar.getByTestId("meeting-state")).toHaveText(words.bar);
      await expect(bar.getByTestId("meeting-time")).toHaveText(/^\d{1,2}:\d{2}$/);
      await expect(bar.getByTestId("meeting-pause")).toBeVisible();
      await expect(bar.getByTestId("meeting-stop")).toBeVisible();
      await expectNoCallParts(bar);
      await expect(window.getByTestId("help-strip")).toHaveCount(0);
      await expectBarFits(bar);
      await expect(window.getByTestId("end-hint")).toHaveText(words.hint);
      expect(await mindCount(window)).toBe(1);
      expect((await memosOf(window))[0]).toMatchObject({ status: "recording", systemAudio: false });

      await pointAndClick(window, bar.getByTestId("meeting-pause"));
      await expect(bar).toHaveAttribute("data-status", "paused");
      await pointAndClick(window, bar.getByTestId("meeting-resume"));
      await expect(bar).toHaveAttribute("data-status", "recording");
      await heard(window, 2);
      await pointAndClick(window, bar.getByTestId("meeting-stop"));
      await pointAndClick(window, window.getByTestId("meeting-audio-delete"));
      const audioQuestion = window.getByTestId("meeting-audio-confirm");
      await expect(audioQuestion).toContainText(
        language === "en"
          ? "Delete this recording’s audio for good? The note stays."
          : "永久删除这段录音的音频？笔记会保留。",
      );
      await capture(window, `memo-audio-question-${language}`);
      await pointAndClick(
        window,
        audioQuestion.getByRole("button", { name: language === "en" ? "Keep it" : "保留" }),
      );
      const ready = window.getByTestId("meeting-agent-notes");
      await expect(ready).toBeVisible({ timeout: 30_000 });
      await pointAndClick(window, ready.getByRole("button"));
      await expect(window.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
        timeout: 60_000,
      });
      await expectNote(window, words.title);

      const undo = window.getByTestId("note-ask-undo");
      await expect(undo).toBeVisible({ timeout: 15_000 });
      await pointAndClick(window, undo);
      await expect(window.getByTestId("mind-editor").locator("h1")).toHaveCount(0);
      await expect(window.getByTestId("mind-editor").getByTestId("citation")).toHaveCount(0);
      // Redo and Check on the files path adds the Transcript's timestamp Citations.
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expectNote(window, words.title);
      await checkAndCiteInNote(window);
      await expect(
        window.getByTestId("mind-editor").locator("p").getByTestId("citation-chip-text").first(),
      ).toHaveText(/^\d{1,2}:\d{2}$/);
    } finally {
      await app.close();
    }
  });
}

for (const [language, width] of [
  ["zh-CN", 900],
  ["en", 1600],
] as const) {
  test(`⌘K records a voice memo into the empty Mind in front, by keyboard alone; its title line names that Mind, and ⌘Z takes the note back (${language}, ${width}px)`, async () => {
    const words = WORDS[language];
    const { app, window } = await launchWithOwnAi(dataDir, {
      ...(language === "zh-CN" && { transcriber: { lines: ZH_LINES } }),
    });
    await setWindowSize(app, window, width, 820);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await connectOwnAiStandIn(window);
    await assertNoBuiltInChatModel(window);
    await useOutputLocation(window, sources);
    try {
      await window.keyboard.press("ControlOrMeta+t");
      await expect.poll(() => mindCount(window)).toBe(1);

      await window.keyboard.press("ControlOrMeta+k");
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await window.keyboard.type(words.command);
      await expect(paletteFound(window).first()).toContainText(words.command);
      await window.keyboard.press("Enter");

      const bar = window.getByTestId("meeting-bar");
      await expect(bar).toHaveAttribute("data-status", "recording");
      await expect(bar.getByTestId("meeting-state")).toHaveText(words.bar);
      await expectBarFits(bar);
      // In the Mind that was in front: none is made.
      expect(await mindCount(window)).toBe(1);

      await heard(window, 2);
      await window.keyboard.press("ControlOrMeta+k");
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await window.keyboard.type(words.stop);
      await expect(paletteFound(window).first()).toContainText(words.stop);
      await window.keyboard.press("Enter");

      const ready = window.getByTestId("meeting-agent-notes");
      await expect(ready).toBeVisible({ timeout: 30_000 });
      await pointAndClick(window, ready.getByRole("button"));
      await expect(window.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
        timeout: 60_000,
      });
      await expectNote(window, words.title);
      expect(await mindCount(window)).toBe(1);
      await expect(window.getByTestId("note-ask-undo")).toBeVisible({ timeout: 15_000 });

      await leaveText(window);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(window.getByTestId("mind-editor")).toHaveText("");
      await expect(window.getByTestId("mind-editor").getByTestId("citation")).toHaveCount(0);
      await expect(window.getByTestId("note-ask-undo")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}

test("in a narrow group, the line under a memo's bar shows whole (#5175)", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1440, 820);
  await dismissChatSetup(window);
  try {
    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-record-memo"));
    await expect(window.getByTestId("meeting-bar")).toHaveAttribute("data-status", "recording");
    const groups = window.getByTestId("tab-group");
    for (const count of [2, 3]) {
      await window.keyboard.press("ControlOrMeta+Alt+Backslash");
      await expect(groups).toHaveCount(count);
    }
    const bar = groups.nth(2).getByTestId("meeting-bar");
    // Paused, so no event of the engine's replaces what the test shows.
    await pointAndClick(window, bar.getByTestId("meeting-pause"));
    await expect(bar).toHaveAttribute("data-status", "paused");
    const [memo] = await memosOf(window);
    await emit(app, "meetings.changed", [
      { ...memo, transcript: { ...memo?.transcript, state: "behind", problem: null } },
    ]);
    const line = bar.getByTestId("meeting-transcript-line");
    await expect(line).toHaveText("Not all transcribed yet; it catches up when you stop.");
    const cut = await line.evaluate((element) =>
      [element, ...element.querySelectorAll("*")].some(
        (each) =>
          each.scrollWidth > each.clientWidth && getComputedStyle(each).display !== "inline",
      ),
    );
    expect(cut).toBe(false);
  } finally {
    await app.close();
  }
});

test("with no model, Stop writes the Transcript in as it is, under a dated title line, and says why", async () => {
  const words = WORDS.en;
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1100, 820);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await useOutputLocation(window, sources);
  try {
    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-record-memo"));
    const bar = window.getByTestId("meeting-bar");
    await expect(bar).toHaveAttribute("data-status", "recording");
    await heard(window, 2);
    await pointAndClick(window, bar.getByTestId("meeting-stop"));

    const line = window.getByTestId("meeting-fill-line");
    await expect(line).toContainText(words.asIs, { timeout: 30_000 });
    const notes = window.getByTestId("mind-editor");
    await expect(notes.locator("h1")).toHaveText(words.dated);
    await expect(notes.locator("p").filter({ hasText: FAKE_LINES[0] as string })).toHaveCount(1);
    await expect(notes.locator("p").first().getByTestId("citation-chip-text")).toHaveText(
      /^\d{1,2}:\d{2}$/,
    );
    await expect(frontMindName(window)).toHaveText(words.dated);

    // What was recorded is under the memo's own line, and folds away again.
    const details = window.getByTestId("meeting-details-toggle");
    await expect(details).toHaveAttribute("aria-expanded", "false");
    await pointAndClick(window, details);
    await expect(details).toHaveAttribute("aria-expanded", "true");
    await expect(window.getByTestId("meeting-details")).toBeVisible();
    await pointAndClick(window, details);
    await expect(window.getByTestId("meeting-details")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

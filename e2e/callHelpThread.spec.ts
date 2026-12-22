import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  createDataFolder,
  dismissChatSetup,
  firstTranscriptLine,
  panelOf,
  pointAndClick,
  pressHeldKeys,
  pressHelp,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setMeetingKeys,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

/**
 * The call-help panel's thread and its typed question on the User's own AI (#2925, #4256):
 * Note | Ask at the field's left, a question asked in Ask answered from the call's confirmed
 * speech with its verified Transcript Citation quote drawn under it, the Meeting's conversation
 * shown oldest first with its earlier items one line each, "/" prompts in Ask, and a panel that
 * stays under 60% of the screen and scrolls inside with zero layout shift while hovered.
 * Built-in streaming re-ask lives in `meetingInAppModel.spec.ts`.
 */
const LINUX = process.platform === "linux";
const NO_FIELD = "On Linux the panel has no field (#2925), so no typed question.";

const CALLS = {
  en: {
    buyer: [
      "Can you do thirty-five dollars a seat for Enterprise?",
      "How much is the Enterprise plan per seat, and does it include single sign-on?",
    ],
    mine: ["Our confirmed Enterprise plan rate is $45 per seat a month, single sign-on included."],
    say: "What should I say?",
    answer: "Answer their question",
    sumUp: "Sum up so far",
    question: "What is the confirmed Enterprise plan rate per seat?",
    reply: "$45 per seat",
    ask: "Ask",
    note: "Note",
    placeholder: "Ask about this call…",
  },
  zh: {
    buyer: ["企业版能便宜一点吗？", "Enterprise 每个席位多少钱，包含单点登录吗？"],
    mine: ["已确认的企业版报价为每个席位每月 45 美元，包含单点登录。"],
    say: "我该怎么说？",
    answer: "回答对方的问题",
    sumUp: "到目前为止的总结",
    question: "已确认的企业版报价是多少？",
    reply: "每个席位每月 45 美元",
    ask: "追问",
    note: "笔记",
    placeholder: "问问这场通话…",
  },
} as const;

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const core = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

/** A call recording on the User's own AI stand-in with both sides speaking. */
async function recording(language: keyof typeof CALLS = "en") {
  const { app, window } = await launchWithOwnAi(dataDir, {
    transcriber: { theirLines: CALLS[language].buyer, lines: CALLS[language].mine },
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await setMeetingKeys(window);
  await connectOwnAiStandIn(window);
  if (language === "zh") await setLanguage(window, "zh-CN");
  await recordMeeting(window);
  await firstTranscriptLine(window);
  return { app, window, panel: await panelOf(app) };
}

const newest = (panel: Page) => panel.getByTestId("help-suggestion").last();
const earlierLines = (panel: Page) => panel.getByTestId("help-earlier");
const windowHeight = (panel: Page) => panel.evaluate(() => window.innerHeight);
const panelFocused = async (app: ElectronApplication, panel: Page) =>
  (await app.browserWindow(panel)).evaluate((win) => win.isFocused());

/** Chooses a mode of the field by its label, as a person clicks it. */
const chooseMode = (panel: Page, label: string) =>
  pointAndClick(panel, panel.getByTestId("field-mode").locator("label").filter({ hasText: label }));

/** Asks a question in Ask: a click in the field, the question, Enter; resolves once it is answered. */
async function askInPanel(panel: Page, question: string): Promise<Locator> {
  await pointAndClick(panel, panel.getByTestId("quick-note-field"));
  await panel.keyboard.type(question);
  await panel.keyboard.press("Enter");
  const answer = newest(panel);
  await expect(answer.getByTestId("help-heading")).toHaveText(question);
  await expect(answer).toHaveAttribute("data-status", "done", { timeout: 20_000 });
  return answer;
}

for (const language of ["en", "zh"] as const) {
  const said = CALLS[language];
  test(`typed question (${language}): a prompt, then a question in Ask, cited to the transcript, its quote found; the prompt is one line that opens on click; the field starts in Ask and is in Ask after a collapse and a closed panel, and "/" asks a prompt in it`, async () => {
    test.skip(LINUX, NO_FIELD);
    test.setTimeout(120_000);
    const { app, window, panel } = await recording(language);
    const field = panel.getByTestId("quick-note-field");

    await pressHelp(panel, said.answer);
    // The field starts in Ask; Note and back are two clicks.
    await expect(panel.getByTestId("field-mode-ask")).toBeChecked();
    await chooseMode(panel, said.note);
    await expect(panel.getByTestId("field-mode-note")).toBeChecked();
    await chooseMode(panel, said.ask);
    await expect(panel.getByTestId("field-mode-ask")).toBeChecked();
    await expect(field).toHaveAttribute("placeholder", said.placeholder);
    // Choosing a mode is a click on a button: the meeting app keeps the keyboard.
    expect(await panelFocused(app, panel)).toBe(false);

    await expect
      .poll(
        () =>
          window.evaluate(async (needle) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const live = (await bridge.listMeetings()).find((each) => each.status !== "stopped");
            const documentId = live?.transcript?.documentId;
            if (!documentId) return false;
            try {
              const doc = await bridge.readDocumentText(documentId);
              return doc.pages.some((page) => page.text.includes(needle));
            } catch {
              return false;
            }
          }, said.reply),
        { timeout: 20_000 },
      )
      .toBe(true);
    const answer = await askInPanel(panel, said.question);
    await expect(answer.getByTestId("help-option-say").first()).toContainText(said.reply);
    await expect(field).toHaveValue("");
    await expect(field).toBeFocused();
    const source = answer.getByTestId("help-source").first();
    await expect(source).toHaveText(language === "en" ? /^Source 1 · / : /^原话 1 · /);
    await pointAndClick(panel, source.locator("summary"));
    await expect(source.locator("blockquote")).toContainText(said.reply);

    // The prompt before it is one line: its time, its name and the start of its reply.
    await expect(earlierLines(panel)).toHaveCount(1);
    await expect(earlierLines(panel)).toHaveText(new RegExp(`^\\d+:\\d{2}·${said.answer}·.+$`));
    await expect(panel.getByTestId("help-suggestion")).toHaveCount(1);
    // A click opens it and closes the question, which becomes a line named by the question.
    await pointAndClick(panel, earlierLines(panel));
    await expect(panel.getByTestId("help-suggestion")).toHaveCount(1);
    await expect(newest(panel).getByTestId("help-heading")).toContainText(said.answer);
    await expect(earlierLines(panel)).toHaveCount(1);
    await expect(earlierLines(panel)).toContainText(said.question);

    // Still Ask after a collapse, and a panel closed and shown again, with its thread.
    await panel.keyboard.press("Escape");
    await pointAndClick(panel, panel.getByTestId("panel-collapse"));
    await pointAndClick(panel, panel.getByTestId("panel-expand"));
    await expect(panel.getByTestId("field-mode-ask")).toBeChecked();
    await pointAndClick(panel, panel.getByTestId("panel-close"));
    await expect.poll(() => panel.isClosed()).toBe(true);
    await (await core(window)).evaluate(() =>
      (
        globalThis as unknown as { incarnamindFiles: { showMeetingPanel(shown: boolean): void } }
      ).incarnamindFiles.showMeetingPanel(true),
    );
    const again = await panelOf(app);
    await expect(again.getByTestId("field-mode-ask")).toBeChecked();
    await expect(again.getByTestId("help-suggestion")).toHaveCount(1);
    await expect(again.getByTestId("help-earlier")).toHaveCount(1);

    // "/" lists the prompts in Ask too; Enter asks the one chosen, not a question.
    await pointAndClick(again, again.getByTestId("quick-note-field"));
    await again.keyboard.type(language === "en" ? "/su" : "/总结");
    await expect(
      again.getByTestId("help-slash-list").getByTestId("help-prompt").first(),
    ).toHaveText(new RegExp(`^${said.sumUp}`));
    await again.keyboard.press("Enter");
    await expect(newest(again).getByTestId("help-heading")).toContainText(said.sumUp);
    await expect(again.getByTestId("quick-note-field")).toHaveValue("");
    await app.close();
  });
}

test("thread: it scrolls inside a panel under 60% of the screen's height, the newest in view, and nothing shifts or scrolls while the pointer rests on it as an answer is written", async () => {
  test.setTimeout(150_000);
  const { app, panel } = await recording();
  const tallest = await panel.evaluate(() => Math.round(window.screen.availHeight * 0.6));
  const thread = panel.getByTestId("help-thread");
  await pressHelp(panel, "What should I say?");
  // An answer as tall as the screen, so the thread outgrows the panel whatever the screen.
  await panel.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = `.panel-suggestion { min-height: ${window.screen.availHeight}px; }`;
    document.head.append(style);
  });
  await expect
    .poll(() => thread.evaluate((element) => element.scrollHeight > element.clientHeight + 1))
    .toBe(true);
  // The thread overflows at once; the window grows to fit a moment later, once its resize lands.
  await expect.poll(() => windowHeight(panel)).toBeGreaterThan(tallest - 40);
  expect(await windowHeight(panel)).toBeLessThanOrEqual(tallest + 1);
  // Its top in the thread's view: a reply is read from its start.
  const inView = async (target: Locator) => {
    const [box, frame] = await Promise.all([target.boundingBox(), thread.boundingBox()]);
    if (!box || !frame) throw new Error("The thread isn't drawn.");
    return box.y >= frame.y - 1 && box.y < frame.y + frame.height;
  };

  // The pointer rests on the thread; a key asks again, from the meeting app.
  const frame = await thread.boundingBox();
  if (!frame) throw new Error("The thread isn't drawn.");
  await panel.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2, { steps: 4 });
  await panel.evaluate(() => {
    const kept = globalThis as unknown as { shifted: number };
    kept.shifted = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & {
        value: number;
        hadRecentInput: boolean;
      })[]) {
        if (!entry.hadRecentInput) kept.shifted += entry.value;
      }
    }).observe({ type: "layout-shift" });
  });
  const before = await thread.evaluate((element) => element.scrollTop);
  await pressHeldKeys(app, "sum");
  // The ask comes into view in the thread, from its start, and then nothing scrolls while it is
  // written: the pointer is on the panel. The page around the thread never scrolls.
  const asked = newest(panel);
  await expect(asked.getByTestId("help-heading")).toContainText("Sum up so far");
  expect(await inView(asked)).toBe(true);
  const scrolled = await thread.evaluate((element) => element.scrollTop);
  expect(scrolled).toBeGreaterThan(before);
  await expect(asked).toHaveAttribute("data-status", "done", { timeout: 20_000 });
  expect(await inView(asked)).toBe(true);
  expect(await thread.evaluate((element) => element.scrollTop)).toBe(scrolled);
  expect(await panel.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(0);
  expect(
    await panel.evaluate(() => (globalThis as unknown as { shifted: number }).shifted),
  ).toBeLessThan(0.001);
  await app.close();
});

for (const language of ["en", "zh"] as const) {
  const said = CALLS[language];
  test(`zero layout shift while hovered (${language}): live transcript ticks, external asks from main window, and new replies keep the panel still`, async () => {
    test.setTimeout(150_000);
    const { app, window, panel } = await recording(language);

    const first = await pressHelp(panel, said.answer);
    const thread = panel.getByTestId("help-thread");
    const firstBox = await first.boundingBox();
    if (!firstBox) throw new Error("Suggestion not drawn.");
    await panel.mouse.move(firstBox.x + firstBox.width / 2, firstBox.y + firstBox.height / 2, {
      steps: 4,
    });

    await panel.evaluate(() => {
      const kept = globalThis as unknown as { cls: number };
      kept.cls = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as (PerformanceEntry & {
          value: number;
          hadRecentInput: boolean;
          sources: readonly { previousRect: DOMRectReadOnly }[];
        })[]) {
          // An earlier reply that comes into view counts as a shift from nowhere: nothing moved.
          const moved = entry.sources.some(({ previousRect }) => previousRect.width > 0);
          if (moved && !entry.hadRecentInput) kept.cls += entry.value;
        }
      }).observe({ type: "layout-shift" });
    });

    const snapshot = () =>
      panel.evaluate((hasField) => {
        const rect = (selector: string) => {
          const el = document.querySelector(selector);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { y: r.y, height: r.height };
        };
        const threadEl = document.querySelector<HTMLElement>('[data-testid="help-thread"]');
        return {
          prompt: rect('[data-testid="ask-bar"] [data-testid="help-prompt"]'),
          more: rect('[data-testid="help-more"]'),
          field: hasField ? rect('[data-testid="quick-note-field"]') : null,
          heading: rect('[data-testid="help-suggestion"] [data-testid="help-heading"]'),
          option1: rect('[data-testid="help-suggestion"] [data-testid="help-option-say"]'),
          scrollTop: threadEl?.scrollTop ?? 0,
        };
      }, !LINUX);

    const before = await snapshot();
    expect(before.prompt).not.toBeNull();
    expect(before.heading).not.toBeNull();
    expect(before.option1).not.toBeNull();

    // 1) Let the recording timer advance by at least 2 seconds while pointer stays hovered.
    const startTime = await panel.getByTestId("panel-time").textContent();
    await expect
      .poll(async () => (await panel.getByTestId("panel-time").textContent()) !== startTime, {
        timeout: 10_000,
      })
      .toBe(true);
    const secondTime = await panel.getByTestId("panel-time").textContent();
    await expect
      .poll(async () => (await panel.getByTestId("panel-time").textContent()) !== secondTime, {
        timeout: 10_000,
      })
      .toBe(true);

    const afterTicks = await snapshot();
    expect(Math.abs((afterTicks.prompt?.y ?? 0) - (before.prompt?.y ?? 0))).toBeLessThan(0.5);
    expect(Math.abs((afterTicks.more?.y ?? 0) - (before.more?.y ?? 0))).toBeLessThan(0.5);
    if (!LINUX) {
      expect(Math.abs((afterTicks.field?.y ?? 0) - (before.field?.y ?? 0))).toBeLessThan(0.5);
    }
    expect(Math.abs((afterTicks.heading?.y ?? 0) - (before.heading?.y ?? 0))).toBeLessThan(0.5);
    expect(Math.abs((afterTicks.option1?.y ?? 0) - (before.option1?.y ?? 0))).toBeLessThan(0.5);
    expect(afterTicks.scrollTop).toBe(before.scrollTop);

    // 2) Trigger an external ask from the main window while pointer hovers on the open suggestion.
    const meetingId = await (await core(window)).evaluate(async (bridge) => {
      const live = (await bridge.listMeetings()).find((each) => each.status === "recording");
      if (!live) throw new Error("No recording meeting.");
      await bridge.askMeetingHelp({ meetingId: live.id, kind: "say" });
      return live.id;
    });
    expect(meetingId).toBeTruthy();
    await expect(earlierLines(panel)).toHaveCount(1, { timeout: 20_000 });
    await expect(earlierLines(panel).first()).toContainText(said.say);
    await expect(panel.getByTestId("help-suggestion")).toHaveCount(1);
    await expect(panel.getByTestId("help-suggestion").getByTestId("help-heading")).toContainText(
      said.answer,
    );
    const afterExternal = await snapshot();
    expect(Math.abs((afterExternal.heading?.y ?? 0) - (before.heading?.y ?? 0))).toBeLessThan(0.5);
    expect(Math.abs((afterExternal.option1?.y ?? 0) - (before.option1?.y ?? 0))).toBeLessThan(0.5);
    expect(
      Math.abs((afterExternal.option1?.height ?? 0) - (before.option1?.height ?? 0)),
    ).toBeLessThan(0.5);
    expect(afterExternal.scrollTop).toBe(before.scrollTop);
    expect(await panel.evaluate(() => (globalThis as unknown as { cls: number }).cls)).toBeLessThan(
      0.001,
    );

    // 3) Trigger a new options reply with a Citation quote line via global shortcut
    // while pointer rests on the panel.
    await pressHeldKeys(app, "answer");
    const streamed = newest(panel);
    await expect(streamed).toHaveAttribute("data-status", "done", { timeout: 20_000 });
    const afterStream = await snapshot();
    expect(Math.abs((afterStream.prompt?.y ?? 0) - (before.prompt?.y ?? 0))).toBeLessThan(0.5);
    expect(Math.abs((afterStream.more?.y ?? 0) - (before.more?.y ?? 0))).toBeLessThan(0.5);
    if (!LINUX) {
      expect(Math.abs((afterStream.field?.y ?? 0) - (before.field?.y ?? 0))).toBeLessThan(0.5);
    }
    expect(await thread.evaluate((el) => el.scrollLeft)).toBe(0);
    expect(await panel.evaluate(() => (globalThis as unknown as { cls: number }).cls)).toBeLessThan(
      0.001,
    );

    await app.close();
  });
}

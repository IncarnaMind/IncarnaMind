import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import {
  askInAssistant,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  firstTranscriptLine,
  launchApp,
  motionSettled,
  openMeetingSheet,
  panelOf,
  panelOpen,
  pointAndClick,
  pressHelp,
  recordMeeting,
  removeDataFolder,
  saveProvider,
  setLanguage,
  setMeetingKeys,
  setWindowSize,
  stopMeeting,
  useLocalChatModel,
  useOutputLocation,
} from "./app";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function shot(window: Page | Locator, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const LINUX = process.platform === "linux";
const NO_FIELD = "On Linux the panel has no field (#2925), so no typed question.";
const PRICE = "Enterprise plan: $45 per seat a month, single sign-on included.";
const BUYER = [
  "Can you do thirty-five dollars a seat for Enterprise?",
  "How much is the Enterprise plan per seat, and does it include single sign-on?",
];

async function fromPalette(window: Page, name: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(name);
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("palette-search")).toBeHidden();
}

const bridge = (window: Page) =>
  window.evaluate(async () =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMeetings(),
  );

/**
 * List 2 (old assistant panel only, split from Group 3 meeting specs for #4256/#4257):
 * cases that exist solely for the retired assistant panel, kept unchanged with `assistantPanel: true`
 * until #4257 deletes the panel.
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

test("a zoomed live Transcript shows spoken lines above the assistant and the divider still resizes", async () => {
  const { app, window } = await launchApp(dataDir, {
    transcriber: { live: true, lines: ["请检查这次会议的预算。", "我会在周五把报告发给大家。"] },
    computerSound: "silent",
    assistantPanel: true,
  });
  try {
    await dismissChatSetup(window);
    // With no model and no AI there is no assistant (#3767).
    await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
    await setLanguage(window, "zh-CN");
    await setWindowSize(app, window, 900, 660);
    await (await app.browserWindow(window)).evaluate((win) => win.webContents.setZoomFactor(1.25));
    await recordMeeting(window);
    await firstTranscriptLine(window);
    const transcript = (await openMeetingSheet(window)).getByTestId("viewer-transcript");
    await expect(window.getByTestId("assistant")).toHaveAttribute("data-dock", "bottom");
    await expect
      .poll(
        () =>
          transcript.evaluate((page) => {
            const clip = page.getBoundingClientRect();
            const line = page.querySelector(".transcript-sentence");
            if (!line || clip.height < 4 * Number.parseFloat(getComputedStyle(line).lineHeight))
              return 0;
            const rows = new Set<number>();
            for (const sentence of page.querySelectorAll(".transcript-sentence")) {
              const range = document.createRange();
              range.selectNodeContents(sentence);
              for (const rect of range.getClientRects()) {
                if (rect.height > 0 && rect.top >= clip.top && rect.bottom <= clip.bottom)
                  rows.add(rect.top);
              }
            }
            return rows.size;
          }),
        { timeout: 30_000 },
      )
      .toBeGreaterThanOrEqual(2);
    const words = transcript.locator(".transcript-text").first();
    const readingWidth = await words.evaluate((text) => text.getBoundingClientRect().width);
    const sheetWidth = await transcript
      .locator("article")
      .evaluate((sheet) => sheet.getBoundingClientRect().width);
    expect(readingWidth).toBeGreaterThan(sheetWidth / 2);
    const divider = window.getByTestId("assistant-resize");
    const height = Number(await divider.getAttribute("aria-valuenow"));
    await divider.press("ArrowUp");
    await expect(divider).toHaveAttribute("aria-valuenow", String(height + 10));
    const bridge = await coreOf(window);
    await bridge.evaluate((api) =>
      api.changeLayout("main", { type: "assistant", place: { height: 290, heightChosen: true } }),
    );
    await expect(divider).toHaveAttribute("aria-valuenow", "290");
    await divider.press("ArrowUp");
    await expect(divider).toHaveAttribute("aria-valuenow", "300");
    await divider.press("ArrowDown");
    await expect(divider).toHaveAttribute("aria-valuenow", "290");
    await divider.dblclick();
    await expect(divider).toHaveAttribute("aria-valuenow", String(height));
  } finally {
    await app.close();
  }
});

test("asking during the call: the assistant listens to the live transcript, its Answer cites a time that opens the transcript there, quick asks start a conversation, and after Stop it is in the meeting's Folder", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await useOutputLocation(window, sources);
  await recordMeeting(window);
  const [meeting] = await bridge(window);
  if (!meeting) throw new Error("No Meeting.");
  // The meeting's Mind is in a Folder, where its conversations go.
  const folderId = await window.evaluate(async (mindId) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await core.createLibraryGroup({ name: "Launch", description: "" });
    await core.moveToFolder({ mindIds: [mindId], folderId: folder.id });
    return folder.id;
  }, meeting.mindId);
  await firstTranscriptLine(window);
  await window.getByTestId("mind-editor").click();

  // A new conversation says it listens, and offers the quick asks.
  const reads = window.getByTestId("assistant-reads");
  await expect(reads).toHaveText(/^Reads “Meeting, .+” · listening to the live transcript$/);
  const starters = window.getByTestId("meeting-starter");
  await expect(starters).toHaveText([
    "Recap the last 5 minutes",
    "What should I ask next?",
    "Action items so far",
  ]);
  await motionSettled(window);
  await shot(window, "meeting-ask-starters-en");

  // A Question about the call: its Answer cites a time in the transcript, the note untouched.
  const answer = await askInAssistant(window, "When does the launch move to?");
  await expect(answer.getByTestId("answer-steps")).toContainText("Listened to the live transcript");
  const chip = answer.getByTestId("citation-chip").first();
  await expect(chip).toHaveAttribute(
    "aria-label",
    /^Citation 1: Transcript · Meeting, .+, (?:Me|Them) · \d+:\d{2}/,
  );
  await expect(window.getByTestId("mind-editor")).toHaveText("");
  await motionSettled(window);
  await shot(window, "meeting-ask-answer-en");

  // The transcript is still being written: let it move on from the version the Answer cited, so
  // the Citation opens the version it was made from, as any Citation whose Document changed does
  // (#2159), and its one action takes the live transcript at the same time.
  const citedHash = await answer.getByTestId("assistant-answer-text").evaluate((dom) => {
    const found: string[] = [];
    (dom as unknown as { editor: Editor }).editor.state.doc.descendants((node) => {
      if (node.type.name === "citation" && typeof node.attrs.contentHash === "string") {
        found.push(node.attrs.contentHash);
      }
    });
    return found[0] ?? null;
  });
  if (citedHash === null) throw new Error("The Citation stores no version.");
  const transcriptHash = () =>
    window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const transcript = (await core.listDocuments()).find((each) => each.kind === "transcript");
      return transcript?.contentHash ?? null;
    });
  await expect.poll(transcriptHash, { timeout: 30_000 }).not.toBe(citedHash);

  // The Citation opens the version it was made from, the transcript hidden till now, beside the meeting's Mind.
  await expect(window.getByTestId("viewer-transcript")).toHaveCount(0);
  await pointAndClick(window, chip);
  const card = window.getByTestId("citation-card");
  if (await card.isVisible()) await card.getByTestId("citation-open").click();
  const viewer = window.getByTestId("viewer");
  await expect(viewer.getByTestId("viewer-as-cited")).toBeVisible();
  await expect(
    viewer.getByTestId("viewer-cited").locator("[data-quote-highlight]").first(),
  ).toBeInViewport();
  await pointAndClick(window, viewer.getByTestId("viewer-open-current"));
  await expect(viewer.getByTestId("viewer-as-cited")).toHaveCount(0);
  const transcript = window.getByTestId("viewer-transcript");
  await expect(transcript).toBeVisible();
  await expect(transcript.locator("[data-quote-highlight]").first()).toBeInViewport();
  await expect(window.getByTestId("mind-pane")).toBeVisible();
  await shot(window, "meeting-ask-citation-en");

  // A quick ask, in a new conversation, in Chinese.
  await window.evaluate(async () =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
      user: { language: "zh-CN" },
    }),
  );
  await window.getByTestId("assistant-new-chat").click();
  await window.getByTestId("mind-editor").click();
  await expect(reads).toHaveText(/^读“.+” · 正在听：实时转写$/);
  await expect(starters).toHaveText(["回顾最近 5 分钟", "接下来该问什么？", "目前的待办事项"]);
  await shot(window, "meeting-ask-starters-zh");
  await pointAndClick(window, starters.first());
  const asked = window.getByTestId("assistant").getByTestId("assistant-question").last();
  await expect(asked).toContainText("回顾最近 5 分钟");
  await expect(
    window.getByTestId("assistant").getByTestId("assistant-answer").last(),
  ).toHaveAttribute("data-status", "done", { timeout: 15_000 });

  // After Stop, both conversations are the meeting's Folder's.
  await stopMeeting(window);
  const titles = await window.evaluate(async (folder) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await core.listConversations({ folderId: folder })).map((each) => each.title);
  }, folderId);
  expect(titles).toHaveLength(2);
  await app.close();
});

// protects=a help Answer the User stopped before its first option says so in the panel with Try again, in English and Chinese, instead of only its heading; fails_when=the panel shows only the heading; no_claim=what a model writes before it is stopped (#2778).
test("help during the call: an Answer stopped before its first option says so in the panel, with Try again, in English and Chinese", async () => {
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    transcriber: { theirLines: BUYER },
    assistantPanel: true,
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await useLocalChatModel(window, "fake-model-help-held");
  await recordMeeting(window);
  await firstTranscriptLine(window);
  const panel = await panelOf(app);
  // The window goes as the click lands, which a click Playwright waits on would call a failure.
  const close = panel.getByTestId("panel-close");
  await close.hover();
  await close.evaluate((button) => setTimeout(() => (button as HTMLElement).click(), 0));
  await expect.poll(() => panelOpen(app)).toBe(false);

  await pointAndClick(
    window,
    window
      .getByTestId("help-strip")
      .getByTestId("help-button")
      .filter({ hasText: "What do they want?" }),
  );
  const answer = window.getByTestId("assistant-answer").last();
  await expect(answer).toHaveAttribute("data-status", "streaming", { timeout: 20_000 });
  await pointAndClick(window, window.getByTestId("composer-stop"));
  await expect(answer).toHaveAttribute("data-status", "stopped");

  await fromPalette(window, "Show the call help panel");
  const shown = await panelOf(app);
  const suggestion = shown.getByTestId("help-suggestion").last();
  await expect(suggestion).toHaveAttribute("data-status", "stopped");
  await shot(shown, "help-panel-stopped-en");
  await expect(suggestion.getByTestId("help-heading")).toContainText("What do they want?");
  const stopped = suggestion.getByTestId("help-stopped");
  await expect(stopped).toHaveText("No help this time: Stopped · Try again");
  await setLanguage(window, "zh-CN");
  await expect(stopped).toHaveText("这次没能给出建议：已停止 · 重试");
  await shot(shown, "help-panel-stopped-zh");

  await pointAndClick(shown, stopped.getByRole("button"));
  await expect(shown.getByTestId("help-outline").first()).toBeVisible();
  await expect(stopped).toHaveCount(0);
  await app.close();
});

test("typed question: the panel's conversation is the one the assistant shows, Open in assistant goes on there, and History keeps it after Stop", async () => {
  test.skip(LINUX, NO_FIELD);
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    transcriber: { theirLines: BUYER },
    assistantPanel: true,
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await setMeetingKeys(window);
  await useLocalChatModel(window);
  const sheet = join(sources, "Price sheet.txt");
  await writeFile(sheet, `Price sheet 2026\n\nTeam plan: $25 per seat a month.\n${PRICE}\n`);
  await (await coreOf(window)).evaluate((api, path) => api.addDocuments([path]), sheet);
  await expect
    .poll(async () =>
      (await coreOf(window)).evaluate(async (api) =>
        (await api.listDocuments()).map((document) => document.status),
      ),
    )
    .toEqual(["ready"]);
  await recordMeeting(window);
  await firstTranscriptLine(window);
  const panel = await panelOf(app);
  await pressHelp(panel, "Answer their question");
  await pointAndClick(
    panel,
    panel.getByTestId("field-mode").locator("label").filter({ hasText: "Ask" }),
  );
  const question = "How much is the Enterprise plan per seat?";
  await pointAndClick(panel, panel.getByTestId("quick-note-field"));
  await panel.keyboard.type(question);
  await panel.keyboard.press("Enter");
  const answer = panel.getByTestId("help-suggestion").last();
  await expect(answer.getByTestId("help-heading")).toHaveText(question);
  await expect(answer).toHaveAttribute("data-status", "done", { timeout: 20_000 });

  // Its actions sit under the reply: Open in assistant is the newest's, the question's.
  await expect(panel.getByTestId("help-open-assistant")).toHaveCount(1);
  await pointAndClick(panel, panel.getByTestId("help-open-assistant"));
  await expect(window.getByTestId("assistant-question")).toHaveText([
    /Answer their question/,
    new RegExp(question.replace("?", "\\?")),
  ]);
  await expect(window.getByTestId("composer-input")).toBeFocused();

  await stopMeeting(window);
  await pointAndClick(window, window.getByTestId("assistant-title"));
  await expect(
    window.getByTestId("assistant-history-row").filter({ hasText: "Answer their question" }),
  ).toHaveCount(1);
  await app.close();
});

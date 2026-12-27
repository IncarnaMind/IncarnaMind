import { expect, type Page, test } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge, type MeetingTranscript } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  acceptPlainTextKeys,
  closeSettings,
  confirmFirstRecording,
  createDataFolder,
  dismissChatSetup,
  emit,
  frontMindName,
  launchApp,
  leaveText,
  newMind,
  openMeetingSheet,
  openSettings,
  paletteFound,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stopMeeting,
} from "./app";

/*
 * "Record a meeting" is offered from the first run, with nothing to turn on, and it records in
 * one action (#3762), after one sheet the first time on a device (#1252): in the Folder of the
 * Mind in view; while a Meeting records it opens that Meeting.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const core = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

const meetings = async (window: Page) =>
  (await core(window)).evaluate((bridge) => bridge.listMeetings());

const mindsOf = async (window: Page) =>
  (await core(window)).evaluate((bridge) => bridge.listMinds());

/** A device a Meeting was recorded on before: the core keeps it as `meetingNoticeAccepted`. */
const recordedBefore = async (window: Page) =>
  (await core(window)).evaluate((bridge) =>
    bridge.updateSettings({ device: { meetingNoticeAccepted: true } }),
  );

const control = (window: Page) => window.getByTestId("meeting-foot");

const RECORD = { en: "Record a meeting", "zh-CN": "录制会议" } as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`Record a meeting is at the top level of the + menu and in ⌘K on a fresh data folder, and Settings › Meetings has no switch for it (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1100, 720);
    await setLanguage(window, language);

    // At the top level, not folded under More, with nothing to switch on first (#763).
    await pointAndClick(window, window.getByTestId("plus-menu"));
    await expect(window.getByTestId("plus-record-meeting")).toHaveText(RECORD[language]);
    await expect(window.getByTestId("plus-record-meeting")).toBeVisible();
    await window.keyboard.press("Escape");

    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type(RECORD[language]);
    await expect(paletteFound(window).filter({ hasText: RECORD[language] })).toHaveCount(1);
    await window.keyboard.press("Escape");

    // Words people look for: "transcribe" and "call", 录音 and 转写.
    for (const word of language === "en" ? ["transcribe", "call"] : ["录音", "转写"]) {
      await window.keyboard.press("ControlOrMeta+k");
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await window.keyboard.type(word);
      await expect(paletteFound(window).filter({ hasText: RECORD[language] })).toHaveCount(1);
      await window.keyboard.press("Escape");
    }

    await setLanguage(window, "en");
    const settings = await openSettings(window, "meetings");
    await expect(settings.getByTestId("meetings-settings")).toContainText("What is recorded");
    await expect(settings.getByTestId("meetings-enabled")).toHaveCount(0);
    await closeSettings(window);
    await app.close();
  });
}

test("the first Record asks once, Start records with the cursor in the notes, and the next Record asks nothing", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);

  await pointAndClick(window, window.getByTestId("plus-menu"));
  await pointAndClick(window, window.getByTestId("plus-record-meeting"));
  const sheet = window.getByTestId("first-recording");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("first-recording-start")).toBeFocused();
  expect(await meetings(window)).toEqual([]);
  expect(await mindsOf(window)).toEqual([]);
  await window.keyboard.press("Enter");
  await expect(control(window)).toHaveAttribute("data-status", "recording");
  await expect(sheet).toBeHidden();
  await expect(window.getByTestId("meeting-start")).toHaveCount(0);
  expect((await meetings(window)).map((each) => each.status)).toEqual(["recording"]);
  expect(await mindsOf(window)).toHaveLength(1);

  await window.keyboard.type("First note");
  await expect(window.getByTestId("mind-editor")).toContainText("First note");
  await stopMeeting(window);
  await expect.poll(async () => (await meetings(window))[0]?.status).toBe("stopped");

  await pointAndClick(window, window.getByTestId("plus-menu"));
  await pointAndClick(window, window.getByTestId("plus-record-meeting"));
  await expect.poll(async () => (await meetings(window)).length).toBe(2);
  await expect(control(window)).toHaveAttribute("data-status", "recording");
  await expect(sheet).toBeHidden();
  await app.close();
});

test("the first time, Start on the sheet makes a Mind recording with no line, and ⌘Z right after it doesn't take it back", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);

  await pointAndClick(window, window.getByTestId("plus-menu"));
  await pointAndClick(window, window.getByTestId("plus-record-meeting"));
  await confirmFirstRecording(window);
  await expect(control(window)).toHaveAttribute("data-status", "recording");
  expect(await mindsOf(window)).toHaveLength(1);

  await expect(window.getByTestId("undo-message")).toHaveCount(0);
  await leaveText(window);
  await window.keyboard.press("ControlOrMeta+z");
  expect(await mindsOf(window)).toHaveLength(1);
  await expect(control(window)).toHaveAttribute("data-status", "recording");
  await app.close();
});

test("on a device that recorded before, a Record that has begun a recording says nothing, and ⌘Z right after it doesn't take the Mind back", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await recordedBefore(window);

  await pointAndClick(window, window.getByTestId("plus-menu"));
  await pointAndClick(window, window.getByTestId("plus-record-meeting"));
  await confirmFirstRecording(window);
  await expect(control(window)).toHaveAttribute("data-status", "recording");
  await expect(window.getByTestId("undo-message")).toHaveCount(0);

  await leaveText(window);
  await window.keyboard.press("ControlOrMeta+z");
  expect(await mindsOf(window)).toHaveLength(1);
  await expect(control(window)).toHaveAttribute("data-status", "recording");
  await app.close();
});

for (const width of [900, 1100, 1440]) {
  test(`Record moves nothing on the new Mind's page, from the click to a settled control at its foot, at ${width}px`, async () => {
    const { app, window } = await launchApp(dataDir);
    await setWindowSize(app, window, width, 900);
    await dismissChatSetup(window);
    await window.evaluate(() => {
      const frames: { top: number; stage: string }[] = [];
      (globalThis as unknown as { frames: typeof frames }).frames = frames;
      const tick = () => {
        const editor = document.querySelector('[data-testid="mind-editor"]');
        const stage = document.querySelector('[data-testid="meeting-foot"]')
          ? "foot"
          : document.querySelector('[data-testid="meeting-bar-room"]')
            ? "room"
            : document.querySelector('[data-testid="meeting-start"]')
              ? "start"
              : "plain";
        if (editor) frames.push({ top: Math.round(editor.getBoundingClientRect().top), stage });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-record-meeting"));
    await confirmFirstRecording(window);
    await expect(control(window)).toHaveAttribute("data-status", "recording");
    // Nothing stands above the notes: no bar, no room kept for one, no start block.
    await expect(window.getByTestId("meeting-bar")).toHaveCount(0);
    await expect(window.getByTestId("meeting-bar-room")).toHaveCount(0);
    // The engine's "starting" line is done by now, or still hanging over the control.
    await expect(window.getByTestId("meeting-transcript-line")).toHaveCount(0);

    const frames = await window.evaluate(
      () => (globalThis as unknown as { frames: { top: number; stage: string }[] }).frames,
    );
    expect(frames.some((frame) => frame.stage === "foot")).toBe(true);
    expect(frames.filter((frame) => frame.stage === "start" || frame.stage === "room")).toEqual([]);
    const tops = frames.map((frame) => frame.top);
    expect(Math.max(...tops) - Math.min(...tops), JSON.stringify(frames)).toBeLessThanOrEqual(1);
    await app.close();
  });
}

const SPEECH_MODEL_FAILURE =
  "Couldn’t reach huggingface.co: getaddrinfo ENOTFOUND huggingface.co, and the proxy at proxy.corp.example.invalid:8080 refused the connection.";

for (const language of ["en", "zh-CN"] as const) {
  test(`a status line hangs over the control in a card of the control's own surface, and a speech-model problem shows whole in its card, clear of the control, at 1100px (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1100, 900);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await pointAndClick(window, window.getByTestId("plus-menu"));
      await pointAndClick(window, window.getByTestId("plus-record-meeting"));
      await confirmFirstRecording(window);
      const bar = control(window);
      await expect(bar).toHaveAttribute("data-status", "recording");
      // Paused, so no event of the engine's replaces what the test shows.
      const sheet = await openMeetingSheet(window);
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-pause"));
      await expect(bar).toHaveAttribute("data-status", "paused");
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
      await expect(sheet).toBeHidden();

      const [meeting] = await meetings(window);
      const show = (transcript: Partial<MeetingTranscript>) =>
        emit(app, "meetings.changed", [
          {
            ...meeting,
            transcript: {
              documentId: null,
              state: "preparing",
              lines: 0,
              partials: [],
              model: null,
              cloud: null,
              fellBack: null,
              savedPath: null,
              problem: null,
              ...transcript,
            },
          },
        ]);
      const line = window.locator(".meeting-foot-over").getByTestId("meeting-transcript-line");
      const placeOf = () =>
        line.evaluate((element) => {
          const rect = (target: Element | null) => target?.getBoundingClientRect();
          const card = element.closest(".meeting-foot-card");
          const foot = document.querySelector('[data-testid="meeting-foot"]');
          return {
            clipped:
              element.scrollWidth > element.clientWidth ||
              element.scrollHeight > element.clientHeight,
            card: rect(card),
            cardSurface: card ? getComputedStyle(card).backgroundColor : "",
            footSurface: foot ? getComputedStyle(foot).backgroundColor : "",
            foot: rect(foot),
            retry: rect(element.querySelector('[data-testid="meeting-transcript-retry"]')),
            page: rect(element.closest(".mind-tab-page")),
          };
        });

      await show({});
      await expect(line).toBeVisible();
      const status = await placeOf();
      expect(status.footSurface).not.toBe("rgba(0, 0, 0, 0)");
      expect(status.cardSurface).toBe(status.footSurface);
      expect(status.card?.bottom).toBeLessThanOrEqual((status.foot?.top ?? 0) + 1);

      await show({ problem: { kind: "download", message: SPEECH_MODEL_FAILURE } });
      await expect(line).toContainText(SPEECH_MODEL_FAILURE);
      const retry = line.getByTestId("meeting-transcript-retry");
      await expect(retry).toBeVisible();
      const place = await placeOf();
      expect(place.clipped).toBe(false);
      expect(place.retry?.bottom).toBeLessThanOrEqual(place.card?.bottom ?? 0);
      expect(place.retry?.right).toBeLessThanOrEqual(place.card?.right ?? 0);
      expect(place.card?.bottom).toBeLessThanOrEqual((place.foot?.top ?? 0) + 1);
      expect(place.card?.left).toBeGreaterThanOrEqual((place.page?.left ?? 0) - 1);
      expect(place.card?.right).toBeLessThanOrEqual((place.page?.right ?? 0) + 1);
    } finally {
      await app.close();
    }
  });
}

test("once a recording has run and stopped, ⌘Z never takes its Meeting or audio back", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);

  await pointAndClick(window, window.getByTestId("plus-menu"));
  await pointAndClick(window, window.getByTestId("plus-record-meeting"));
  await confirmFirstRecording(window);
  await expect(control(window)).toHaveAttribute("data-status", "recording");
  await stopMeeting(window);
  await expect
    .poll(async () => (await meetings(window))[0]?.status, { timeout: 30_000 })
    .toBe("stopped");
  const [stopped] = await meetings(window);

  await leaveText(window);
  await window.keyboard.press("ControlOrMeta+z");
  await window.keyboard.press("ControlOrMeta+z");
  // The core answers in the order it was asked: a deletion Undo had sent would show here.
  const after = await meetings(window);
  expect(after.map((each) => each.id)).toEqual([stopped?.id]);
  expect(after[0]?.status).toBe("stopped");
  expect(after[0]?.audio.kept).toBe(stopped?.audio.kept);
  expect(await mindsOf(window)).toHaveLength(1);
  await app.close();
});

test("Record from ⌘K records in the Folder of the Mind in view", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  const folder = await (await core(window)).evaluate((bridge) =>
    bridge.createLibraryGroup({ name: "Clients", description: "Client calls." }),
  );
  await (await core(window)).evaluate(
    (bridge, folderId) => bridge.createMind({ title: "Brief", folderId }),
    folder.id,
  );
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type("Brief");
  await pointAndClick(
    window,
    window.getByTestId("palette-item").filter({ hasText: "Brief" }).first(),
  );
  await expect(frontMindName(window)).toHaveText("Brief");

  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type("Record a meeting");
  await window.keyboard.press("Enter");
  await confirmFirstRecording(window);
  await expect(control(window)).toHaveAttribute("data-status", "recording");
  const [recording] = await meetings(window);
  const made = (await mindsOf(window)).find((mind) => mind.id === recording?.mindId);
  expect(made?.folderId).toBe(folder.id);
  await app.close();
});

test("Record while a Meeting records opens that Meeting and makes nothing", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await pointAndClick(window, window.getByTestId("plus-menu"));
  await pointAndClick(window, window.getByTestId("plus-record-meeting"));
  await confirmFirstRecording(window);
  await expect(control(window)).toHaveAttribute("data-status", "recording");
  const [recording] = await meetings(window);
  const recordingName = await frontMindName(window).textContent();

  await newMind(window);
  await expect(frontMindName(window)).not.toHaveText(recordingName ?? "");
  const before = (await mindsOf(window)).length;

  await pointAndClick(window, window.getByTestId("plus-menu"));
  await pointAndClick(window, window.getByTestId("plus-record-meeting"));
  await confirmFirstRecording(window);
  await expect(frontMindName(window)).toHaveText(recordingName ?? "");
  await expect(control(window)).toHaveAttribute("data-status", "recording");
  expect(await mindsOf(window)).toHaveLength(before);
  expect((await meetings(window)).map((each) => each.id)).toEqual([recording?.id]);
  await app.close();
});

test("a Meeting started after the User changes tabs opens with its recording and Stop visible", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await recordedBefore(window);
    await newMind(window);
    const first = await window
      .locator('[data-testid="mind-tab"][aria-selected="true"]')
      .getAttribute("data-mind-id");
    await newMind(window);
    const second = await window
      .locator('[data-testid="mind-tab"][aria-selected="true"]')
      .getAttribute("data-mind-id");
    if (!first || !second) throw new Error("The Notes have no tabs.");
    await pointAndClick(
      window,
      window.locator(`[data-testid="mind-tab"][data-mind-id="${first}"]`),
    );
    await app.evaluate(({ ipcMain }) => {
      const handlers = (
        ipcMain as unknown as {
          _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
        }
      )._invokeHandlers;
      const original = handlers.get("core:createMeeting");
      if (!original) throw new Error("The Meeting handler is unavailable.");
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const state = { entered: false, release };
      (globalThis as unknown as { heldMeeting: typeof state }).heldMeeting = state;
      ipcMain.removeHandler("core:createMeeting");
      ipcMain.handle("core:createMeeting", async (event, ...args) => {
        state.entered = true;
        await held;
        return original(event, ...args);
      });
    });
    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-record-meeting"));
    await expect
      .poll(() =>
        app.evaluate(
          () =>
            (globalThis as unknown as { heldMeeting: { entered: boolean } }).heldMeeting.entered,
        ),
      )
      .toBe(true);
    const secondTab = window.locator(`[data-testid="mind-tab"][data-mind-id="${second}"]`);
    await pointAndClick(window, secondTab);
    await expect(secondTab).toHaveAttribute("aria-selected", "true");
    await app.evaluate(() =>
      (globalThis as unknown as { heldMeeting: { release(): void } }).heldMeeting.release(),
    );
    await expect(control(window)).toHaveAttribute("data-status", "recording");
    await expect(control(window).getByTestId("meeting-foot-stop")).toBeVisible();
    await expect(
      window.locator(
        '[data-testid="mind-tab"][aria-selected="true"] [data-testid="mind-tab-recording"]',
      ),
    ).toBeVisible();
    await stopMeeting(window);
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  test(`on a copy that can't record audio, Record says so in one line, with the way on (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { noAudioEngine: true });
    await dismissChatSetup(window);
    await setLanguage(window, language);
    const line = {
      en: "This copy of IncarnaMind can’t record audio.",
      "zh-CN": "这个版本的 IncarnaMind 无法录制音频。",
    }[language];

    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-record-meeting"));
    const problem = window.getByTestId("cant-record");
    await expect(problem).toContainText(line);
    expect(await mindsOf(window)).toHaveLength(0);

    await pointAndClick(window, problem.getByTestId("cant-record-notes"));
    await expect(problem).toHaveCount(0);
    await expect.poll(async () => (await mindsOf(window)).length).toBe(1);
    expect(await meetings(window)).toEqual([]);
    await app.close();
  });
}

for (const scenario of [
  {
    name: "with no AI on the machine",
    ownAi: undefined,
    connect: "none" as const,
    expectedRuns: [] as string[],
    expectedFoot: "no-ai" as const,
  },
  {
    name: "with an AI on the machine, not connected",
    ownAi: process.execPath,
    connect: "none" as const,
    expectedRuns: ["claude-code"],
    expectedFoot: "no-ai" as const,
  },
  {
    name: "with an AI on the machine and connected to this Note",
    ownAi: process.execPath,
    connect: "all" as const,
    expectedRuns: ["claude-code"],
    expectedFoot: "note-ask" as const,
  },
  {
    name: "with an AI on the machine connected only to another Folder",
    ownAi: process.execPath,
    connect: "other-folder" as const,
    expectedRuns: ["claude-code"],
    expectedFoot: "no-ai" as const,
  },
]) {
  test(`MeetingFoot keeps its exact position from frame 0 while ownAiRunsHere takes 500 ms (${scenario.name})`, async () => {
    if (scenario.connect !== "none") {
      test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
    }
    const { app, window } = await launchApp(dataDir, {
      ...(scenario.ownAi && { ownAi: scenario.ownAi }),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_INSTALLED_MS: "500" },
    });
    try {
      await setWindowSize(app, window, 1100, 900);
      await dismissChatSetup(window);
      if (scenario.connect !== "none") {
        // Linux runners have no keyring: accept plain-text secret storage before pairing (#1741).
        await acceptPlainTextKeys(window);
        await window.evaluate(
          async ({ mode, allShared }) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            await bridge.setAgentsEnabled(true);
            const folderIds =
              mode === "all"
                ? [allShared]
                : [(await bridge.createLibraryGroup({ name: "Other", description: "" })).id];
            await bridge.connectAgent({
              name: "Claude Code",
              client: "claude-code",
              folderIds,
              propose: true,
            });
          },
          { mode: scenario.connect, allShared: ALL_SHARED_ID },
        );
      }

      // Sample MeetingFoot's box on every painted frame from its first appearance until a full
      // 500 ms ownAiRunsHere round-trip has resolved after recording begins (#1741).
      await window.evaluate(() => {
        const boxes: { at: number; left: number; top: number; right: number; bottom: number }[] =
          [];
        const started = performance.now();
        let active = true;
        const globalState = globalThis as unknown as {
          meetingFootBoxes: typeof boxes;
          stopMeetingFootWatch: () => void;
        };
        globalState.meetingFootBoxes = boxes;
        globalState.stopMeetingFootWatch = () => {
          active = false;
        };
        // Read after the frame's layout and its ResizeObservers, which run after requestAnimationFrame.
        const drawn = new MessageChannel();
        drawn.port1.onmessage = () => {
          const foot = document.querySelector('[data-testid="meeting-foot"]');
          if (foot) {
            const rect = foot.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              boxes.push({
                at: Math.round(performance.now() - started),
                left: Math.round(rect.left),
                top: Math.round(rect.top),
                right: Math.round(rect.right),
                bottom: Math.round(rect.bottom),
              });
            }
          }
          if (active) requestAnimationFrame(tick);
        };
        const tick = () => drawn.port2.postMessage(null);
        requestAnimationFrame(tick);
      });

      await pointAndClick(window, window.getByTestId("plus-menu"));
      await pointAndClick(window, window.getByTestId("plus-record-meeting"));
      await confirmFirstRecording(window);
      await expect(control(window)).toHaveAttribute("data-status", "recording");

      const runsHere = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.ownAiRunsHere(),
      );
      expect(runsHere).toEqual(scenario.expectedRuns);
      if (scenario.expectedFoot === "note-ask") {
        await expect(window.getByTestId("note-ask-input")).toBeVisible();
      } else {
        await expect(window.getByTestId("note-ask-no-ai")).toBeVisible();
      }
      await window.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );

      const boxes = await window.evaluate(() => {
        const globalState = globalThis as unknown as {
          meetingFootBoxes: {
            at: number;
            left: number;
            top: number;
            right: number;
            bottom: number;
          }[];
          stopMeetingFootWatch: () => void;
        };
        globalState.stopMeetingFootWatch();
        return globalState.meetingFootBoxes;
      });
      expect(boxes.length, "MeetingFoot painted across multiple frames").toBeGreaterThan(2);
      for (const edge of ["left", "top", "right", "bottom"] as const) {
        const values = boxes.map((box) => box[edge]);
        expect(
          Math.max(...values) - Math.min(...values),
          `${edge} shifted across frames: ${JSON.stringify(boxes)}`,
        ).toBe(0);
      }

      const sheet = await openMeetingSheet(window);
      await expect(sheet).toBeVisible();
    } finally {
      await app.close();
    }
  });
}

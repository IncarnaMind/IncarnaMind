import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge, Meeting, TranscriptionModelStatus } from "../src/core/api";
import { type MessageKey, type MessageParams, translate } from "../src/shared/i18n";
import {
  createDataFolder,
  dismissChatSetup,
  emit,
  firstTranscriptLine,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  runCommandNamed,
  setLanguage,
  setWindowSize,
  stopMeeting,
} from "./app";
import { skipFirstRunSetup } from "./firstRunSetup";

/*
 * The first Record on a device (#1252): one sheet says to tell everyone, that the Meeting is
 * transcribed on this computer, and how far the speech model's download is, which starts as the
 * sheet opens. Start records at once, whatever the download; Esc makes no Meeting and the download
 * goes on, where Settings › Meetings and the next Record show it. The model comes from a local
 * stand-in that holds its bytes until the test lets them go: nothing leaves the computer.
 *
 * Set INCARNAMIND_SCREENSHOTS to a folder to also save pictures, at the real model's size.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

type Language = "en" | "zh-CN";

const SIZE = 2_500_000;
const FIRST_PART = 1_000_000;
const BODY = Buffer.alloc(SIZE, 7);
const FILE = {
  path: "speech.onnx",
  size: SIZE,
  sha256: createHash("sha256").update(BODY).digest("hex"),
};

/** The model's stand-in: fails, or sends 40% and holds the rest until `release`, or sends it whole. */
async function modelServer(mode: "failing" | "holding" | "serving") {
  const held: (() => void)[] = [];
  let requests = 0;
  const server: Server = createServer((request, response) => {
    requests++;
    if (mode === "failing") {
      response.writeHead(503).end();
      return;
    }
    const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? "")?.[1] ?? 0);
    const body = BODY.subarray(from);
    response.writeHead(from > 0 ? 206 : 200, { "Content-Length": body.length });
    if (mode === "serving" || from >= FIRST_PART) {
      response.end(body);
      return;
    }
    let sent = FIRST_PART - from;
    response.write(body.subarray(0, sent));
    // A byte now and then, as a slow connection gives: the core moves on from a download that
    // sends nothing for 25 seconds, and the percentage stays at 40.
    const trickle = setInterval(() => response.write(body.subarray(sent, ++sent)), 8_000);
    held.push(() => {
      clearInterval(trickle);
      response.end(body.subarray(sent));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return {
    url,
    requests: () => requests,
    serve: (next: "failing" | "serving") => {
      mode = next;
    },
    release: () => {
      mode = "serving";
      for (const each of held.splice(0)) each();
    },
    close: () => {
      for (const each of held.splice(0)) each();
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const launch = async (dataDir: string, url: string, language: Language, firstRunSetup = false) => {
  const { app, window } = await launchApp(dataDir, {
    firstRunSetup,
    modelDownloads: {
      source: { baseUrl: "http://127.0.0.1:9/", files: [] },
      copies: {},
      speech: { model: { baseUrl: url, files: [FILE] }, vad: { baseUrl: url, files: [] } },
    },
  });
  if (firstRunSetup) await skipFirstRunSetup(window);
  await dismissChatSetup(window);
  await setLanguage(window, language);
  await setWindowSize(app, window, 1100, 760);
  return { app, window };
};

const bridge = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);
const meetings = async (window: Page) =>
  (await bridge(window)).evaluate((each) => each.listMeetings());
const minds = async (window: Page) => (await bridge(window)).evaluate((each) => each.listMinds());

const say = (language: Language, key: MessageKey, params?: MessageParams) =>
  translate(language, key, params);
const PART = { percent: 40, size: "2.5 MB" };

const sheet = (window: Page) => window.getByTestId("first-recording");
const overBar = (window: Page) => window.locator(".meeting-foot-over");

async function pressRecord(window: Page): Promise<void> {
  await pointAndClick(window, window.getByTestId("plus-menu"));
  await pointAndClick(window, window.getByTestId("plus-record-meeting"));
  await expect(sheet(window)).toBeVisible();
  await expect(window.getByTestId("first-recording-start")).toBeFocused();
}

/** Saves a picture, with the download at the real model's size rather than the stand-in's. */
async function picture(app: ElectronApplication, window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  const total = 199_056_205;
  const model: TranscriptionModelStatus = {
    name: "speech",
    host: "huggingface.co",
    state: "downloading",
    downloadedBytes: Math.round(total * 0.4),
    totalBytes: total,
    error: null,
  };
  const status = await (await bridge(window)).evaluate((each) => each.getTranscriptionModel());
  if (status?.state === "downloading") {
    await emit(app, "transcriptionModel.status", model);
    const shown: Meeting[] = (await meetings(window)).map((meeting) =>
      meeting.transcript?.model
        ? { ...meeting, transcript: { ...meeting.transcript, model } }
        : meeting,
    );
    await emit(app, "meetings.changed", shown);
  }
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

for (const language of ["en", "zh-CN"] as const) {
  test(`the first Record's sheet starts the speech model's download; Esc makes no Meeting and the download goes on in Settings and the next Record; Start records at once, and once the model is here the bar says what it captures (${language})`, async () => {
    const server = await modelServer("holding");
    const { app, window } = await launch(dataDir, server.url, language, true);
    try {
      const before = await minds(window);
      expect(server.requests()).toBe(0);
      await pressRecord(window);
      await expect(sheet(window)).toContainText(say(language, "meetings.first.title"));
      await expect(sheet(window)).toContainText(say(language, "meetings.foot.tell"));
      await expect(sheet(window)).toContainText(say(language, "meetings.route.here"));
      const model = window.getByTestId("first-recording-model");
      await expect(model).toHaveText(say(language, "meetings.model.progress", PART));
      await expect(model.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "40");
      expect(server.requests()).toBe(1);
      await picture(app, window, `first-recording-sheet-${language}`);

      await window.keyboard.press("Escape");
      await expect(sheet(window)).toBeHidden();
      expect(await meetings(window)).toEqual([]);
      expect((await minds(window)).map((mind) => mind.id)).toEqual(before.map((mind) => mind.id));

      await runCommandNamed(window, "settings.speechModel", "meetings.model.label");
      const settings = window.getByTestId("settings");
      await expect(settings).toHaveAttribute("data-page", "meetings");
      const row = settings.getByTestId("meetings-speech-model");
      await expect(row).toBeFocused();
      await expect(row).toContainText(say(language, "meetings.model.downloading", PART));
      await expect(row.getByTestId("speech-model-download")).toHaveCount(0);
      await picture(app, window, `first-recording-settings-downloading-${language}`);
      await window.keyboard.press("Escape");
      await expect(settings).toBeHidden();

      await pressRecord(window);
      await expect(model).toHaveText(say(language, "meetings.model.progress", PART));
      await pointAndClick(window, window.getByTestId("first-recording-start"));
      await expect(sheet(window)).toBeHidden();
      await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");
      expect((await meetings(window)).map((each) => each.status)).toEqual(["recording"]);
      const line = overBar(window).getByTestId("meeting-transcript-line");
      await expect(line).toHaveText(say(language, "meetings.transcript.downloading", PART));
      expect(server.requests()).toBe(1);
      await picture(app, window, `first-recording-bar-downloading-${language}`);

      // Paused while the model downloads, the line says paused, not recording (#4158).
      const meetingId = (await meetings(window))[0]?.id ?? "";
      await (await bridge(window)).evaluate((each, id) => each.pauseMeeting(id), meetingId);
      await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "paused");
      await expect(line).toHaveText(say(language, "meetings.transcript.downloadingPaused", PART));
      await picture(app, window, `first-recording-bar-paused-downloading-${language}`);
      await (await bridge(window)).evaluate((each, id) => each.resumeMeeting(id), meetingId);
      await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");
      await expect(line).toHaveText(say(language, "meetings.transcript.downloading", PART));

      server.release();
      await firstTranscriptLine(window);
      const capture = overBar(window).getByTestId("meeting-capture-line");
      await expect(capture).toHaveText(say(language, "meetings.foot.captureBoth"), {
        timeout: 15_000,
      });
      await expect(overBar(window).locator('[role="status"], [role="alert"]')).toHaveCount(1);
      await expect(window.getByText(say(language, "meetings.transcript.behind"))).toHaveCount(0);
      expect((await meetings(window))[0]?.transcript?.state).toBe("live");
      await picture(app, window, `first-recording-bar-capture-${language}`);
      await stopMeeting(window);
    } finally {
      await app.close();
      await server.close();
    }
  });

  test(`Settings › Meetings downloads the speech model ahead of the first Meeting, says when it failed with Try again, then Ready; the first Record then only waits for Start (${language})`, async () => {
    const server = await modelServer("failing");
    const { app, window } = await launch(dataDir, server.url, language);
    try {
      await runCommandNamed(window, "settings.speechModel", "meetings.model.label");
      const row = window.getByTestId("meetings-speech-model");
      await expect(row).toContainText(say(language, "meetings.model.missing", { size: "2.5 MB" }));
      expect(server.requests()).toBe(0);
      await picture(app, window, `first-recording-settings-missing-${language}`);

      await pointAndClick(window, row.getByTestId("speech-model-download"));
      const failed = row.getByTestId("speech-model-failed");
      await expect(failed).toContainText(say(language, "meetings.model.failed"));
      await expect(failed.getByTestId("speech-model-retry")).toHaveText(
        say(language, "meetings.transcript.retry"),
      );
      await picture(app, window, `first-recording-settings-failed-${language}`);

      server.serve("serving");
      await pointAndClick(window, row.getByTestId("speech-model-retry"));
      await expect(row.getByTestId("meetings-route-line")).toBeVisible();
      await expect(row.getByTestId("speech-model-failed")).toHaveCount(0);
      await expect(row.getByTestId("speech-model-download")).toHaveCount(0);
      await window.keyboard.press("Escape");

      const asked = server.requests();
      await pressRecord(window);
      await expect(window.getByTestId("first-recording-model")).toHaveText(
        say(language, "meetings.model.readyNamed"),
      );
      await picture(app, window, `first-recording-sheet-ready-${language}`);
      await window.keyboard.press("Enter");
      await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");
      await expect(overBar(window).getByTestId("meeting-capture-line")).toHaveText(
        say(language, "meetings.foot.tell"),
      );
      await picture(app, window, `first-recording-bar-tell-${language}`);
      expect(server.requests()).toBe(asked);
      await stopMeeting(window);
    } finally {
      await app.close();
      await server.close();
    }
  });
}

test("where the first run chose how to transcribe, the first Record's sheet only says to tell everyone", async () => {
  const server = await modelServer("serving");
  const { app, window } = await launch(dataDir, server.url, "en");
  try {
    await (await bridge(window)).evaluate((each) =>
      each.updateSettings({ device: { transcriptionRoute: "local" } }),
    );
    await pressRecord(window);
    await expect(sheet(window)).toContainText("Tell everyone you’re recording.");
    await expect(sheet(window)).not.toContainText("Transcribe on this computer");
    await expect(window.getByTestId("first-recording-model")).toHaveCount(0);
    await window.getByTestId("first-recording-start").click();
    await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");
    await stopMeeting(window);
  } finally {
    await app.close();
    await server.close();
  }
});

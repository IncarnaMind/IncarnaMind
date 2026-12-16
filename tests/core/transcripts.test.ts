import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { AudioCapture, AudioSink, Core } from "../../src/core";
import { MEETING_SAMPLE_RATE } from "../../src/core/adapters";
import { readVtt } from "../../src/core/documents/formats/vtt";
import { listParts, meetingFolder } from "../../src/core/meetings/audioFiles";
import {
  createFakeSpeechEngine,
  FAKE_LINES,
  FAKE_THEIR_LINES,
} from "../../src/core/transcription/fake";
import { askAndFinish, citingModel, onlyCitation, type ShownPassage } from "../helpers/citations";
import { createTempDataFolder, nextTurn, startCore } from "../helpers/core";
import { startModelServer } from "../helpers/embedding";
import { heldClock } from "../helpers/heldClock";
import { recordingLog } from "../helpers/log";
import { connectToMind } from "../helpers/mindClient";
import {
  fakeSeparator,
  NO_SPEAKER_FILES,
  NO_TRANSCRIPTION_FILES,
  transcribingCore,
  transcriptFileLines,
  transcriptOf,
  until,
} from "../helpers/transcription";

const SECOND = 1000;
/** How long a recording call's Transcript goes between reads while it is short. */
const INDEX_SPACING = 20 * SECOND;

async function documentOf(core: Core, documentId: string) {
  const document = (await core.listDocuments()).find((each) => each.id === documentId);
  if (!document) throw new Error(`No Document ${documentId}.`);
  return document;
}

describe("A Meeting's live Transcript", { timeout: 60_000 }, () => {
  test("a recorded stream gives a Transcript Document from its first line; a Question cites a time, and the check finds it", async () => {
    const dataDir = await createTempDataFolder();
    const quote = FAKE_LINES[1] as string;
    const clock = heldClock();
    const { core, record } = await transcribingCore(dataDir, {
      paceTimers: clock.timers,
      model: citingModel({
        query: "launch",
        records: (passages: ShownPassage[]) => [
          { marker: 1, passage: passages[0]?.id, quote: `[0:01] ${quote}` },
        ],
        answer: "The launch moves to the eighteenth of November [^1].",
      }),
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    expect((await transcriptOf(core, meeting.id)).state).toMatch(/preparing|live/);

    record(9 * SECOND);
    const live = await until(core, meeting.id, (transcript) => transcript.lines >= 4);
    expect(live).toMatchObject({ state: "live", savedPath: null });
    const documentId = live.documentId as string;
    const document = await documentOf(core, documentId);
    expect(document).toMatchObject({
      kind: "transcript",
      name: "Transcript · Meeting, 6 October",
      path: join(dataDir, "Transcripts", `${meeting.id}.vtt`),
    });
    const vtt = readVtt(readFileSync(document.path, "utf8"));
    const said = (speaker: string) => vtt.cues.filter((cue) => cue.speaker === speaker);
    expect(said("Me").slice(0, 2)).toEqual([
      { startMs: 0, endMs: 2000, text: FAKE_LINES[0], speaker: "Me" },
      // A stretch is decoded from a quarter of a second before the detector heard it.
      { startMs: 1750, endMs: 4000, text: FAKE_LINES[1], speaker: "Me" },
    ]);
    expect(said("Them").map((cue) => cue.text)).toEqual(
      FAKE_THEIR_LINES.slice(0, said("Them").length),
    );
    expect(vtt.cues.length).toBe(said("Me").length + said("Them").length);

    // Searchable and citable while the Meeting records, though other Documents wait. The first
    // read of the file may have come before its second line, and the next one is spaced a while
    // after it: the test ends that wait, rather than wait for the spacing to pass.
    clock.advance(INDEX_SPACING);
    await vi.waitFor(
      async () => {
        const found = await core.searchPassages("eighteenth of November", { mode: "keyword" });
        expect(found.map((passage) => passage.documentId)).toContain(documentId);
      },
      { timeout: 20_000, interval: 50 },
    );
    const mind = await core.createMind({ title: "Launch" });
    const client = await connectToMind(core, mind.id);
    const { answerId } = await askAndFinish(core, client, mind.id, "When does the launch move to?");
    expect(onlyCitation(client, answerId)).toMatchObject({
      documentId,
      location: { kind: "time", from: 1750, to: 4000, speaker: "Me" },
      quote,
      check: "found",
    });

    // At Stop it is finished in the Library's own folder: kept there, never written to a folder
    // the User has to choose (#763).
    await core.stopMeeting(meeting.id);
    const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
    const path = join(dataDir, "Transcripts", `${meeting.id}.vtt`);
    expect(saved.savedPath).toBe(path);
    expect(readFileSync(path, "utf8")).toMatch(/^WEBVTT\n\n00:00:00\.000 --> 00:00:02\.000\n/);
    expect(
      existsSync(join(dataDir, "Documents", "IncarnaMind", "Transcript · Meeting, 6 October.vtt")),
    ).toBe(false);
    await vi.waitFor(async () => expect((await documentOf(core, documentId)).path).toBe(path));
    // Still a Document in the Library after a restart.
    core.close();
    expect(await documentOf(startCore(dataDir), documentId)).toMatchObject({
      path,
      fileStatus: "available",
      kind: "transcript",
    });
  });

  test("the engine's process crashes mid-meeting: it starts again, the gap is marked, and filled from the audio at Stop", async () => {
    const dataDir = await createTempDataFolder();
    const { core, record, engineHost } = await transcribingCore(dataDir);
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(5 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 2);

    engineHost.crash();
    record(3 * SECOND);
    await vi.waitFor(() => expect(engineHost.started).toBe(2), { timeout: 10_000 });
    const path = join(dataDir, "Transcripts", `${meeting.id}.vtt`);
    await vi.waitFor(() => expect(readFileSync(path, "utf8")).toMatch(/^NOTE gap .* restarted$/m), {
      timeout: 10_000,
    });
    const gap = readVtt(readFileSync(path, "utf8")).gaps[0];
    expect(gap?.reason).toBe("restarted");
    record(6 * SECOND);
    await until(
      core,
      meeting.id,
      (transcript) => transcript.state === "live" && transcript.lines >= 4,
    );

    await core.stopMeeting(meeting.id);
    const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
    const final = readVtt(readFileSync(saved.savedPath as string, "utf8"));
    expect(final.gaps).toEqual([]);
    expect(
      final.cues.some((cue) => cue.startMs >= (gap?.fromMs ?? 0) && cue.startMs < (gap?.toMs ?? 0)),
    ).toBe(true);
  });

  test("speech model progress and retry are available without making a Meeting", async () => {
    const server = await startModelServer({ "first.onnx": 400, "second.onnx": 600 });
    server.behave("second.onnx", { held: true, corrupt: true });
    const { core } = await transcribingCore(await createTempDataFolder(), {
      transcriptionModelSource: { ...NO_TRANSCRIPTION_FILES, model: server.source },
    });
    expect((await core.getSettings()).localTranscription).toBe(true);
    const progress: number[] = [];
    core.on("transcriptionModel.status", (status) => progress.push(status.downloadedBytes));
    expect(await core.getTranscriptionModel()).toMatchObject({
      state: "not-downloaded",
      downloadedBytes: 0,
      totalBytes: 1000,
    });
    await Promise.all([core.downloadTranscriptionModel(), core.downloadTranscriptionModel()]);
    await vi.waitFor(() => expect(progress).toContain(400));
    expect(await core.getTranscriptionModel()).toMatchObject({
      state: "downloading",
      downloadedBytes: 400,
      totalBytes: 1000,
    });
    expect(server.requests.filter((request) => request.path === "first.onnx")).toHaveLength(1);
    server.release();
    await vi.waitFor(async () =>
      expect(await core.getTranscriptionModel()).toMatchObject({ state: "failed" }),
    );

    server.behave("second.onnx", {});
    await core.downloadTranscriptionModel();
    await vi.waitFor(async () =>
      expect(await core.getTranscriptionModel()).toMatchObject({
        state: "ready",
        downloadedBytes: 1000,
        error: null,
      }),
    );
    expect(await core.listMeetings()).toEqual([]);
    expect(server.requests.filter((request) => request.path === "first.onnx")).toHaveLength(1);
  });

  test("a long first download gives way to live lines and earlier speech is transcribed after Stop", async () => {
    const server = await startModelServer({ "model.onnx": 1000 });
    server.behave("model.onnx", { held: true });
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir, {
      transcriptionModelSource: { ...NO_TRANSCRIPTION_FILES, model: server.source },
    });
    await core.downloadTranscriptionModel();
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(44 * SECOND);
    expect(await transcriptOf(core, meeting.id)).toMatchObject({
      state: "preparing",
      lines: 0,
      model: { state: "downloading" },
    });

    server.release();
    await until(core, meeting.id, (transcript) => transcript.state === "live");
    record(6 * SECOND);
    const live = await until(core, meeting.id, (transcript) => transcript.lines > 0);
    expect(live).toMatchObject({ state: "live", problem: null });
    const during = transcriptFileLines(dataDir, meeting.id);
    expect(during[0]?.startMs).toBeGreaterThanOrEqual(41 * SECOND);
    expect(await core.listMeetings()).toContainEqual(
      expect.objectContaining({ status: "recording" }),
    );

    await core.stopMeeting(meeting.id);
    await until(core, meeting.id, (transcript) => transcript.state === "saved");
    const final = transcriptFileLines(dataDir, meeting.id);
    expect(final[0]?.startMs).toBe(0);
    expect(final.at(-1)?.endMs).toBeGreaterThanOrEqual(48 * SECOND);
  });

  test.each([
    ["", false],
    [", with a streaming model's live words too (#2662)", true],
  ])(
    "live text that falls behind says so, and the rest is transcribed from the audio after Stop%s",
    async (_with, live) => {
      const dataDir = await createTempDataFolder();
      const { core, record } = await transcribingCore(dataDir, { engine: { decodeMs: 30, live } });
      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id });
      await until(core, meeting.id, (transcript) => transcript.state === "live");

      // Forty seconds arrive at once: far more than the engine has decoded.
      record(40 * SECOND);
      await until(core, meeting.id, (transcript) => transcript.state === "behind");

      await core.stopMeeting(meeting.id);
      const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
      const final = readVtt(readFileSync(saved.savedPath as string, "utf8"));
      expect(final.cues.length).toBeGreaterThanOrEqual(19);
      expect(final.cues.at(-1)?.endMs).toBeGreaterThanOrEqual(38 * SECOND);
      // What was transcribed from the audio after Stop is labelled by its source too.
      const late = final.cues.filter((cue) => cue.startMs >= 30 * SECOND);
      expect(new Set(late.map((cue) => cue.speaker))).toEqual(new Set(["Me", "Them"]));
    },
  );

  // protects=a stretch with no audio on disk is said to have none captured, and "its audio was deleted" only when the audio was deleted; a stretch under a second is not listed; fails_when=audio that was never saved is said to be deleted, or a gap of under a second is listed; no_claim=the capture's own stalls, which the fake capture has none of (#1343).
  test.each([
    ["never saved", false, "uncaptured"],
    ["deleted", true, "lost"],
  ] as const)(
    "audio %s: the stretch with none is a gap that says which",
    async (_what, deleted, reason) => {
      const dataDir = await createTempDataFolder();
      const { core, record } = await transcribingCore(dataDir, { engine: { decodeMs: 30 } });
      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id });
      await until(core, meeting.id, (transcript) => transcript.state === "live");
      record(5 * SECOND);
      await until(core, meeting.id, (transcript) => transcript.lines >= 2);
      record(40 * SECOND);
      await until(core, meeting.id, (transcript) => transcript.state === "behind");
      // What 5 to 25 seconds had in them is gone, as the User's deleting it, or a capture that never made it, leaves it.
      for (const part of listParts(meetingFolder(dataDir, meeting.id))) {
        if (part.offsetMs >= 5 * SECOND && part.offsetMs < 25 * SECOND) rmSync(part.path);
      }
      if (deleted) await core.deleteMeetingAudio(meeting.id);

      await core.stopMeeting(meeting.id);
      const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
      const { gaps } = readVtt(readFileSync(saved.savedPath as string, "utf8"));
      expect(gaps.length).toBeGreaterThan(0);
      expect(new Set(gaps.map((gap) => gap.reason))).toEqual(new Set([reason]));
      expect(gaps.every((gap) => gap.toMs - gap.fromMs >= 1000)).toBe(true);
    },
  );

  // protects=the system's permission prompt holding the capture is a gap that says it waited, never that audio was deleted, and a wait under a second is not listed; fails_when=the stretch is uncaptured or lost, or a sub-second wait is a gap; no_claim=the page's waiting state, which the smoke test covers.
  test.each([
    ["two seconds", 2 * SECOND, true],
    ["under a second", 400, false],
  ] as const)(
    "the capture waits %s for the microphone permission: its stretch is a gap only when it is listed",
    async (_what, waitMs, listed) => {
      const dataDir = await createTempDataFolder();
      const { core, capture, clock, record } = await transcribingCore(dataDir, {
        capture: { microphone: "waiting" },
      });
      const meeting = await core.createMeeting();
      const started = await core.startMeeting({ meetingId: meeting.id });
      expect(started.sources.microphone).toBe("waiting");

      clock.advance(waitMs);
      capture.answerPermission();
      expect((await core.listMeetings()).find((each) => each.id === meeting.id)?.sources).toEqual({
        microphone: "recording",
        system: "recording",
      });
      record(9 * SECOND);
      await until(core, meeting.id, (transcript) => transcript.lines >= 4);

      await core.stopMeeting(meeting.id);
      const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
      const { gaps } = readVtt(readFileSync(saved.savedPath as string, "utf8"));
      expect(gaps.filter((gap) => gap.reason === "permission")).toEqual(
        listed ? [{ fromMs: 0, toMs: waitMs, reason: "permission" }] : [],
      );
      expect(gaps.map((gap) => gap.reason)).not.toContain("lost");
      expect(gaps.map((gap) => gap.reason)).not.toContain("uncaptured");
      expect(gaps.every((gap) => gap.toMs - gap.fromMs >= 1000)).toBe(true);
    },
  );

  // protects=a capture that stalls leaves a gap that says no sound came in, one for both sources, not that audio was deleted; fails_when=the stretch is uncaptured or lost, or each source lists its own stall; no_claim=how the recording details word the same stall.
  test("a capture that stalls is a gap that says so, once, not that its audio was deleted", async () => {
    const dataDir = await createTempDataFolder();
    const { core, clock, record } = await transcribingCore(dataDir);
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(5 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 2);

    // Three seconds pass with no audio from either source, then both come back.
    clock.advance(3 * SECOND);
    record(6 * SECOND);

    await core.stopMeeting(meeting.id);
    const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
    const { gaps } = readVtt(readFileSync(saved.savedPath as string, "utf8"));
    expect(gaps).toEqual([{ fromMs: 5 * SECOND, toMs: 8 * SECOND, reason: "stalled" }]);
  });

  test("a line whose words hold control characters is kept as one line, and the file reads back (#981)", async () => {
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir, {
      engine: { lines: ["The launch\nmoves to the\u0007 eighteenth.\n\nDone", "Next\tline."] },
    });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(5 * SECOND, ["microphone"]);
    const live = await until(core, meeting.id, (transcript) => transcript.lines >= 2);
    if (!live.documentId) throw new Error("The Transcript has no Document yet.");
    const document = await documentOf(core, live.documentId);
    const file = readFileSync(document.path, "utf8");

    const cues = readVtt(file).cues;
    expect(cues.slice(0, 2).map((cue) => cue.text)).toEqual([
      "The launch moves to the eighteenth. Done",
      "Next line.",
    ]);
    // No blank line inside a cue, which would end it.
    expect(file).not.toMatch(/-->[^\n]*\n[^\n]*\n\n[^\n]*\n\n/);
    expect(cues.length).toBe(live.lines);
  });

  test("a Meeting where nothing was said saves no Transcript", async () => {
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir);
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(5 * SECOND, []);
    await core.stopMeeting(meeting.id);
    const transcript = await until(core, meeting.id, (each) => each.state === "empty");
    expect(transcript).toMatchObject({ documentId: null, lines: 0, savedPath: null });
  });

  test("IncarnaMind closes while recording: what was recorded after live text got is transcribed once the Meeting stops", async () => {
    const dataDir = await createTempDataFolder();
    const first = await transcribingCore(dataDir, { engine: { decodeMs: 30 } });
    const meeting = await first.core.createMeeting();
    await first.core.startMeeting({ meetingId: meeting.id });
    await until(first.core, meeting.id, (transcript) => transcript.state === "live");
    first.record(20 * SECOND);
    first.core.close();

    const second = await transcribingCore(dataDir);
    const recovered = (await second.core.listMeetings())[0];
    expect(recovered).toMatchObject({ status: "paused", pausedBy: "interrupted" });
    await second.core.stopMeeting(meeting.id);
    const saved = await until(
      second.core,
      meeting.id,
      (transcript) => transcript.state === "saved",
    );
    const final = readVtt(readFileSync(saved.savedPath as string, "utf8"));
    expect(final.cues.at(-1)?.endMs).toBeGreaterThanOrEqual(18 * SECOND);
  });

  test("audio that waited for a slow engine goes to it when it starts, and live text doesn't fall behind for it", async () => {
    const dataDir = await createTempDataFolder();
    const loaded = Promise.withResolvers<void>();
    const { core, record } = await transcribingCore(dataDir, { loads: loaded.promise });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    // Fifty seconds while the engine starts: more than live text may lag, less than is kept for it.
    record(50 * SECOND);
    expect((await transcriptOf(core, meeting.id)).state).toBe("preparing");
    loaded.resolve();
    await until(
      core,
      meeting.id,
      (transcript) => transcript.state === "live" && transcript.lines >= 20,
    );
    record(5 * SECOND);
    const live = await until(core, meeting.id, (transcript) => transcript.lines >= 22);
    expect(live.state).toBe("live");
  });

  test("a Meeting saved and left alone frees the engine's models; the next Meeting records while they load again (#2673)", async () => {
    const dataDir = await createTempDataFolder();
    let built = 0;
    let unloading = 0;
    let loading: PromiseWithResolvers<void> | null = null;
    const { core, record } = await transcribingCore(dataDir, {
      serving: {
        idleMs: 100,
        unloaded: () => {
          unloading++;
        },
      },
      engineFactory: async () => {
        built++;
        await loading?.promise;
        return createFakeSpeechEngine();
      },
    });
    const first = await core.createMeeting();
    await core.startMeeting({ meetingId: first.id });
    record(9 * SECOND);
    await until(core, first.id, (transcript) => transcript.lines >= 4);
    await core.stopMeeting(first.id);
    const savedFirst = await until(core, first.id, (transcript) => transcript.state === "saved");
    const firstCues = readVtt(readFileSync(savedFirst.savedPath as string, "utf8")).cues;

    // The idle wait passes with no Meeting: the engine's process ends.
    const before = unloading;
    await vi.waitFor(() => expect(unloading).toBeGreaterThan(before), { timeout: 20_000 });
    expect(built).toBe(1);

    loading = Promise.withResolvers<void>();
    const second = await core.createMeeting();
    await core.startMeeting({ meetingId: second.id });
    record(9 * SECOND);
    expect((await transcriptOf(core, second.id)).state).toBe("preparing");

    loading.resolve();
    await until(
      core,
      second.id,
      (transcript) => transcript.state === "live" && transcript.lines >= 4,
    );
    await core.stopMeeting(second.id);
    const savedSecond = await until(core, second.id, (transcript) => transcript.state === "saved");
    expect(readVtt(readFileSync(savedSecond.savedPath as string, "utf8")).cues).toEqual(firstCues);
  });

  test("a paused Meeting's engine leaves memory while it waits, and its next audio loads it again without a restart (#2673)", async () => {
    const dataDir = await createTempDataFolder();
    let built = 0;
    let unloading = 0;
    let loading: PromiseWithResolvers<void> | null = null;
    const { core, record } = await transcribingCore(dataDir, {
      serving: {
        idleMs: 100,
        unloaded: () => {
          unloading++;
        },
      },
      engineFactory: async () => {
        built++;
        await loading?.promise;
        return createFakeSpeechEngine();
      },
    });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(6 * SECOND, ["microphone"]);
    await until(core, meeting.id, (transcript) => transcript.lines >= 2);

    await core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });
    const before = unloading;
    await vi.waitFor(() => expect(unloading).toBeGreaterThan(before), { timeout: 20_000 });
    expect(built).toBe(1);

    loading = Promise.withResolvers<void>();
    await core.setMeetingMicrophone({ meetingId: meeting.id, paused: false });
    record(9 * SECOND, ["microphone"]);
    // The audio waits while the engine comes back.
    expect((await transcriptOf(core, meeting.id)).state).toBe("preparing");
    loading.resolve();
    await until(
      core,
      meeting.id,
      (transcript) => transcript.state === "live" && transcript.lines >= 4,
    );
    expect(built).toBe(2);
    // The pause's last stretch was transcribed by its finish: the idle unload is no gap.
    const path = join(dataDir, "Transcripts", `${meeting.id}.vtt`);
    expect(
      readVtt(readFileSync(path, "utf8")).gaps.filter((gap) => gap.reason === "restarted"),
    ).toEqual([]);
    await core.stopMeeting(meeting.id);
    const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
    expect(readVtt(readFileSync(saved.savedPath as string, "utf8")).gaps).toEqual([]);
  });

  test("audio sent just as the process unloads idle is marked as a gap, and read from the kept audio after Stop (#2673)", async () => {
    const dataDir = await createTempDataFolder();
    const { core, record, engineHost } = await transcribingCore(dataDir);
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(4 * SECOND);
    await until(
      core,
      meeting.id,
      (transcript) => transcript.state === "live" && transcript.lines >= 2,
    );

    // Two seconds are counted as sent, then the process ends idle before any of them arrives.
    record(2 * SECOND);
    engineHost.unload();
    record(4 * SECOND);
    await vi.waitFor(() => expect(engineHost.started).toBe(2), { timeout: 10_000 });
    await until(
      core,
      meeting.id,
      (transcript) => transcript.state === "live" && transcript.lines >= 4,
    );

    const path = join(dataDir, "Transcripts", `${meeting.id}.vtt`);
    const gap = readVtt(readFileSync(path, "utf8")).gaps.find(
      (each) => each.reason === "restarted" && each.toMs > each.fromMs,
    );
    expect(gap).toBeDefined();
    expect(gap?.toMs).toBeGreaterThan(4000);

    await core.stopMeeting(meeting.id);
    const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
    const final = readVtt(readFileSync(saved.savedPath as string, "utf8"));
    // The lost stretch is read from the kept audio after Stop, so nothing stays missing.
    expect(final.gaps).toEqual([]);
    expect(
      final.cues.some((cue) => cue.startMs >= (gap?.fromMs ?? 0) && cue.startMs < (gap?.toMs ?? 0)),
    ).toBe(true);
  });

  test("a Meeting in a Mind with no title yet names its Transcript plainly", async () => {
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir);
    const mind = await core.createMind({ title: "" });
    const meeting = await core.createMeeting({ mindId: mind.id });
    await core.startMeeting({ meetingId: meeting.id });
    record(3 * SECOND);
    const live = await until(core, meeting.id, (transcript) => transcript.documentId !== null);
    expect((await documentOf(core, live.documentId as string)).name).toBe("Transcript");
  });

  test("IncarnaMind closing while a Transcript is being finished leaves it to finish at the next start", async () => {
    const dataDir = await createTempDataFolder();
    const first = await transcribingCore(dataDir, { engine: { decodeMs: 30 } });
    const meeting = await first.core.createMeeting();
    await first.core.startMeeting({ meetingId: meeting.id });
    await until(first.core, meeting.id, (transcript) => transcript.state === "live");
    first.record(40 * SECOND);
    await first.core.stopMeeting(meeting.id);
    expect((await transcriptOf(first.core, meeting.id)).state).toBe("finishing");
    first.core.close();
    // Nothing reaches the closed core; the next start finishes what was left.
    const second = await transcribingCore(dataDir);
    const saved = await until(
      second.core,
      meeting.id,
      (transcript) => transcript.state === "saved",
    );
    expect(readVtt(readFileSync(saved.savedPath as string, "utf8")).cues.length).toBeGreaterThan(
      10,
    );
  });

  // protects=quitting right after Stop, while the engine still finishes the last streams, costs no line: the stretch it was finishing is read from the recording at the next start, and the closed core loads no engine again and logs no failure (#2957); fails_when=the Transcript ends where live text had got to, or the quit starts the engine again; no_claim=a hard crash of the app, with no close.
  test("quitting while the last streams are finished after Stop loses no line: the next start reads them from the recording", async () => {
    const recorded = async (dataDir: string, log?: ReturnType<typeof recordingLog>["log"]) => {
      const meetingCore = await transcribingCore(dataDir, log && { log });
      const meeting = await meetingCore.core.createMeeting();
      await meetingCore.core.startMeeting({ meetingId: meeting.id });
      await until(meetingCore.core, meeting.id, (transcript) => transcript.state === "live");
      meetingCore.record(9 * SECOND);
      await until(meetingCore.core, meeting.id, (transcript) => transcript.lines >= 4);
      await meetingCore.core.stopMeeting(meeting.id);
      return { ...meetingCore, meeting };
    };
    const linesOf = (path: string | null) =>
      readVtt(readFileSync(path as string, "utf8")).cues.map((cue) => [cue.speaker, cue.endMs]);

    const control = await recorded(await createTempDataFolder());
    const whole = await until(control.core, control.meeting.id, (each) => each.state === "saved");

    const dataDir = await createTempDataFolder();
    const { log, entries } = recordingLog();
    const first = await recorded(dataDir, log);
    expect((await transcriptOf(first.core, first.meeting.id)).state).toBe("finishing");
    first.core.close();
    await nextTurn();
    expect(first.engineHost.started).toBe(1);
    expect(entries.filter((entry) => entry.level !== "info")).toEqual([]);

    const second = await transcribingCore(dataDir);
    const saved = await until(
      second.core,
      first.meeting.id,
      (transcript) => transcript.state === "saved",
    );
    expect(linesOf(whole.savedPath)).toHaveLength(10);
    expect(linesOf(saved.savedPath)).toEqual(linesOf(whole.savedPath));
  });

  test("a Chinese interface names the Transcript 转写稿", async () => {
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir, {
      engine: { lines: ["发布日期推迟到十一月十八日。"] },
    });
    await core.updateSettings({ user: { language: "zh-CN" } });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(3 * SECOND);
    const live = await until(core, meeting.id, (transcript) => transcript.documentId !== null);
    expect((await documentOf(core, live.documentId as string)).name).toBe("转写稿 · 会议，10月6日");
  });
});

describe("Who said each line (#941)", { timeout: 60_000 }, () => {
  /** The lines in the Transcript's file now, in the order it keeps them. */
  async function linesOf(core: Core, meetingId: string) {
    const { documentId } = await transcriptOf(core, meetingId);
    if (!documentId) throw new Error("The Transcript has no Document yet.");
    const document = await documentOf(core, documentId);
    return readVtt(readFileSync(document.path, "utf8")).cues;
  }

  test("the microphone's lines read Me and the computer sound's read Them, from the first line, in time order", async () => {
    const { core, record } = await transcribingCore(await createTempDataFolder());
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(7 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 4);

    const lines = await linesOf(core, meeting.id);
    expect(lines.slice(0, 2).map((line) => line.speaker)).toEqual(["Me", "Them"]);
    const said = (speaker: string) => lines.filter((line) => line.speaker === speaker);
    expect(said("Me")[0]?.text).toBe(FAKE_LINES[0]);
    expect(said("Them")[0]?.text).toBe(FAKE_THEIR_LINES[0]);
    expect(lines.every((line) => line.speaker === "Me" || line.speaker === "Them")).toBe(true);
    expect(lines.map((line) => line.startMs)).toEqual(
      lines.map((line) => line.startMs).sort((a, b) => a - b),
    );
  });

  test("both sides speaking at once give two lines, not one merged line", async () => {
    const { core, record } = await transcribingCore(await createTempDataFolder());
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(6 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 4);

    const lines = await linesOf(core, meeting.id);
    const overlapping = lines.filter((mine) =>
      lines.some(
        (theirs) =>
          mine.speaker === "Me" &&
          theirs.speaker === "Them" &&
          mine.startMs < theirs.endMs &&
          theirs.startMs < mine.endMs,
      ),
    );
    expect(overlapping.length).toBeGreaterThanOrEqual(2);
    expect(lines.map((line) => line.startMs)).toEqual(
      lines.map((line) => line.startMs).sort((a, b) => a - b),
    );
  });

  // protects=in a call the microphone's lines are the User's from the first, though the User spoke before the others made a sound: once the computer's sound is heard, the earlier lines become Me, live and in the saved file; with the computer's sound off they stay Speaker ? (#2305); fails_when=a line said before the computer's sound was heard keeps Speaker ?, or a room's line reads Me; no_claim=a macOS that never allows the computer's sound, which the tests below cover.
  test("the User speaks before the others make a sound: the microphone's lines read Me from the first line, and after Stop", async () => {
    const said = async (systemAudio: boolean) => {
      const { core, record } = await transcribingCore(await createTempDataFolder());
      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id, systemAudio });
      record(5 * SECOND, ["microphone"]);
      await until(core, meeting.id, (transcript) => transcript.lines >= 2);
      const before = (await linesOf(core, meeting.id)).map((line) => line.speaker);
      record(5 * SECOND);
      await until(core, meeting.id, (transcript) => transcript.lines >= (systemAudio ? 5 : 4));
      await core.stopMeeting(meeting.id);
      const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
      const lines = readVtt(readFileSync(saved.savedPath as string, "utf8")).cues;
      core.close();
      return { before, lines };
    };

    const call = await said(true);
    expect(call.before).toEqual(["Speaker ?", "Speaker ?"]);
    expect(call.lines[0]).toMatchObject({ speaker: "Me", text: FAKE_LINES[0] });
    expect(call.lines.filter((line) => line.speaker === "Me").map((line) => line.text)).toEqual(
      FAKE_LINES.slice(0, 5),
    );
    expect(call.lines.filter((line) => line.speaker === "Them").length).toBeGreaterThan(0);
    expect(call.lines.some((line) => line.speaker === "Speaker ?")).toBe(false);

    const room = await said(false);
    expect(room.lines.map((line) => line.text)).toEqual(FAKE_LINES.slice(0, 5));
    expect(room.lines.map((line) => line.speaker)).toEqual([
      "Speaker ?",
      "Speaker ?",
      "Speaker ?",
      "Speaker ?",
      "Speaker ?",
    ]);
  });

  test("a meeting with the microphone only reads Speaker ? and never Them", async () => {
    const { core, record } = await transcribingCore(await createTempDataFolder());
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
    record(5 * SECOND, ["microphone"]);
    await until(core, meeting.id, (transcript) => transcript.lines >= 2);

    const lines = await linesOf(core, meeting.id);
    expect(lines.map((line) => line.speaker)).toEqual(lines.map(() => "Speaker ?"));
    expect(lines[0]?.text).toBe(FAKE_LINES[0]);
  });

  test("the computer's sound that only gives silence, as a macOS that isn't allowing it does, reads Speaker ? until some sound comes", async () => {
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      capture: { system: "silent" },
    });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(5 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 2);

    const lines = await linesOf(core, meeting.id);
    expect(lines.map((line) => line.speaker)).toEqual(lines.map(() => "Speaker ?"));
  });

  test("the computer's sound turned down by the system gives Speaker ? too: nobody else is heard apart", async () => {
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      capture: { system: "denied" },
    });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(5 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 2);

    const lines = await linesOf(core, meeting.id);
    expect(lines.map((line) => line.speaker)).toEqual(lines.map(() => "Speaker ?"));
  });

  test("speech being transcribed shows with whose it is, both sides at once, before any line is finished", async () => {
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      engine: { maxSpeechMs: 20_000 },
    });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(5 * SECOND);

    const live = await until(core, meeting.id, (transcript) => transcript.partials.length === 2);
    expect(live.lines).toBe(0);
    expect(live.documentId).toBeNull();
    expect(live.partials.map((partial) => partial.speaker).sort()).toEqual(["Me", "Them"]);
    for (const partial of live.partials) {
      expect(partial.speaker === "Me" ? FAKE_LINES : FAKE_THEIR_LINES).toContain(partial.text);
    }
    expect(live.partials.map((partial) => partial.startMs)).toEqual(
      live.partials.map((partial) => partial.startMs).sort((a, b) => a - b),
    );
  });

  test("a speech model from before live words gets its streaming model when a Meeting starts, and that Meeting is transcribed meanwhile (#2662)", async () => {
    const dataDir = await createTempDataFolder();
    const streaming = await startModelServer({ "encoder.onnx": 600 });
    // The streaming model's download waits until the test lets it go.
    streaming.behave("encoder.onnx", { held: true });
    const { core, record } = await transcribingCore(dataDir, {
      transcriptionModelSource: { ...NO_TRANSCRIPTION_FILES, live: streaming.source },
    });
    expect((await core.getTranscriptionModel())?.state).toBe("ready");
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(5 * SECOND);

    await until(core, meeting.id, (transcript) => transcript.lines >= 2);
    await vi.waitFor(() =>
      expect(streaming.requests.map((request) => request.path)).toEqual(["encoder.onnx"]),
    );
    expect((await core.getTranscriptionModel())?.state).toBe("ready");

    streaming.release();
    const file = join(dataDir, "models", "streaming-zipformer-zh-en-int8", "encoder.onnx");
    await vi.waitFor(() => expect(existsSync(file)).toBe(true));
  });

  test("with a streaming model, the words being said show as they are heard, then the finished line takes their place (#2662)", async () => {
    const { core, capture, clock } = await transcribingCore(await createTempDataFolder(), {
      engine: { live: true, maxSpeechMs: 20_000 },
    });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
    const microphone = (ms: number, quiet = false) => {
      for (let at = 0; at < ms; at += 100) {
        clock.advance(100);
        capture.push("microphone", 100, quiet);
      }
    };
    const line = FAKE_LINES[0] as string;

    microphone(SECOND);
    const hearing = await until(core, meeting.id, (transcript) => transcript.partials.length > 0);
    // A second in: the first words of what is being said, the line not yet finished.
    expect(line.startsWith(hearing.partials[0]?.text ?? "?")).toBe(true);
    expect(hearing.partials[0]?.text.length).toBeLessThan(line.length);
    expect(hearing.lines).toBe(0);

    microphone(SECOND);
    microphone(SECOND, true);
    await until(
      core,
      meeting.id,
      (transcript) => transcript.lines === 1 && transcript.partials.length === 0,
    );
    expect((await linesOf(core, meeting.id)).map((cue) => cue.text)).toEqual([line]);
  });

  test("a line of the microphone that repeats the computer sound's in the same second is dropped, and the same words said alone are kept", async () => {
    const same = ["The launch moves to the eighteenth of November."];
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      engine: { lines: same, theirLines: same },
    });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    // Both say it together: the microphone's copy is the echo of the other side's.
    record(4 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 1);
    // Then the User says it alone: that is theirs to keep.
    record(2 * SECOND, ["system"]);
    record(4 * SECOND, ["microphone"]);
    await until(
      core,
      meeting.id,
      (transcript) => transcript.state === "live" && transcript.lines >= 2,
    );
    await vi.waitFor(async () =>
      expect((await linesOf(core, meeting.id)).some((line) => line.speaker === "Me")).toBe(true),
    );

    const lines = await linesOf(core, meeting.id);
    const together = lines.filter((line) => line.startMs < 4 * SECOND);
    expect(together.map((line) => line.speaker)).toEqual(together.map(() => "Them"));
    expect(together.length).toBeGreaterThanOrEqual(1);
    // A stretch is decoded from a quarter of a second before the detector heard it.
    const alone = lines.filter((line) => line.speaker === "Me");
    expect(alone.length).toBeGreaterThanOrEqual(1);
    expect(alone.every((line) => line.startMs >= 5 * SECOND)).toBe(true);
  });
});

describe("Pausing my microphone, in the Transcript", { timeout: 60_000 }, () => {
  const PAUSED_AT = 6 * SECOND;
  const RESUMED_AT = 14 * SECOND;

  /** A call both sides speak in, whose microphone is paused after six seconds and, if asked, on again after fourteen. */
  async function pausedCall(dataDir: string, { resumes }: { resumes: boolean }) {
    const call = await transcribingCore(dataDir);
    const meeting = await call.core.createMeeting();
    await call.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    await until(call.core, meeting.id, (transcript) => transcript.state === "live");
    call.record(PAUSED_AT);
    await until(call.core, meeting.id, (transcript) => transcript.lines >= 4);
    await call.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });
    call.record(RESUMED_AT - PAUSED_AT);
    if (resumes) {
      await call.core.setMeetingMicrophone({ meetingId: meeting.id, paused: false });
      call.record(6 * SECOND);
    }
    return { ...call, meeting };
  }

  test("no Me line comes for the stretch, the other side's lines go on, and it is marked once the microphone is on again", async () => {
    const { core, meeting } = await pausedCall(await createTempDataFolder(), { resumes: true });
    await core.stopMeeting(meeting.id);
    const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
    const { cues, gaps } = readVtt(readFileSync(saved.savedPath as string, "utf8"));

    expect(gaps).toEqual([{ fromMs: PAUSED_AT, toMs: RESUMED_AT, reason: "muted" }]);
    const mine = cues.filter((cue) => cue.speaker === "Me");
    const theirs = cues.filter((cue) => cue.speaker === "Them");
    expect(mine.some((cue) => cue.startMs < PAUSED_AT)).toBe(true);
    expect(mine.every((cue) => cue.endMs <= PAUSED_AT || cue.startMs >= RESUMED_AT)).toBe(true);
    expect(mine.some((cue) => cue.startMs >= RESUMED_AT)).toBe(true);
    expect(
      theirs.filter((cue) => cue.startMs >= PAUSED_AT && cue.endMs <= RESUMED_AT).length,
    ).toBeGreaterThanOrEqual(2);
  });

  test("the stretch is open while it lasts, and stopping closes it at the end of the recording", async () => {
    const { core, meeting } = await pausedCall(await createTempDataFolder(), { resumes: false });
    expect((await core.listMeetings())[0]?.microphonePausedAtMs).toBe(PAUSED_AT);

    await core.stopMeeting(meeting.id);
    const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
    const { gaps } = readVtt(readFileSync(saved.savedPath as string, "utf8"));
    expect(gaps).toEqual([{ fromMs: PAUSED_AT, toMs: RESUMED_AT, reason: "muted" }]);
    expect((await core.listMeetings())[0]?.microphonePausedAtMs).toBeNull();
  });

  test("quitting with the call paused too marks the stretch up to where the recording stopped", async () => {
    const dataDir = await createTempDataFolder();
    const { core, meeting } = await pausedCall(dataDir, { resumes: false });
    await core.pauseMeeting(meeting.id);
    core.close();
    const { gaps } = readVtt(
      readFileSync(join(dataDir, "Transcripts", `${meeting.id}.vtt`), "utf8"),
    );
    expect(gaps).toEqual([{ fromMs: PAUSED_AT, toMs: RESUMED_AT, reason: "muted" }]);
  });

  test("quitting with it paused marks the stretch up to then", async () => {
    const dataDir = await createTempDataFolder();
    const { core, meeting } = await pausedCall(dataDir, { resumes: false });
    core.close();
    const { gaps } = readVtt(
      readFileSync(join(dataDir, "Transcripts", `${meeting.id}.vtt`), "utf8"),
    );
    expect(gaps).toEqual([{ fromMs: PAUSED_AT, toMs: RESUMED_AT, reason: "muted" }]);
  });

  test("a .vtt the User added keeps its file and its path; a Meeting's Transcript is IncarnaMind's, and its file goes when its Note is deleted permanently (#763, #2528)", async () => {
    const dataDir = await createTempDataFolder();
    const sourcesDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir);
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(9 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 2);
    await core.stopMeeting(meeting.id);
    const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
    const own = (await core.listDocuments()).find((each) => each.id === saved.documentId);
    if (!own) throw new Error("The Transcript's Document isn't in the Library.");
    expect(own).toMatchObject({ kind: "transcript", keptByApp: true });

    const userFile = join(sourcesDir, "My notes.vtt");
    writeFileSync(userFile, "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nA line of my own.\n");
    await core.addDocuments([userFile]);
    await vi.waitFor(async () => {
      const found = (await core.listDocuments()).find((each) => each.name === "My notes");
      if (found?.status !== "ready") throw new Error("Not ready yet.");
    });
    const user = (await core.listDocuments()).find((each) => each.name === "My notes");
    if (!user) throw new Error("The User's .vtt isn't in the Library.");
    expect(user).toMatchObject({ kind: "transcript", keptByApp: false });

    const ownFile = join(dataDir, "Transcripts", `${meeting.id}.vtt`);
    expect(existsSync(ownFile)).toBe(true);
    await core.deleteDocuments([user.id]);
    await core.deleteMind(meeting.mindId);
    await core.deletePermanently([
      { kind: "mind", id: meeting.mindId },
      { kind: "document", id: user.id },
    ]);
    // IncarnaMind's own Transcript goes; the .vtt the User added stays theirs.
    expect(existsSync(ownFile)).toBe(false);
    expect(existsSync(userFile)).toBe(true);
  });

  test("a Transcript's file that can't be removed is logged, not thrown, and the core keeps working (#763)", async () => {
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir);
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(9 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 2);
    await core.stopMeeting(meeting.id);
    const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
    if (!saved.documentId) throw new Error("The Transcript has no Document.");
    await core.deleteMind(meeting.mindId);

    // Something in its place that can't be removed as a file: removing it fails, and must not throw.
    const file = join(dataDir, "Transcripts", `${meeting.id}.vtt`);
    rmSync(file);
    mkdirSync(join(file, "kept"), { recursive: true });
    await expect(
      core.deletePermanently([{ kind: "mind", id: meeting.mindId }]),
    ).resolves.toBeUndefined();
    expect(existsSync(file)).toBe(true);
    expect(await core.listDeleted()).toEqual([]);
  });

  test("Stop says the Transcript is saved only once its finished text is read, so the notes are filled from it (#763)", async () => {
    const dataDir = await createTempDataFolder();
    const lines = Array.from({ length: 50 }, (_, i) => `Line ${i}: ${"word ".repeat(300)}`);
    const { core, record } = await transcribingCore(dataDir, { engine: { lines } });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(100 * SECOND);
    const live = await until(core, meeting.id, (transcript) => transcript.lines >= 40);
    const documentId = live.documentId as string;

    // When the Meeting says "saved", the Document's finished version must already be read: a
    // ready status comes before saved, never after it.
    const order: string[] = [];
    core.on("document.status", (document) => {
      if (document.id === documentId) order.push(document.status);
    });
    core.on("meetings.changed", (meetings) => {
      const saved = meetings.some(
        (each) => each.id === meeting.id && each.transcript?.state === "saved",
      );
      if (saved && !order.includes("saved")) order.push("saved");
    });

    await core.stopMeeting(meeting.id);
    await until(core, meeting.id, (transcript) => transcript.state === "saved");
    await vi.waitFor(() => expect(order).toContain("saved"));
    expect(order).toContain("ready");
    expect(order.indexOf("saved")).toBeGreaterThan(order.lastIndexOf("ready"));
  });

  test("sleeping mid-meeting writes a sleep gap to the saved Transcript WebVTT (#4226)", async () => {
    const dataDir = await createTempDataFolder();
    const { core, record } = await transcribingCore(dataDir);
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(9 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 2);

    core.systemSleeping();
    core.systemAwake();
    record(9 * SECOND);
    await until(core, meeting.id, (transcript) => transcript.lines >= 4);

    await core.stopMeeting(meeting.id);
    const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
    const vtt = readVtt(readFileSync(saved.savedPath as string, "utf8"));
    expect(vtt.gaps).toContainEqual({ fromMs: 9 * SECOND, toMs: 9 * SECOND, reason: "sleep" });
  });

  test("recovering and resuming after an abrupt close writes an interrupted gap to the saved Transcript WebVTT (#4226)", async () => {
    const dataDir = await createTempDataFolder();
    const first = await transcribingCore(dataDir);
    const meeting = await first.core.createMeeting();
    await first.core.startMeeting({ meetingId: meeting.id });
    first.record(10 * SECOND);
    await until(first.core, meeting.id, (transcript) => transcript.lines >= 2);
    // Close without stopping to simulate an abrupt exit during recording.
    first.core.close();

    const second = await transcribingCore(dataDir);
    const recovered = (await second.core.listMeetings()).find((each) => each.id === meeting.id);
    expect(recovered).toMatchObject({ status: "paused", pausedBy: "interrupted" });
    await second.core.resumeMeeting(meeting.id);
    second.record(9 * SECOND);
    await until(second.core, meeting.id, (transcript) => transcript.lines >= 4);

    await second.core.stopMeeting(meeting.id);
    const saved = await until(
      second.core,
      meeting.id,
      (transcript) => transcript.state === "saved",
    );
    const vtt = readVtt(readFileSync(saved.savedPath as string, "utf8"));
    expect(vtt.gaps.some((gap) => gap.reason === "interrupted" && gap.fromMs === gap.toMs)).toBe(
      true,
    );
  });

  test("the speech engine and speaker models wait until capture opens, then transcribe cleanly (#1741)", async () => {
    const delayedCapture = () => {
      let sink: AudioSink | null = null;
      const capture: AudioCapture = {
        systemAudio: true,
        start(_request, given) {
          sink = given;
          return {
            setMicrophone: () => {},
            stop: async () => {
              if (sink === given) sink = null;
            },
          };
        },
        openSettings: async () => {},
      };
      return {
        capture,
        sink: () => {
          if (!sink) throw new Error("Capture has not started.");
          return sink;
        },
      };
    };
    const tone = (ms: number): Int16Array => {
      const samples = new Int16Array(Math.round((ms * MEETING_SAMPLE_RATE) / 1000));
      for (let i = 0; i < samples.length; i++) {
        samples[i] = Math.round(6000 * Math.sin((2 * Math.PI * 440 * i) / MEETING_SAMPLE_RATE));
      }
      return samples;
    };

    // 1. Microphone-only start: neither engine nor speaker models start while capture is still opening.
    const speakers = await startModelServer({ "seg.onnx": 64 });
    const micOnly = delayedCapture();
    let engineLoads = 0;
    const first = await transcribingCore(await createTempDataFolder(), {
      audioCapture: micOnly.capture,
      speakerSeparator: fakeSeparator().separator,
      speakerModelSource: { ...NO_SPEAKER_FILES, segmentation: speakers.source },
      engineFactory: async () => {
        engineLoads++;
        return createFakeSpeechEngine();
      },
    });
    const meeting = await first.core.createMeeting();
    await first.core.startMeeting({ meetingId: meeting.id, systemAudio: false });
    await nextTurn();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(engineLoads).toBe(0);
    expect(speakers.requests).toHaveLength(0);
    expect((await transcriptOf(first.core, meeting.id)).state).toBe("preparing");

    micOnly.sink().state("microphone", "recording");
    await vi.waitFor(() => {
      expect(engineLoads).toBe(1);
      expect(speakers.requests.length).toBeGreaterThan(0);
    });
    for (let i = 0; i < 6; i++) {
      first.clock.advance(500);
      micOnly.sink().audio("microphone", tone(500), first.clock.now().getTime());
    }
    const live = await until(first.core, meeting.id, (transcript) => transcript.lines >= 1);
    expect(live.state).toBe("live");
    await first.core.stopMeeting(meeting.id);

    // 2. With system audio, engine waits for both sources unless audio arrives first.
    const both = delayedCapture();
    let bothLoads = 0;
    const second = await transcribingCore(await createTempDataFolder(), {
      audioCapture: both.capture,
      engineFactory: async () => {
        bothLoads++;
        return createFakeSpeechEngine();
      },
    });
    const call = await second.core.createMeeting();
    await second.core.startMeeting({ meetingId: call.id, systemAudio: true });
    both.sink().state("microphone", "recording");
    await nextTurn();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(bothLoads).toBe(0);

    // First audio arriving while system audio is still starting starts the engine and keeps held audio.
    for (let i = 0; i < 6; i++) {
      second.clock.advance(500);
      both.sink().audio("microphone", tone(500), second.clock.now().getTime());
    }
    await vi.waitFor(() => expect(bothLoads).toBe(1));
    await until(second.core, call.id, (transcript) => transcript.lines >= 1);
    await second.core.stopMeeting(call.id);

    // 3. Resume with microphone paused: system audio opening starts the engine without waiting on mic.
    const pausedMic = delayedCapture();
    let pausedLoads = 0;
    const third = await transcribingCore(await createTempDataFolder(), {
      audioCapture: pausedMic.capture,
      engineFactory: async () => {
        pausedLoads++;
        return createFakeSpeechEngine();
      },
    });
    const pausedCall = await third.core.createMeeting();
    await third.core.startMeeting({ meetingId: pausedCall.id, systemAudio: true });
    await third.core.setMeetingMicrophone({ meetingId: pausedCall.id, paused: true });
    await third.core.pauseMeeting(pausedCall.id);
    expect(pausedLoads).toBe(0);
    await third.core.resumeMeeting(pausedCall.id);
    pausedMic.sink().state("system", "recording");
    await vi.waitFor(() => expect(pausedLoads).toBe(1));
    await third.core.stopMeeting(pausedCall.id);
  });
});

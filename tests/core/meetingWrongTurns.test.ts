import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { readVtt } from "../../src/core/documents/formats/vtt";
import { createTempDataFolder, manualClock } from "../helpers/core";
import { startModelServer } from "../helpers/embedding";
import {
  audioPartsOf,
  meetingNow,
  NO_TRANSCRIPTION_FILES,
  transcribingCore,
  until,
} from "../helpers/transcription";

test.each(["ended", "unavailable", "denied"] as const)(
  "the microphone becoming %s keeps the earlier audio and records on when it returns",
  async (state) => {
    const dataDir = await createTempDataFolder();
    const { core, capture, record } = await transcribingCore(dataDir);
    try {
      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id });
      record(6000);
      await until(core, meeting.id, (transcript) => transcript.lines >= 2);

      capture.report("microphone", state);
      expect((await meetingNow(core, meeting.id)).sources).toEqual({
        microphone: state,
        system: "recording",
      });
      await core.openAudioSettings("microphone");
      expect(capture.settingsOpened).toContain("microphone");
      record(4000, ["system"]);

      capture.report("microphone", "recording");
      record(6000);
      await core.stopMeeting(meeting.id);
      const transcript = await until(core, meeting.id, (each) => each.state === "saved");
      if (!transcript.savedPath) throw new Error("The Transcript has no saved file.");
      const { cues } = readVtt(readFileSync(transcript.savedPath, "utf8"));
      expect(audioPartsOf(dataDir, meeting.id)).toContain("microphone@0+6");
      expect(audioPartsOf(dataDir, meeting.id)).toContain("microphone@10+6");
      expect(cues.some((cue) => cue.speaker === "Me" && cue.startMs < 6000)).toBe(true);
      expect(cues.some((cue) => cue.speaker === "Me" && cue.startMs >= 10_000)).toBe(true);
      expect((await meetingNow(core, meeting.id)).audio.kept).toBe(true);
    } finally {
      await core.close();
    }
  },
);

test("a refused microphone is reported while the other side is recorded and transcribed", async () => {
  const dataDir = await createTempDataFolder();
  const { core, capture, record } = await transcribingCore(dataDir, {
    capture: { microphone: "denied" },
  });
  try {
    const meeting = await core.createMeeting();
    expect((await core.startMeeting({ meetingId: meeting.id })).sources).toEqual({
      microphone: "denied",
      system: "recording",
    });
    await core.openAudioSettings("microphone");
    expect(capture.settingsOpened).toEqual(["microphone"]);
    record(6000);
    await core.stopMeeting(meeting.id);
    const transcript = await until(core, meeting.id, (each) => each.state === "saved");
    if (!transcript.savedPath) throw new Error("The Transcript has no saved file.");
    const { cues } = readVtt(readFileSync(transcript.savedPath, "utf8"));
    expect(audioPartsOf(dataDir, meeting.id)).toEqual(["system@0+6"]);
    expect(cues.length).toBeGreaterThan(0);
    expect((await meetingNow(core, meeting.id)).audio.kept).toBe(true);
  } finally {
    await core.close();
  }
});

test("a second meeting records while the first finishes transcribing", async () => {
  const dataDir = await createTempDataFolder();
  const { core, record } = await transcribingCore(dataDir, { engine: { decodeMs: 30 } });
  try {
    const first = await core.createMeeting();
    await core.startMeeting({ meetingId: first.id });
    await until(core, first.id, (transcript) => transcript.state === "live");
    record(40_000);
    await until(core, first.id, (transcript) => transcript.state === "behind");
    await core.stopMeeting(first.id);
    await until(core, first.id, (transcript) => transcript.state === "finishing");

    const second = await core.createMeeting();
    expect((await core.startMeeting({ meetingId: second.id })).status).toBe("recording");
    record(6000);
    await core.stopMeeting(second.id);
    const savedFirst = await until(core, first.id, (transcript) => transcript.state === "saved");
    const savedSecond = await until(core, second.id, (transcript) => transcript.state === "saved");
    if (!savedFirst.savedPath || !savedSecond.savedPath)
      throw new Error("A Transcript is missing.");
    const firstCues = readVtt(readFileSync(savedFirst.savedPath, "utf8")).cues;
    const secondCues = readVtt(readFileSync(savedSecond.savedPath, "utf8")).cues;
    expect(firstCues.at(-1)?.endMs).toBeGreaterThanOrEqual(38_000);
    expect(secondCues.at(-1)?.endMs).toBeGreaterThanOrEqual(4000);
    expect(secondCues.every((cue) => cue.endMs <= 6000)).toBe(true);
    expect(savedFirst.documentId).not.toBe(savedSecond.documentId);
    expect((await meetingNow(core, first.id)).audio.kept).toBe(true);
    expect((await meetingNow(core, second.id)).audio.kept).toBe(true);
  } finally {
    await core.close();
  }
});

test("a three-hour meeting with a long silent gap across midnight keeps speech at both ends", async () => {
  const dataDir = await createTempDataFolder();
  const clock = manualClock("2026-10-06T23:00:00.000Z");
  const { core, record } = await transcribingCore(dataDir, { clock });
  try {
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
    record(6000, ["microphone"]);
    await until(core, meeting.id, (transcript) => transcript.lines >= 2);
    clock.advance(3 * 60 * 60_000 - 12_000);
    record(6000, ["microphone"]);
    await core.stopMeeting(meeting.id);
    const transcript = await until(core, meeting.id, (each) => each.state === "saved");
    if (!transcript.savedPath) throw new Error("The Transcript has no saved file.");
    const { cues } = readVtt(readFileSync(transcript.savedPath, "utf8"));
    expect(cues.some((cue) => cue.startMs < 6000)).toBe(true);
    expect(cues.some((cue) => cue.startMs >= 3 * 60 * 60_000 - 6000)).toBe(true);
    expect(await meetingNow(core, meeting.id)).toMatchObject({
      recordedMs: 3 * 60 * 60_000,
      audio: { kept: true },
    });
    expect(audioPartsOf(dataDir, meeting.id)).toEqual(["microphone@0+6", "microphone@10794+6"]);
  } finally {
    await core.close();
  }
});

test("a call containing English and Chinese keeps both in the saved Transcript", async () => {
  const dataDir = await createTempDataFolder();
  const { core, record } = await transcribingCore(dataDir, {
    engine: { lines: ["We approve the draft.", "我们同意这个计划。"] },
  });
  try {
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: false });
    record(8000, ["microphone"]);
    await core.stopMeeting(meeting.id);
    const transcript = await until(core, meeting.id, (each) => each.state === "saved");
    if (!transcript.savedPath) throw new Error("The Transcript has no saved file.");
    const { cues } = readVtt(readFileSync(transcript.savedPath, "utf8"));
    expect(cues.map((cue) => cue.text)).toContain("We approve the draft.");
    expect(cues.map((cue) => cue.text)).toContain("我们同意这个计划。");
    expect((await meetingNow(core, meeting.id)).audio.kept).toBe(true);
  } finally {
    await core.close();
  }
});

test("renaming and moving the Note while recording and transcribing keeps its audio and Transcript", async () => {
  const dataDir = await createTempDataFolder();
  const { core, record } = await transcribingCore(dataDir, { engine: { decodeMs: 30 } });
  try {
    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    await until(core, meeting.id, (each) => each.state === "live");
    record(40_000);
    await until(core, meeting.id, (each) => each.state === "behind");
    await core.renameMind(meeting.mindId, "During the call");
    await core.moveToFolder({ mindIds: [meeting.mindId], folderId: folder.id });
    await core.stopMeeting(meeting.id);
    await until(core, meeting.id, (each) => each.state === "finishing");
    await core.renameMind(meeting.mindId, "After the call");
    await core.moveToFolder({ mindIds: [meeting.mindId], folderId: null });

    const saved = await until(core, meeting.id, (each) => each.state === "saved");
    if (!saved.savedPath) throw new Error("The Transcript has no saved file.");
    const { cues } = readVtt(readFileSync(saved.savedPath, "utf8"));
    expect(cues.at(-1)?.endMs).toBeGreaterThanOrEqual(38_000);
    expect(
      (await core.listDocuments()).find((document) => document.id === saved.documentId),
    ).toMatchObject({ name: "Transcript · After the call", meetingMindId: meeting.mindId });
    expect((await core.listMinds()).find((mind) => mind.id === meeting.mindId)).toMatchObject({
      title: "After the call",
      folderId: null,
    });
    expect((await meetingNow(core, meeting.id)).audio.kept).toBe(true);
  } finally {
    await core.close();
  }
});

test("a failed model download during a call keeps audio and transcribes it after Retry", async () => {
  const server = await startModelServer({ "model.onnx": 1000 });
  server.behave("model.onnx", { held: true, cutAfter: 500 });
  const dataDir = await createTempDataFolder();
  const { core, record } = await transcribingCore(dataDir, {
    transcriptionModelSource: { ...NO_TRANSCRIPTION_FILES, model: server.source },
  });
  try {
    await core.downloadTranscriptionModel();
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    record(12_000);
    server.release();
    await vi.waitFor(async () =>
      expect(await core.getTranscriptionModel()).toMatchObject({ state: "failed" }),
    );
    expect((await meetingNow(core, meeting.id)).status).toBe("recording");
    expect(audioPartsOf(dataDir, meeting.id).length).toBeGreaterThan(0);

    server.behave("model.onnx", {});
    await core.downloadTranscriptionModel();
    await vi.waitFor(async () =>
      expect(await core.getTranscriptionModel()).toMatchObject({ state: "ready" }),
    );
    await until(core, meeting.id, (transcript) => transcript.state === "live");
    record(6000);
    await core.stopMeeting(meeting.id);
    const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
    if (!saved.savedPath) throw new Error("The Transcript has no saved file.");
    const { cues } = readVtt(readFileSync(saved.savedPath, "utf8"));
    expect(cues[0]?.startMs).toBe(0);
    expect(cues.at(-1)?.endMs).toBeGreaterThanOrEqual(16_000);
    expect((await meetingNow(core, meeting.id)).audio.kept).toBe(true);
  } finally {
    await core.close();
  }
});
